import { Config, DeviceConfig, DeviceState, ImmediateReadResult, MeterReading } from '../types';
import { PortManager } from '../mbus/port-manager';
import { MqttPublisher } from '../mqtt/client';
import { ReadingsStore } from '../store/readings-store';
import { accumulateCold, round3 } from '../cold/coldMeter';
import { buildDiscovery, buildSubDiscoveries, normalizeToHAUnit } from '../mqtt/ha-discovery';
import { haStateTopic, houseAiTopic } from '../mqtt/topics';
import { shouldPublishHA, shouldPublishHouseAiHourly, isDailyWindow } from './strategies';
import { getLogger } from '../util/logger';

const TICK_MS = 60 * 1000; // check every minute

// Hard ceiling on how long the single-flight read lock may stay held. A normal
// cycle is bounded (getData times out at 30s/device, scanSecondary at 600s), so
// a lock older than this means a tick hung on some await and would otherwise
// disable the scheduler forever (this exact wedge took BT6 offline for ~21h on
// 2026-07-13 when a QoS-1 publish never got its PUBACK). Force-release so the
// loop self-heals.
const READ_LOCK_MAX_AGE_MS = 30 * 60 * 1000;

export class Scheduler {
  private config: Config;
  private portManager: PortManager;
  private mqttClient: MqttPublisher;
  private store: ReadingsStore;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private reading = false;
  private readingSince = 0;
  private firstTick = true;

  constructor(config: Config, portManager: PortManager, mqttClient: MqttPublisher, store: ReadingsStore) {
    this.config = config;
    this.portManager = portManager;
    this.mqttClient = mqttClient;
    this.store = store;
  }

  async publishDiscovery(): Promise<void> {
    const log = getLogger();
    for (const device of this.config.devices) {
      const disc = buildDiscovery(this.config.property, device);
      await this.mqttClient.publish(disc.topic, disc.payload, true);
      const subs = buildSubDiscoveries(this.config.property, device);
      for (const sub of subs) {
        await this.mqttClient.publish(sub.topic, sub.payload, true);
      }
      log.info(`Published HA discovery for ${device.name}${subs.length ? ` (+${subs.length} sub-sensors)` : ''}`);
    }
  }

  private getDeviceInterval(device: DeviceConfig): number {
    return (device.read_interval_minutes || this.config.read_interval_minutes) * 60 * 1000;
  }

  // Cooling meter is opt-in: only for heat meters with cold_meter: true.
  private coldEnabled(device?: DeviceConfig): boolean {
    return !!device && device.medium === 'heat' && device.cold_meter === true;
  }

  // house.ai meter number for the cooling counter of a heat meter.
  private coldMeterNumber(device: DeviceConfig): string {
    return device.cold_meter_number || `${device.secondary_address}_cold`;
  }

  // Integrate cooling energy (Riemann) for heat meters and inject the
  // cold_kwh/cold_power_w attributes into the reading so they get published.
  // Counter + last step timestamp persist in the ReadingsStore. Opt-out via
  // device.cold_meter = false; default on for medium 'heat'.
  private applyColdMeter(reading: MeterReading, state: DeviceState, now: string): void {
    if (reading.medium !== 'heat') return;
    const device = this.config.devices.find(d => d.secondary_address === reading.device_id);
    if (!this.coldEnabled(device)) return;
    const res = accumulateCold(
      state.cold_kwh ?? 0,
      state.last_cold_ts ?? null,
      now,
      {
        flow_temp_c: reading.attributes?.flow_temp_c,
        return_temp_c: reading.attributes?.return_temp_c,
        flow_m3h: reading.attributes?.flow_m3h,
      },
      device?.cold_cp,
      device?.cold_density,
      device?.cold_max_flow_temp_c,
    );
    // Baseline offset (e.g. after a host migration) is added to the published/
    // forwarded value only; the stored accumulator stays raw so integration
    // continues cleanly and a state.json migration composes with the offset.
    const offset = device?.cold_kwh_offset ?? 0;
    reading.attributes = {
      ...(reading.attributes || {}),
      cold_kwh: round3(res.cold_kwh + offset),
      cold_power_w: res.cold_power_w,
    };
    this.store.update(reading.device_id, { cold_kwh: res.cold_kwh, last_cold_ts: now });
  }

