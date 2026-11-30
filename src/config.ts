import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { Config, LoraWanConfig } from './types';

const CONFIG_PATHS = [
  '/etc/mbus2mqtt/config.yaml',
  path.join(process.cwd(), 'config.yaml'),
];

export function loadConfig(configPath?: string): Config {
  const candidates = configPath ? [configPath] : CONFIG_PATHS;

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, 'utf-8');
      const cfg = yaml.load(raw) as Partial<Config>;
      return validate(cfg, p);
    }
  }

  throw new Error(`No config found. Searched: ${candidates.join(', ')}`);
}

// YAML may yield numbers (e.g. `location: 47`); empty strings count as unset.
function optionalString(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s || undefined;
}

// "Gerätename · Standort" (whichever is set), or '' when neither is configured.
export function gatewayLabel(config: Pick<Config, 'gateway_name' | 'location'>): string {
  return [config.gateway_name, config.location].filter(Boolean).join(' · ');
}

function validateLoraWan(lw: LoraWanConfig | undefined, property: string): LoraWanConfig | undefined {
  if (!lw) return undefined;
  if (!lw.broker) throw new Error(`config: 'lorawan.broker' is required`);
  const devices = (lw.devices || []).map(d => {
    const eui = String(d.dev_eui ?? '').toLowerCase();
    if (!/^[0-9a-f]{16}$/.test(eui)) throw new Error(`config: lorawan device '${d.name}' has invalid dev_eui '${d.dev_eui}'`);
    if (d.decoder && d.decoder !== 'zenner') throw new Error(`config: lorawan device ${eui}: unknown decoder '${d.decoder}'`);
    return {
      ...d,
      dev_eui: eui,
      name: String(d.name ?? eui),
      medium: d.medium || 'water',
      meter_number: optionalString(d.meter_number),
    };
  });
  return {
    broker: String(lw.broker),
    username: lw.username != null ? String(lw.username) : '',
    password: lw.password != null ? String(lw.password) : '',
    client_id: lw.client_id ? String(lw.client_id) : `mbus2mqtt-${property}-lorawan`,
    application_id: optionalString(lw.application_id),
    homeassistant: lw.homeassistant !== false,
    devices,
  };
}

function validate(cfg: Partial<Config>, filePath: string): Config {
  if (!cfg.property) throw new Error(`config: 'property' is required`);
  if (!cfg.mqtt?.broker) throw new Error(`config: 'mqtt.broker' is required`);
  // No ports is allowed: the daemon still comes up on MQTT (publishing its IP via
  // the status beacon) and serves the web UI, so a box can be located and set up
  // remotely before an M-Bus adapter is attached. It just performs no reads.
  if (!cfg.ports?.length) {
    console.warn(`config: no ports configured — starting without M-Bus reads (MQTT/IP beacon + web UI only)`);
  }

  for (const dev of cfg.devices || []) {
    const port = (cfg.ports || []).find(p => p.alias === dev.port);
    if (!port) {
      throw new Error(`config: device ${dev.secondary_address} references unknown port '${dev.port}'`);
    }
  }

  return {
    property: cfg.property,
    gateway_name: optionalString(cfg.gateway_name),
    location: optionalString(cfg.location),
    mqtt: {
      broker: String(cfg.mqtt!.broker),
      // YAML parses unquoted numeric values (e.g. password: 123456) as numbers;
      // mqtt.js requires strings or the CONNECT packet gets malformed.
      username: cfg.mqtt!.username != null ? String(cfg.mqtt!.username) : '',
      password: cfg.mqtt!.password != null ? String(cfg.mqtt!.password) : '',
      client_id: cfg.mqtt!.client_id ? String(cfg.mqtt!.client_id) : `mbus2mqtt-${cfg.property}`,
    },
    ports: cfg.ports ?? [],
    devices: cfg.devices || [],
    lorawan: validateLoraWan(cfg.lorawan, cfg.property),
    read_interval_minutes: cfg.read_interval_minutes || 15,
    logging: {
      level: cfg.logging?.level || 'info',
      file: cfg.logging?.file,
    },
    state_file: cfg.state_file || '/var/lib/mbus2mqtt/state.json',
    web: {
      enabled: cfg.web?.enabled ?? true,
      port: cfg.web?.port ?? 8080,
      bind: cfg.web?.bind ?? '0.0.0.0',
      password: cfg.web?.password != null ? String(cfg.web.password) : '2412',
      auth_log: cfg.web?.auth_log ?? '/var/log/mbus2mqtt-auth.log',
    },
    config_path: filePath,
  };
}
