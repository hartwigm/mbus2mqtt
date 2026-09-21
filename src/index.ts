#!/usr/bin/env node

import { Command } from 'commander';
import { VERSION } from './version';
import { loadConfig } from './config';
import { initLogger } from './util/logger';
import { cmdScan } from './commands/scan';
import { cmdList } from './commands/list';
import { cmdRead } from './commands/read';
import { cmdRun } from './commands/run';
import { cmdUpdate } from './commands/update';
import { cmdSetup } from './commands/setup';
import { cmdTestMqtt } from './commands/test-mqtt';
import { cmdConfigHA } from './commands/config-ha';
import { withDaemonPaused } from './util/daemon-guard';

const program = new Command();

program
  .name('mbus2mqtt')
  .description('M-Bus meter reader with MQTT publishing')
  .version(VERSION)
  .option('-c, --config <path>', 'path to config file');

program
  .command('scan')
  .description('Scan all configured ports for M-Bus devices')
  .option('-e, --extended', 'Alle Baudraten testen (300–921600)')
  .option('-p, --port <alias>', 'Nur diesen Port scannen (z.B. usb0, usb1)')
  .option('-a, --add', 'Gefundene Geräte automatisch in Config aufnehmen')
  .action(async (opts) => {
    const configPath = program.opts().config;
    const config = loadConfig(configPath);
    initLogger(config.logging.level, config.logging.file);
    await withDaemonPaused(() => cmdScan(config, opts.extended || false, opts.port, opts.add || false, configPath));
  });

program
  .command('list')
  .description('Show configured devices and last readings')
  .option('-r, --read', 'Vor der Anzeige alle Zähler lesen und Werte speichern')
  .option('-m, --mqtt', 'Gelesene Werte zusätzlich per MQTT senden (nur mit --read)')
  .action(async (opts) => {
    const config = loadConfig(program.opts().config);
    initLogger(config.logging.level, config.logging.file);
    if (opts.mqtt && !opts.read) {
      console.error('  ❌ --mqtt erfordert --read');
      process.exit(1);
    }
    if (opts.read) await withDaemonPaused(() => cmdList(config, true, opts.mqtt || false));
    else await cmdList(config, false, false);
  });

program
  .command('read <device-id>')
  .description('Read a single device by secondary address')
  .action(async (deviceId: string) => {
    const config = loadConfig(program.opts().config);
    initLogger(config.logging.level, config.logging.file);
    await withDaemonPaused(() => cmdRead(config, deviceId));
  });

program
  .command('run')
  .description('Start daemon: read meters and publish to MQTT')
  .action(async () => {
    const config = loadConfig(program.opts().config);
    initLogger(config.logging.level, config.logging.file);
    await cmdRun(config);
  });

program
  .command('update')
  .description('Update mbus2mqtt from GitHub and restart service')
  .action(async () => {
    await cmdUpdate();
  });

program
  .command('setup')
  .description('USB-Adapter erkennen und Ports konfigurieren')
  .action(async () => {
    const configPath = program.opts().config || '/opt/mbus2mqtt/config/config.yaml';
    await withDaemonPaused(() => cmdSetup(configPath));
  });

program
  .command('test-mqtt')
  .description('Alle Zähler lesen und sofort per MQTT senden (Diagnose)')
  .action(async () => {
    const config = loadConfig(program.opts().config);
    initLogger(config.logging.level, config.logging.file);
    await withDaemonPaused(() => cmdTestMqtt(config));
  });

program
  .command('config-ha')
  .description('Home Assistant Discovery anzeigen, bereinigen oder neu senden')
  .option('--clean', 'Alte retained Discovery-Messages vom Broker löschen')
  .option('--reset', 'Löschen + Discovery neu senden')
  .action(async (opts) => {
    const config = loadConfig(program.opts().config);
    initLogger(config.logging.level, config.logging.file);
    await cmdConfigHA(config, opts);
  });

