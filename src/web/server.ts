import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { Config, ImmediateReadResult } from '../types';
import { PortManager } from '../mbus/port-manager';
import { MqttPublisher } from '../mqtt/client';
import { ReadingsStore } from '../store/readings-store';
import { Scheduler } from '../scheduler/scheduler';
import { scanAllPorts, ScanResult } from '../mbus/scanner';
import { getLogger } from '../util/logger';
import { versionLabel } from '../version';
import { INDEX_HTML, loginHtml } from './ui';
import { gatewayLabel } from '../config';
import { AuthManager } from './auth';
import { newDeviceFromAddress, probeDevices, appendDevicesToConfigFile } from '../commands/scan';

type ScanState = 'idle' | 'running' | 'done' | 'error';

interface ScanEntry {
  secondary_address: string;
  state: 'found' | 'missing' | 'new';
  port?: string;
  name?: string;
  medium?: string; // new entries: guessed from the address' medium byte
}

interface ScanJob {
  status: ScanState;
  started_at: string;
  finished_at?: string;
  entries: ScanEntry[];
  error?: string;
}

type ReadoutState = 'idle' | 'running' | 'done' | 'error';

interface ReadoutJob {
  status: ReadoutState;
  started_at: string;
  finished_at?: string;
  trigger: 'web' | 'http';
  results: ImmediateReadResult[];
  error?: string;
}

export class WebServer {
  private server: http.Server | null = null;
  private config: Config;
  private portManager: PortManager;
  private store: ReadingsStore;
  private scheduler: Scheduler;
  private mqtt: MqttPublisher;
  private auth: AuthManager;
  private job: ScanJob = { status: 'idle', started_at: '', entries: [] };
  private readout: ReadoutJob = { status: 'idle', started_at: '', trigger: 'web', results: [] };
  // Active serial bridge: while set, the daemon has released the port and ser2net
  // exposes it over TCP so a remote tool (e.g. NZR parametrization) can drive it.
  private bridge: {
    port: string;
    tcp_port: number;
    bind: string;
    child: ChildProcess;
    started_at: string;
    ends_at: string;
    timer: NodeJS.Timeout;
  } | null = null;

  constructor(config: Config, portManager: PortManager, store: ReadingsStore, scheduler: Scheduler, mqtt: MqttPublisher) {
    this.config = config;
    this.portManager = portManager;
    this.store = store;
    this.scheduler = scheduler;
    this.mqtt = mqtt;
    this.auth = new AuthManager(config.web.password, config.web.auth_log);
  }

