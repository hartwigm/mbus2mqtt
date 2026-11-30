export interface PortConfig {
  path: string;
  alias: string;
  baud_rate: number;
}

export interface DeviceConfig {
  secondary_address: string;
  port: string;
  name: string;
  medium: 'water' | 'warm_water' | 'heat' | 'gas' | 'electricity';
  value_factor?: number;
  // Additive correction (mechanical display − electronic M-Bus value) in the
  // device's unit (m³ for water, kWh for heat/electricity). Applied AFTER
  // value_factor to the main value only; attributes/raw_records stay untouched.
  value_offset?: number;
  read_interval_minutes?: number;
  baud_rate?: number;
  // Cooling energy meter (Riemann integral over cooling power). Heat meters do
  // not count in cooling mode (Vorlauf < Rücklauf); we integrate the cooling
  // power from flow/return temps + flow rate ourselves. Opt-in: set true to
  // enable (only meaningful for medium 'heat').
  cold_meter?: boolean;
  cold_cp?: number;      // specific heat kJ/(kg·K), default 4.186 (water)
  cold_density?: number; // density kg/m³, default 1000 (water)
  // Flow temperature ceiling °C for cooling (default 24). Above it a negative
  // spread (return > flow) is heating-circuit noise and is not counted.
  cold_max_flow_temp_c?: number;
  // Baseline kWh added to the accumulated cold_kwh on publish/display (NOT stored
  // in state). Use to seed a starting value after a host migration, where the
  // local accumulator (state.json) restarts at 0. Analogous to value_offset.
  cold_kwh_offset?: number;
  // house.ai meter number the cooling counter is forwarded under
  // (property/<property>/meters/<nr>). Default: `${secondary_address}_cold`.
  cold_meter_number?: string;
}

// A LoRaWAN meter, received as ChirpStack uplink events instead of M-Bus reads.
export interface LoraWanDeviceConfig {
  dev_eui: string;           // 16 hex chars, lower case
  name: string;
  medium: 'water' | 'warm_water';
  decoder?: 'zenner';        // payload format, default zenner
  value_factor?: number;     // applied to the decoded m³ value, default 1
  value_offset?: number;     // added after value_factor (m³), default 0
  meter_number?: string;     // house.ai meter number, default dev_eui
}

// ChirpStack MQTT integration (application/<id>/device/<eui>/event/up).
export interface LoraWanConfig {
  broker: string;
  username: string;
  password: string;
  client_id?: string;
  application_id?: string;   // ChirpStack application UUID; default: all (+)
  homeassistant?: boolean;   // publish HA discovery + state, default true
  devices: LoraWanDeviceConfig[];
}

export interface MqttConfig {
  broker: string;
  username: string;
  password: string;
  client_id?: string;
}

export interface WebConfig {
  enabled: boolean;
  port: number;
  bind: string;
  password: string;
  auth_log: string;
}

export interface Config {
  property: string;
  // Optional identification of this gateway box (shown in CLI, web UI, /health
  // and the MQTT heartbeat) — helps telling several gateways of one property apart.
  gateway_name?: string;
  location?: string;
  mqtt: MqttConfig;
  ports: PortConfig[];
  devices: DeviceConfig[];
  lorawan?: LoraWanConfig;
  read_interval_minutes: number;
  logging: {
    level: string;
    file?: string;
  };
  state_file: string;
  web: WebConfig;
  // File the config was loaded from — lets the web UI append new devices.
  config_path?: string;
}

export interface MeterReading {
  device_id: string;
  name: string;
  medium: string;
  value: number;
  unit: string;
  timestamp: string;
  attributes?: Record<string, number>;
  raw_records?: Record<string, unknown>[];
}

export interface DeviceState {
  last_value: number | null;
  last_unit: string;
  last_read: string | null;
  last_ha_publish: string | null;
  last_houseai_hourly: string | null;
  last_houseai_daily: string | null;
  read_errors: number;
  // Last published flow/return temperatures — used to trigger an HA re-publish
  // when they change even if the main energy value did not (cooling control).
  last_flow_temp_c?: number | null;
  last_return_temp_c?: number | null;
  // Cooling energy counter (kWh), accumulated via Riemann integration of the
  // cooling power across reads. last_cold_ts marks the previous integration step.
  cold_kwh?: number;
  last_cold_ts?: string | null;
}

export type StateStore = Record<string, DeviceState>;

// Result of an on-demand readout of a single device (web UI / HTTP trigger).
export interface ImmediateReadResult {
  secondary_address: string;
  name: string;
  medium: string;
  value: number | null;
  unit: string | null;
  ok: boolean;
}