  private getDevicesDue(): DeviceConfig[] {
    if (this.firstTick) {
      this.firstTick = false;
      return [...this.config.devices];
    }
    const now = Date.now();
    return this.config.devices.filter(dev => {
      const state = this.store.get(dev.secondary_address);
      if (!state.last_read) return true;
      const elapsed = now - new Date(state.last_read).getTime();
      return elapsed >= this.getDeviceInterval(dev);
    });
  }

  async tick(): Promise<void> {
    const log = getLogger();

    if (this.reading) {
      // Previous cycle still running — normally we skip. But if the lock has
      // been held past the ceiling, a prior tick hung on an await; reclaim it
      // so the scheduler can't stay wedged indefinitely.
      const heldMs = Date.now() - this.readingSince;
      if (heldMs < READ_LOCK_MAX_AGE_MS) return;
      log.error(`Read lock stuck for ${Math.round(heldMs / 1000)}s — force-releasing and retrying`);
    }

    const due = this.getDevicesDue();
    if (due.length === 0) return;

    this.reading = true;
    this.readingSince = Date.now();
    try {
      log.info(`Reading ${due.length} device(s)...`);
      const readings = await this.portManager.readDevices(due);
      const now = new Date().toISOString();

      for (const reading of readings) {
        const state = this.store.get(reading.device_id);
        const valueChanged = this.store.hasValueChanged(reading.device_id, reading.value);
        const tempsChanged = this.store.haveTempsChanged(reading.device_id, reading.attributes);

        // Cooling energy (Riemann) — adds cold_kwh/cold_power_w to reading.attributes
        this.applyColdMeter(reading, state, now);

        this.store.update(reading.device_id, {
          last_value: reading.value,
          last_unit: reading.unit,
          last_read: now,
          read_errors: 0,
        });

        // HA payload — normalize unit to match discovery declaration
        const ha = normalizeToHAUnit(reading.value, reading.unit, reading.medium);
        const payload = {
          value: ha.value,
          unit: ha.unit,
          medium: reading.medium,
          name: reading.name,
          timestamp: now,
          attributes: reading.attributes || {},
        };

        if (shouldPublishHA(state, valueChanged, tempsChanged)) {
          const topic = haStateTopic(this.config.property, reading.device_id);
          await this.mqttClient.publish(topic, payload, true);
          this.store.update(reading.device_id, {
            last_ha_publish: now,
            last_flow_temp_c: reading.attributes?.flow_temp_c ?? state.last_flow_temp_c ?? null,
            last_return_temp_c: reading.attributes?.return_temp_c ?? state.last_return_temp_c ?? null,
          });
          log.debug(`HA: ${reading.name} = ${ha.value} ${ha.unit}`);
        }

        // house.ai payload (value + timestamp only)
        const houseAiPayload = { value: reading.value, timestamp: now };

        // Virtual cooling counter → own house.ai meter number (e.g. <addr>_cold)
        const device = this.config.devices.find(d => d.secondary_address === reading.device_id);
        const coldVal = this.coldEnabled(device) ? reading.attributes?.cold_kwh : undefined;
        const coldTopic = (this.coldEnabled(device) && device)
          ? houseAiTopic(this.config.property, this.coldMeterNumber(device)) : null;

        if (shouldPublishHouseAiHourly(state)) {
          const topic = houseAiTopic(this.config.property, reading.device_id);
          await this.mqttClient.publish(topic, houseAiPayload);
          if (coldTopic && coldVal !== undefined) {
            await this.mqttClient.publish(coldTopic, { value: coldVal, timestamp: now });
          }
          this.store.update(reading.device_id, { last_houseai_hourly: now });
          log.debug(`house.ai (hourly): ${reading.name}`);
        }

        const intervalMin = device ? this.getDeviceInterval(device) / 60000 : this.config.read_interval_minutes;
        if (isDailyWindow(intervalMin) && !state.last_houseai_daily?.startsWith(now.slice(0, 10))) {
          const topic = houseAiTopic(this.config.property, reading.device_id);
          await this.mqttClient.publish(topic, houseAiPayload);
          if (coldTopic && coldVal !== undefined) {
            await this.mqttClient.publish(coldTopic, { value: coldVal, timestamp: now });
          }
          this.store.update(reading.device_id, { last_houseai_daily: now });
          log.info(`house.ai (daily): ${reading.name} = ${reading.value} ${reading.unit}`);
        }
      }

      // Track errors for devices that were due but not read
      for (const dev of due) {
        if (!readings.find(r => r.device_id === dev.secondary_address)) {
          const state = this.store.get(dev.secondary_address);
          this.store.update(dev.secondary_address, { read_errors: state.read_errors + 1 });
        }
      }

      this.store.save();
      await this.mqttClient.publishHeartbeat();
      log.info(`Done: ${readings.length}/${due.length} OK`);
    } finally {
      this.reading = false;
    }
  }