  async start(): Promise<void> {
    const log = getLogger();
    const { port, bind } = this.config.web;

    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch(err => {
        log.error(`Web handler error: ${err}`);
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(err) }));
        }
      });
    });

    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, bind, () => {
        log.info(`Web UI on http://${bind}:${port}`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    return new Promise(resolve => this.server!.close(() => resolve()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url || '/';
    const method = req.method || 'GET';
    const ip = this.auth.getClientIp(req);
    const parsed = new URL(rawUrl, 'http://localhost');
    const pathname = parsed.pathname;

    // Shortcut: ?pw=<password> in the URL. On match, issue a session cookie
    // and 303 to /, so the password isn't kept in history past the first hit
    // and /login?pw=... doesn't just reshow the login form. Also runs when
    // the caller already has a session so an explicit ?pw= can refresh it.
    if (method === 'GET' && parsed.searchParams.has('pw')) {
      const pw = parsed.searchParams.get('pw') || '';
      if (this.auth.verifyPassword(pw)) {
        const { cookie } = this.auth.createSession(ip);
        this.auth.logAttempt(ip, 'LOGIN_SUCCESS', 'via URL');
        res.writeHead(303, { 'set-cookie': cookie, location: '/' });
        res.end();
        return;
      }
      this.auth.logAttempt(ip, 'LOGIN_FAILURE', 'via URL');
      // fall through — user will see /login redirect or 401
    }

    // Login endpoints — no auth required
    if (method === 'GET' && pathname === '/login') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(loginHtml(undefined, gatewayLabel(this.config)));
      return;
    }

    if (method === 'POST' && pathname === '/login') {
      await this.handleLogin(req, res, ip);
      return;
    }

    if (method === 'POST' && pathname === '/logout') {
      const { cookie, sid } = this.auth.destroySession(req);
      if (sid) this.auth.logAttempt(ip, 'LOGOUT');
      res.writeHead(200, { 'set-cookie': cookie, 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Open trigger for external automation (e.g. house.ai). No auth: all
    // mbus2mqtt instances live inside a VPN and are never publicly reachable,
    // and the worst an unexpected call can do is publish fresh meter readings.
    // GET is allowed too so it can be triggered straight from a browser bar.
    if ((method === 'POST' || method === 'GET') && pathname === '/api/trigger/readout') {
      await this.handleTriggerReadout(res, ip);
      return;
    }

    // Unauthenticated health probe for external monitoring (Uptime Kuma etc.).
    // Returns 200 only when the service is truly functional: process up AND MQTT
    // connected AND every serial port present/connected. A crash-loop never gets
    // this far (the web server only starts after MQTT connects), so the port is
    // simply refused; an MQTT drop or unplugged adapter yields 503. Either way a
    // monitor accepting only HTTP 200 flips to DOWN — unlike a plain ping, which
    // stayed UP while the daemon was crashed. No auth: same VPN-only rationale as
    // the readout trigger above, and it exposes no secrets.
    if (method === 'GET' && (pathname === '/health' || pathname === '/healthz')) {
      const health = this.healthPayload();
      this.json(res, health.status === 'ok' ? 200 : 503, health);
      return;
    }

    // All other routes require auth
    if (!this.auth.isAuthenticated(req)) {
      if (pathname.startsWith('/api/')) {
        this.json(res, 401, { error: 'not authenticated' });
      } else {
        res.writeHead(302, { location: '/login' });
        res.end();
      }
      return;
    }

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(INDEX_HTML);
      return;
    }

    if (method === 'GET' && pathname === '/api/devices') {
      this.json(res, 200, this.devicesPayload());
      return;
    }

    if (method === 'POST' && pathname === '/api/scan') {
      if (this.job.status === 'running') {
        this.json(res, 409, { error: 'Scan läuft bereits' });
        return;
      }
      this.startScanJob();
      this.json(res, 202, { status: 'running', started_at: this.job.started_at });
      return;
    }

    if (method === 'GET' && pathname === '/api/scan') {
      this.json(res, 200, this.job);
      return;
    }

    // Add a meter found by the scan ("+ neu") to the config, then restart so
    // scheduler + HA discovery pick it up.
    if (method === 'POST' && pathname === '/api/devices/add') {
      await this.handleAddDevice(req, res, ip);
      return;
    }

    if (method === 'POST' && pathname === '/api/readout') {
      if (this.readout.status === 'running') {
        this.json(res, 409, { error: 'Lesung läuft bereits' });
        return;
      }
      this.startReadoutJob('web');
      this.auth.logAttempt(ip, 'READOUT', 'via Web-UI');
      this.json(res, 202, { status: 'running', started_at: this.readout.started_at });
      return;
    }

    if (method === 'GET' && pathname === '/api/readout') {
      this.json(res, 200, this.readout);
      return;
    }

    if (method === 'POST' && pathname === '/api/restart') {
      this.auth.logAttempt(ip, 'LOGOUT', 'RESTART requested');
      this.json(res, 202, { status: 'restarting' });
      // Give the response a tick to flush before the process dies
      setTimeout(() => this.triggerRestart(), 200);
      return;
    }

    if (method === 'POST' && pathname === '/api/update') {
      this.auth.logAttempt(ip, 'LOGOUT', 'UPDATE requested');
      this.json(res, 202, { status: 'updating' });
      setTimeout(() => this.triggerUpdate(), 200);
      return;
    }

    // Serial bridge (Wartungsmodus): release the port and expose it over TCP
    // (ser2net, RFC2217) so a remote tool can parametrize a meter over the VPN.
    if (pathname === '/api/maintenance/serial-bridge') {
      if (method === 'GET') {
        this.json(res, 200, this.bridgeStatus());
        return;
      }
      if (method === 'POST') {
        if (this.bridge) {
          this.json(res, 409, { error: 'Serial-Bridge läuft bereits', ...this.bridgeStatus() });
          return;
        }
        if (this.job.status === 'running') {
          this.json(res, 409, { error: 'Scan läuft — bitte erst abwarten' });
          return;
        }
        const alias = parsed.searchParams.get('port') || this.config.ports[0]?.alias || '';
        const minutes = clampInt(parsed.searchParams.get('minutes'), 15, 1, 60);
        const tcpPort = clampInt(parsed.searchParams.get('tcp_port'), 3999, 1024, 65535);
        const bind = parsed.searchParams.get('bind') || '127.0.0.1';
        const started = await this.startSerialBridge(alias, minutes, tcpPort, bind);
        if (!started.ok) {
          this.json(res, started.code, { error: started.error });
          return;
        }
        this.auth.logAttempt(ip, 'READOUT', `SERIAL-BRIDGE ${alias}@${bind}:${tcpPort} für ${minutes} min`);
        this.json(res, 202, this.bridgeStatus());
        return;
      }
      if (method === 'DELETE') {
        if (!this.bridge) {
          this.json(res, 404, { error: 'Keine aktive Serial-Bridge' });
          return;
        }
        await this.stopSerialBridge('manual');
        this.json(res, 200, { status: 'stopped' });
        return;
      }
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  }

  private triggerRestart(): void {
    const log = getLogger();
    log.info('Web UI: restart requested');
    // Detached so we survive our own SIGTERM long enough to exec systemctl;
    // systemd/openrc will restart us right after.
    const child = fs.existsSync('/run/systemd/system')
      ? spawn('systemctl', ['restart', 'mbus2mqtt'], { detached: true, stdio: 'ignore' })
      : spawn('rc-service', ['mbus2mqtt', 'restart'], { detached: true, stdio: 'ignore' });
    child.unref();
  }

  private triggerUpdate(): void {
    const log = getLogger();
    const script = path.resolve(__dirname, '..', '..', 'deploy', 'update.sh');
    if (!fs.existsSync(script)) {
      log.error(`update.sh not found at ${script}`);
      return;
    }
    const logFile = '/tmp/mbus2mqtt-update.log';
    // update.sh stops our service, rebuilds and starts it again — so it MUST
    // outlive our own process. `detached` alone is not enough under systemd:
    // the default KillMode=control-group means `systemctl stop mbus2mqtt`
    // tears down our whole cgroup, and a mere child (even detached) dies with
    // it. Run the script in its own transient unit via systemd-run so it lives
    // in a separate cgroup and survives the stop. Logs go to `journalctl -u
    // mbus2mqtt-update` and are also teed to the log file for OpenRC parity.
    let child: ChildProcess;
    if (fs.existsSync('/run/systemd/system') && this.hasSystemdRun()) {
      log.info(`Web UI: update requested — via systemd-run, log → journalctl -u mbus2mqtt-update`);
      child = spawn(
        'systemd-run',
        ['--unit=mbus2mqtt-update', '--collect', '--quiet',
         'sh', '-c', `exec sh '${script}' > '${logFile}' 2>&1`],
        { detached: true, stdio: 'ignore' },
      );
    } else {
      // OpenRC (Alpine): rc-service stop does not cgroup-kill, so a fully
      // detached child survives. Tee output to the log file for diagnosis.
      log.info(`Web UI: update requested — running ${script}, log → ${logFile}`);
      child = spawn('sh', ['-c', `exec sh '${script}' > '${logFile}' 2>&1`], {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(script),
      });
    }
    child.unref();
  }

  private hasSystemdRun(): boolean {
    return ['/usr/bin/systemd-run', '/bin/systemd-run', '/usr/sbin/systemd-run']
      .some(p => fs.existsSync(p));
  }

  private hasSer2net(): boolean {
    return ['/usr/sbin/ser2net', '/usr/bin/ser2net', '/sbin/ser2net', '/bin/ser2net']
      .some(p => fs.existsSync(p));
  }

  private bridgeStatus(): Record<string, unknown> {
    if (!this.bridge) return { active: false };
    const remaining_s = Math.max(0, Math.round((Date.parse(this.bridge.ends_at) - Date.now()) / 1000));
    return {
      active: true,
      port: this.bridge.port,
      tcp_port: this.bridge.tcp_port,
      bind: this.bridge.bind,
      started_at: this.bridge.started_at,
      ends_at: this.bridge.ends_at,
      remaining_s,
    };
  }

  // Pause the daemon, release the serial port and hand it to ser2net (RFC2217).
  // Mirrors startScanJob()/resume(): the daemon must NOT hold the port while an
  // external tool drives it. Auto-ends after `minutes` (or on ser2net exit).
  private async startSerialBridge(
    alias: string,
    minutes: number,
    tcpPort: number,
    bind: string,
  ): Promise<{ ok: true } | { ok: false; code: number; error: string }> {
    const log = getLogger();
    const portConfig = this.config.ports.find(p => p.alias === alias);
    if (!portConfig) {
      return { ok: false, code: 400, error: `Unbekannter Port-Alias: ${alias}` };
    }
    if (!this.hasSer2net()) {
      return { ok: false, code: 500, error: 'ser2net ist auf diesem Gateway nicht installiert' };
    }

    // Release the port before ser2net grabs it.
    this.scheduler.stop();
    await this.portManager.disconnectAll();

    const baud = portConfig.baud_rate || 2400;
    // Old-style ser2net config: telnet + remctl enables RFC2217 so the remote
    // client (NZR tool) sets baud/parity itself; M-Bus default is 2400 8E1.
    const connStr = `${bind},${tcpPort}:telnet:0:${portConfig.path}:${baud} 8DATABITS EVEN 1STOPBIT remctl`;
    log.info(`Serial-Bridge: ser2net auf ${portConfig.path} → ${bind}:${tcpPort} (${minutes} min)`);

    // -n: stay in foreground (no fork) so our child handle IS ser2net and .kill()
    // actually stops it and frees the port.
    const child = spawn('ser2net', ['-n', '-C', connStr], { stdio: 'ignore' });

    const now = Date.now();
    const timer = setTimeout(() => {
      this.stopSerialBridge('timeout').catch(err => log.error(`Serial-Bridge timeout stop: ${err}`));
    }, minutes * 60 * 1000);

    this.bridge = {
      port: alias,
      tcp_port: tcpPort,
      bind,
      child,
      started_at: new Date(now).toISOString(),
      ends_at: new Date(now + minutes * 60 * 1000).toISOString(),
      timer,
    };

    // If ser2net dies on its own (crash, bad config, port busy), don't leave the
    // daemon paused — clean up and resume.
    child.on('error', err => {
      log.error(`Serial-Bridge: ser2net konnte nicht starten: ${err}`);
      this.stopSerialBridge('error').catch(e => log.error(`Serial-Bridge error stop: ${e}`));
    });
    child.on('exit', code => {
      if (this.bridge && this.bridge.child === child) {
        log.info(`Serial-Bridge: ser2net beendet (code ${code})`);
        this.stopSerialBridge('exit').catch(e => log.error(`Serial-Bridge exit stop: ${e}`));
      }
    });

    return { ok: true };
  }

  private async stopSerialBridge(reason: 'manual' | 'timeout' | 'exit' | 'error'): Promise<void> {
    const b = this.bridge;
    if (!b) return;
    this.bridge = null; // clear first so the exit handler doesn't re-enter
    clearTimeout(b.timer);
    try {
      b.child.kill('SIGTERM');
    } catch {
      // already gone
    }
    getLogger().info(`Serial-Bridge beendet (${reason}) — Port ${b.port} wird zurückgegeben`);
    await this.resume();
  }

  private async handleLogin(req: http.IncomingMessage, res: http.ServerResponse, ip: string): Promise<void> {
    const body = await readBody(req, 4096);
    const params = new URLSearchParams(body);
    const pw = params.get('password') || '';

    if (!this.auth.verifyPassword(pw)) {
      this.auth.logAttempt(ip, 'LOGIN_FAILURE');
      res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
      res.end(loginHtml('Falsches Passwort', gatewayLabel(this.config)));
      return;
    }

    const { cookie } = this.auth.createSession(ip);
    this.auth.logAttempt(ip, 'LOGIN_SUCCESS');
    res.writeHead(303, { 'set-cookie': cookie, location: '/' });
    res.end();
  }

  // Body: {"secondary_address": "...", "port": "usb0", "name": "optional"}.
  // Pauses the daemon (like a scan), reads the meter once to detect medium +
  // unit factor, appends it to the config file and restarts the service.
  private async handleAddDevice(req: http.IncomingMessage, res: http.ServerResponse, ip: string): Promise<void> {
    const log = getLogger();
    let body: { secondary_address?: unknown; port?: unknown; name?: unknown };
    try {
      body = JSON.parse(await readBody(req, 4096) || '{}');
    } catch {
      this.json(res, 400, { error: 'Ungültiges JSON' });
      return;
    }
    const addr = String(body.secondary_address ?? '').trim().toUpperCase();
    const alias = String(body.port ?? '').trim();
    const name = String(body.name ?? '').trim();

    if (!/^[0-9A-F]{16}$/.test(addr)) {
      this.json(res, 400, { error: `Ungültige Secondary Address: ${addr}` });
      return;
    }
    if (!this.config.ports.some(p => p.alias === alias)) {
      this.json(res, 400, { error: `Unbekannter Port-Alias: ${alias}` });
      return;
    }
    if (this.config.devices.some(d => d.secondary_address.toUpperCase() === addr)) {
      this.json(res, 409, { error: `${addr} ist bereits konfiguriert` });
      return;
    }
    if (!this.config.config_path) {
      this.json(res, 500, { error: 'Pfad der Config-Datei unbekannt' });
      return;
    }
    if (this.job.status === 'running' || this.readout.status === 'running' || this.bridge) {
      this.json(res, 409, { error: 'Scan/Lesung/Serial-Bridge aktiv — bitte erst abwarten' });
      return;
    }

    const dev = newDeviceFromAddress(addr, alias);
    const prevStatus = this.job.status;
    this.job.status = 'running'; // block concurrent scans while we own the port
    this.scheduler.stop();
    await this.portManager.disconnectAll();
    try {
      await probeDevices(this.config, [dev], () => {});
    } finally {
      this.job.status = prevStatus;
    }
    if (name) dev.name = name;

    try {
      appendDevicesToConfigFile(this.config.config_path, [dev]);
    } catch (err) {
      log.error(`Add device ${addr}: config write failed: ${err}`);
      await this.resume();
      this.json(res, 500, { error: `Config konnte nicht geschrieben werden: ${err}` });
      return;
    }

    log.info(`Web UI: device ${addr} added as "${dev.name}" (${dev.medium}, Faktor ${dev.value_factor}) — restarting`);
    this.auth.logAttempt(ip, 'READOUT', `DEVICE ADD ${addr} "${dev.name}"`);
    const entry = this.job.entries.find(e => e.secondary_address === addr);
    if (entry) Object.assign(entry, { state: 'found', name: dev.name, medium: dev.medium });
    this.json(res, 200, {
      status: 'added',
      device: { secondary_address: addr, port: alias, name: dev.name, medium: dev.medium, value_factor: dev.value_factor },
    });
    setTimeout(() => this.triggerRestart(), 200);
  }

  private json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  // Overall service health for the /health probe. A serial port counts as a
  // hard failure only when the adapter is gone ('present === false') or the link
  // is down ('!connected'); per-meter read errors ('degraded'/'idle') still
  // leave the service 'ok' since it is running and publishing.
  private healthPayload() {
    const ports = this.portsPayload();
    const mqttConnected = this.mqtt.isConnected();
    const portsOk = ports.every(p => p.connected && p.present !== false);
    const status: 'ok' | 'degraded' = mqttConnected && portsOk ? 'ok' : 'degraded';
    return {
      status,
      property: this.config.property,
      gateway_name: this.config.gateway_name ?? null,
      location: this.config.location ?? null,
      version: versionLabel(),
      mqtt: mqttConnected,
      broker: this.config.mqtt.broker,
      uptime_s: Math.round(process.uptime()),
      ports: ports.map(p => ({
        alias: p.alias,
        connected: p.connected,
        present: p.present,
        health: p.health,
      })),
    };
  }

  private devicesPayload() {
    const devices = this.config.devices.map(d => {
      const s = this.store.get(d.secondary_address);
      return {
        secondary_address: d.secondary_address,
        name: d.name,
        medium: d.medium as string,
        port: d.port,
        last_value: s.last_value as number | null,
        last_unit: s.last_unit as string,
        last_read: s.last_read as string | null,
        errors: s.read_errors,
        virtual: false,
      };
    });

    // Virtual cooling counters — derived per heat meter (Vorlauf<Rücklauf,
    // Riemann-integrated). Not a physical M-Bus device; shown for visibility and
    // forwarded to house.ai under `${secondary_address}_cold`.
    for (const d of this.config.devices) {
      if (d.medium !== 'heat' || d.cold_meter !== true) continue;
      const s = this.store.get(d.secondary_address);
      devices.push({
        secondary_address: d.cold_meter_number || `${d.secondary_address}_cold`,
        name: `${d.name} · Kälte`,
        medium: 'kälte',
        port: d.port,
        last_value: s.cold_kwh ?? 0,
        last_unit: 'kWh',
        last_read: s.last_cold_ts ?? null,
        errors: 0,
        virtual: true,
      });
    }
    return {
      property: this.config.property,
      gateway_name: this.config.gateway_name ?? null,
      location: this.config.location ?? null,
      version: versionLabel(),
      mqtt: { connected: this.mqtt.isConnected(), broker: this.config.mqtt.broker },
      ports: this.portsPayload(),
      devices,
    };
  }

  // Per-USB-port status: is the serial port connected, plus a health signal
  // aggregated from the readings of the devices on that port (recent errors /
  // whether anything has been read at all).
  private portsPayload() {
    return this.config.ports.map(p => {
      const connected = this.portManager.isConnected(p.alias);
      // Live presence check: on Linux an unplugged USB-serial adapter makes its
      // /dev node vanish immediately. Testing the path each poll is a cheap,
      // real-time signal that the physical device is still there — node-mbus
      // won't surface this on its own. Returns null for non-Unix paths (e.g.
      // Windows COMx) where we can't tell.
      const present = this.portPresent(p.path);
      const devices = this.config.devices.filter(d => d.port === p.alias);
      let errorDevices = 0;
      let readDevices = 0;
      let lastRead: string | null = null;
      for (const d of devices) {
        const s = this.store.get(d.secondary_address);
        if (s.read_errors > 0) errorDevices++;
        if (s.last_read) {
          readDevices++;
          if (!lastRead || s.last_read > lastRead) lastRead = s.last_read;
        }
      }

      let health: 'ok' | 'degraded' | 'offline' | 'idle' | 'missing';
      if (present === false) health = 'missing';   // USB node gone → unplugged
      else if (!connected) health = 'offline';
      else if (errorDevices > 0) health = 'degraded';
      else if (readDevices === 0 && devices.length > 0) health = 'idle';
      else health = 'ok';

      return {
        alias: p.alias,
        path: p.path,
        baud_rate: p.baud_rate,
        connected,
        present,
        health,
        device_count: devices.length,
        error_devices: errorDevices,
        last_read: lastRead,
      };
    });
  }

  // fs check for the serial device node. Only meaningful for Unix device paths;
  // returns null (unknown) for anything else so we don't false-flag COM ports.
  private portPresent(portPath: string): boolean | null {
    if (!portPath.startsWith('/')) return null;
    try {
      return fs.existsSync(portPath);
    } catch {
      return null;
    }
  }

  // Synchronous readout for external automation. Responds once the readout
  // completes, with the exact values as JSON, so a caller like house.ai gets
  // the meter readings directly in the response.
  private async handleTriggerReadout(
    res: http.ServerResponse,
    ip: string,
  ): Promise<void> {
    if (this.readout.status === 'running') {
      this.json(res, 409, { error: 'Lesung läuft bereits' });
      return;
    }

    this.auth.logAttempt(ip, 'READOUT', 'via HTTP-Trigger');
    const job = await this.runReadout('http');
    const status = job.status === 'error' ? 500 : 200;
    this.json(res, status, job);
  }

  private startReadoutJob(trigger: 'web' | 'http'): void {
    this.runReadout(trigger).catch(err => {
      getLogger().error(`Readout job fatal: ${err}`);
    });
  }

  // Read all meters now and publish their exact values to MQTT. Updates the
  // shared readout job so both the web UI (polling GET /api/readout) and the
  // HTTP trigger reflect the same run.
  private async runReadout(trigger: 'web' | 'http'): Promise<ReadoutJob> {
    const log = getLogger();
    this.readout = { status: 'running', started_at: new Date().toISOString(), trigger, results: [] };
    try {
      this.readout.results = await this.scheduler.readAllNow();
      this.readout.status = 'done';
    } catch (err) {
      log.error(`Readout error: ${err}`);
      this.readout.status = 'error';
      this.readout.error = String(err);
    }
    this.readout.finished_at = new Date().toISOString();
    return this.readout;
  }

  private startScanJob(): void {
    const log = getLogger();
    this.job = { status: 'running', started_at: new Date().toISOString(), entries: [] };

    (async () => {
      // Pause scheduler + release serial ports so the scanner can own them
      this.scheduler.stop();
      await this.portManager.disconnectAll();

      let results: ScanResult[];
      try {
        results = await scanAllPorts(this.config.ports);
      } catch (err) {
        log.error(`Scan error: ${err}`);
        this.job.status = 'error';
        this.job.error = String(err);
        this.job.finished_at = new Date().toISOString();
        await this.resume();
        return;
      }

      this.job.entries = this.buildEntries(results);
      this.job.status = 'done';
      this.job.finished_at = new Date().toISOString();

      await this.resume();
    })().catch(err => {
      log.error(`Scan job fatal: ${err}`);
      this.job.status = 'error';
      this.job.error = String(err);
      this.job.finished_at = new Date().toISOString();
    });
  }

  private async resume(): Promise<void> {
    const log = getLogger();
    try {
      await this.portManager.connectAll();
    } catch (err) {
      log.error(`Reconnect after scan failed: ${err}`);
    }
    this.scheduler.start();
  }

  private buildEntries(results: ScanResult[]): ScanEntry[] {
    const foundByAddr = new Map<string, string>(); // addr → port alias
    for (const r of results) {
      for (const id of r.devices) foundByAddr.set(id, r.port);
    }

    const entries: ScanEntry[] = [];
    const configuredAddrs = new Set<string>();

    for (const dev of this.config.devices) {
      configuredAddrs.add(dev.secondary_address);
      const foundPort = foundByAddr.get(dev.secondary_address);
      entries.push({
        secondary_address: dev.secondary_address,
        name: dev.name,
        port: foundPort || dev.port,
        state: foundPort ? 'found' : 'missing',
      });
    }

    for (const [addr, port] of foundByAddr) {
      if (configuredAddrs.has(addr)) continue;
      const dev = newDeviceFromAddress(addr, port);
      entries.push({ secondary_address: addr, port, name: dev.name, medium: dev.medium, state: 'new' });
    }

    return entries;
  }
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Parse an optional integer query param, falling back to `def` and clamping to
// [min, max] so callers can't request an absurd timeout or a privileged port.
function clampInt(raw: string | null, def: number, min: number, max: number): number {
  const n = raw == null ? def : parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}