program
  .command('config')
  .description('Config-Datei im Editor öffnen')
  .action(async () => {
    const fs = require('fs');
    const { execSync } = require('child_process');
    const configPath = program.opts().config;
    const paths = configPath ? [configPath] : ['/etc/mbus2mqtt/config.yaml', './config.yaml'];
    const found = paths.find((p: string) => fs.existsSync(p));
    if (!found) {
      console.log(`  ❌ Config nicht gefunden. Gesucht: ${paths.join(', ')}`);
      return;
    }
    const editor = process.env.EDITOR || process.env.VISUAL || 'nano';
    try {
      execSync(`${editor} ${found}`, { stdio: 'inherit' });
    } catch {
      console.log(`  ❌ Editor "${editor}" konnte nicht gestartet werden`);
    }
  });

function serviceAction(action: 'start' | 'stop' | 'restart' | 'status'): void {
  const { execSync } = require('child_process');
  const fs = require('fs');
  const isSystemd = fs.existsSync('/run/systemd/system');
  const cmd = isSystemd
    ? `sudo systemctl ${action} mbus2mqtt`
    : `rc-service mbus2mqtt ${action}`;
  try {
    execSync(cmd, { stdio: 'inherit' });
    if (action !== 'status') {
      const msg = { start: 'gestartet', stop: 'gestoppt', restart: 'neu gestartet' }[action];
      console.log(`  ✅ mbus2mqtt ${msg}`);
    }
  } catch (err: any) {
    // status commands use non-zero exit codes to indicate state, not errors:
    // systemd: 3=inactive/dead, 4=not-found; rc-service: 3=stopped, 1=crashed
    if (action === 'status') return;
    console.log(`  ❌ ${action} fehlgeschlagen — evtl. sudo nötig?`);
  }
}

program
  .command('start')
  .description('Dienst starten')
  .action(() => serviceAction('start'));

program
  .command('stop')
  .description('Dienst stoppen')
  .action(() => serviceAction('stop'));

program
  .command('restart')
  .description('Dienst neu starten')
  .action(() => serviceAction('restart'));

program
  .command('status')
  .description('Dienst-Status anzeigen')
  .action(() => serviceAction('status'));

program.addHelpText('after', `
Befehle im Detail:

  Hinweis: scan, read, list --read, setup und test-mqtt halten den laufenden Dienst
  automatisch an (sonst kollidieren die M-Bus-Telegramme) und starten ihn danach neu.

  scan                    M-Bus-Geräte auf konfigurierten Ports suchen
    -e, --extended        Alle Baudraten testen (300–921600, bis zu 80 min/Port)
    -p, --port <alias>    Nur diesen Port scannen (z.B. usb0, usb1)
    -a, --add             Gefundene Geräte automatisch in Config aufnehmen
    Beispiele:
      m2q scan
      m2q scan -p usb1 --add
      m2q scan -e

  list                    Konfigurierte Geräte und letzte Werte anzeigen
    -r, --read            Vor der Anzeige alle Zähler frisch lesen
    -m, --mqtt            Gelesene Werte zusätzlich per MQTT senden (nur mit -r)
    Beispiel:
      m2q list -r -m

  read <device-id>        Einen einzelnen Zähler per Secondary Address lesen
    Beispiel:
      m2q read 12345678ABCD0107

  run                     Daemon starten: zyklisch lesen und per MQTT senden

  update                  mbus2mqtt von GitHub aktualisieren und Dienst neu starten

  setup                   USB-Adapter erkennen und Ports in der Config eintragen

  test-mqtt               Alle Zähler einmal lesen und sofort per MQTT senden (Diagnose)

  config-ha               Home Assistant Discovery verwalten
    --clean               Alte retained Discovery-Messages vom Broker löschen
    --reset               Löschen + Discovery neu senden

  config                  Config-Datei im Editor öffnen ($EDITOR / nano)

  start | stop | restart | status
                          Systemd-/OpenRC-Dienst mbus2mqtt steuern

Globale Optionen:
  -c, --config <path>     Pfad zur Config-Datei
                          (Standard: /etc/mbus2mqtt/config.yaml oder ./config.yaml)
`);

program.parse();