  /**
   * Read every configured device right now and publish the exact values to
   * MQTT immediately — both the Home Assistant state topic and the house.ai
   * meters topic — bypassing the usual change/throttle gating. Used for
   * apartment handover ("Rücknahme"), where the precise current meter reading
   * of all meters must be captured on demand from the web UI or an HTTP trigger.
   */
  async readAllNow(): Promise<ImmediateReadResult[]> {
    const log = getLogger();

    // Don't collide with a scheduled tick; wait for it to release the lock.
    const deadline = Date.now() + 60 * 1000;
    while (this.reading && Date.now() < deadline) {
      await new Promise(res => setTimeout(res, 200));
    }
    if (this.reading) throw new Error('Lesung läuft bereits — bitte erneut versuchen');

    this.reading = true;
    this.readingSince = Date.now();
    try {
      const devices = this.config.devices;
      log.info(`Sofort-Lesung: ${devices.length} Gerät(e)...`);
      const readings = await this.portManager.readDevices(devices);
      const now = new Date().toISOString();
      const results: ImmediateReadResult[] = [];

      for (const device of devices) {
        const reading = readings.find(r => r.device_id === device.secondary_address);
        if (!reading) {
          const state = this.store.get(device.secondary_address);
          this.store.update(device.secondary_address, { read_errors: state.read_errors + 1 });
          results.push({
            secondary_address: device.secondary_address,
            name: device.name,
            medium: device.medium,
            value: null,
            unit: null,
            ok: false,
          });
          continue;
        }

        this.applyColdMeter(reading, this.store.get(reading.device_id), now);

        this.store.update(reading.device_id, {
          last_value: reading.value,
          last_unit: reading.unit,
          last_read: now,
          read_errors: 0,
        });

        // HA state — force publish the exact current value
        const ha = normalizeToHAUnit(reading.value, reading.unit, reading.medium);
        await this.mqttClient.publish(
          haStateTopic(this.config.property, reading.device_id),
          {
            value: ha.value,
            unit: ha.unit,
            medium: reading.medium,
            name: reading.name,
            timestamp: now,
            attributes: reading.attributes || {},
          },
          true,
        );
        this.store.update(reading.device_id, {
          last_ha_publish: now,
          last_flow_temp_c: reading.attributes?.flow_temp_c ?? null,
          last_return_temp_c: reading.attributes?.return_temp_c ?? null,
        });

        // house.ai — force publish the exact reading for the handover
        await this.mqttClient.publish(
          houseAiTopic(this.config.property, reading.device_id),
          { value: reading.value, timestamp: now },
        );

        // Virtual cooling counter → own house.ai meter number
        const coldVal = this.coldEnabled(device) ? reading.attributes?.cold_kwh : undefined;
        if (coldVal !== undefined) {
          await this.mqttClient.publish(
            houseAiTopic(this.config.property, this.coldMeterNumber(device)),
            { value: coldVal, timestamp: now },
          );
        }

        results.push({
          secondary_address: device.secondary_address,
          name: device.name,
          medium: device.medium,
          value: reading.value,
          unit: reading.unit,
          ok: true,
        });
        if (coldVal !== undefined) {
          results.push({
            secondary_address: this.coldMeterNumber(device),
            name: `${device.name} · Kälte`,
            medium: 'kälte',
            value: coldVal,
            unit: 'kWh',
            ok: true,
          });
        }
      }

      this.store.save();
      await this.mqttClient.publishHeartbeat();
      const okCount = results.filter(r => r.ok).length;
      log.info(`Sofort-Lesung fertig: ${okCount}/${devices.length} OK`);
      return results;
    } finally {
      this.reading = false;
    }
  }

  start(): void {
    const log = getLogger();
    this.running = true;

    const intervals = this.config.devices.map(d =>
      `${d.name}: ${d.read_interval_minutes || this.config.read_interval_minutes}min`
    );
    log.info(`Scheduler started. Intervals: ${intervals.join(', ')}`);

    // Initial read
    this.tick().catch(err => log.error(`Tick error: ${err}`));

    this.timer = setInterval(() => {
      if (this.running) {
        this.tick().catch(err => log.error(`Tick error: ${err}`));
      }
    }, TICK_MS);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
