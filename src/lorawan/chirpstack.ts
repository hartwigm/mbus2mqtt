import * as mqtt from 'mqtt';
import { Config, LoraWanDeviceConfig } from '../types';
import { MqttPublisher } from '../mqtt/client';
import { ReadingsStore } from '../store/readings-store';
import { buildDiscovery } from '../mqtt/ha-discovery';
import { haStateTopic, houseAiTopic } from '../mqtt/topics';
import { shouldPublishHouseAiHourly } from '../scheduler/strategies';
import { getLogger } from '../util/logger';
import { decodeZenner } from './zenner';

// Subset of a ChirpStack v4 uplink event (MQTT integration, JSON encoding).
interface UplinkEvent {
  deviceInfo?: { devEui?: string; deviceName?: string };
  fCnt?: number;
  fPort?: number;
  data?: string;            // base64 FRMPayload
  rxInfo?: { rssi?: number; snr?: number }[];
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Receives LoRaWAN meter uplinks from a ChirpStack broker and republishes them
 * like M-Bus readings: HA state (+ discovery) and house.ai meter topic on the
 * main broker. Meters push their values themselves, so there is no polling.
 */
export class ChirpStackBridge {
  private client: mqtt.MqttClient | null = null;
  // Latest identification/radio info per device, merged into the HA attributes.
  private info = new Map<string, Record<string, number | string>>();

  constructor(
    private config: Config,
    private publisher: MqttPublisher,
    private store: ReadingsStore,
  ) {}

  private get devices(): LoraWanDeviceConfig[] {
    return this.config.lorawan?.devices ?? [];
  }

  private get haEnabled(): boolean {
    return this.config.lorawan?.homeassistant !== false;
  }

  async publishDiscovery(): Promise<void> {
    for (const dev of this.devices) {
      if (!this.haEnabled) {
        // Remove entities a previous run may have announced (empty retained
        // config deletes them in HA) and the retained state.
        const disc = buildDiscovery(this.config.property, { secondary_address: dev.dev_eui, name: dev.name, medium: dev.medium });
        await this.publisher.publish(disc.topic, '', true);
        await this.publisher.publish(haStateTopic(this.config.property, dev.dev_eui), '', true);
        continue;
      }
      const disc = buildDiscovery(
        this.config.property,
        { secondary_address: dev.dev_eui, name: dev.name, medium: dev.medium },
        { manufacturer: 'ZENNER', model: `LoRaWAN ${dev.medium}` },
      );
      await this.publisher.publish(disc.topic, disc.payload, true);
      getLogger().info(`Published HA discovery for ${dev.name} (LoRaWAN)`);
    }
  }

  start(): void {
    const lw = this.config.lorawan;
    if (!lw) return;
    const log = getLogger();
    const url = /^(mqtt|mqtts|ws|wss):\/\//.test(lw.broker) ? lw.broker : `mqtt://${lw.broker}`;
    const topic = `application/${lw.application_id ?? '+'}/device/+/event/up`;

    this.client = mqtt.connect(url, {
      username: lw.username || undefined,
      password: lw.password || undefined,
      clientId: lw.client_id,
      keepalive: 60,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
      protocolVersion: 4,
    });
    this.client.on('connect', () => {
      log.info(`LoRaWAN: connected to ${lw.broker}, subscribing ${topic}`);
      this.client!.subscribe(topic, { qos: 1 }, err => {
        if (err) log.error(`LoRaWAN: subscribe failed: ${err.message}`);
      });
    });
    this.client.on('error', err => log.error(`LoRaWAN MQTT error: ${err.message}`));
    this.client.on('message', (_t, payload) => {
      this.handleUplink(payload).catch(err => log.error(`LoRaWAN: uplink handling failed: ${err}`));
    });
  }

  async stop(): Promise<void> {
    if (!this.client) return;
    await new Promise<void>(res => this.client!.end(true, {}, () => res()));
    this.client = null;
  }

  async handleUplink(payload: Buffer): Promise<void> {
    const log = getLogger();
    let ev: UplinkEvent;
    try {
      ev = JSON.parse(payload.toString());
    } catch {
      log.warn('LoRaWAN: uplink is not JSON (set ChirpStack integration.mqtt json=true)');
      return;
    }
    const eui = ev.deviceInfo?.devEui?.toLowerCase();
    const dev = this.devices.find(d => d.dev_eui === eui);
    if (!eui || !dev) {
      log.debug(`LoRaWAN: uplink from unconfigured device ${eui ?? '?'}`);
      return;
    }
    if (!ev.data) return; // MAC-only frame (fPort 0)

    const decoded = decodeZenner(Buffer.from(ev.data, 'base64'));
    const rx = ev.rxInfo?.[0];
    const info = this.info.get(eui) ?? {};
    if (rx?.rssi !== undefined) info.rssi_dbm = rx.rssi;
    if (rx?.snr !== undefined) info.snr_db = rx.snr;
    if (ev.fCnt !== undefined) info.fcnt = ev.fCnt;
    if (decoded.serial) info.serial = decoded.serial;
    if (decoded.manufacturer) info.manufacturer = decoded.manufacturer;
    this.info.set(eui, info);

    log.info(`LoRaWAN: ${dev.name} ${decoded.packet} ${decoded.raw}${decoded.volume_m3 !== undefined ? ` → ${decoded.volume_m3} m³` : ''}`);
    if (decoded.volume_m3 === undefined) return;

    const value = round3(decoded.volume_m3 * (dev.value_factor ?? 1) + (dev.value_offset ?? 0));
    const now = new Date().toISOString();
    const state = this.store.get(eui);

    if (this.haEnabled) await this.publisher.publish(haStateTopic(this.config.property, eui), {
      value,
      unit: 'm³',
      medium: dev.medium,
      name: dev.name,
      timestamp: now,
      attributes: { ...info },
    }, true);

    const update: Parameters<ReadingsStore['update']>[1] = {
      last_value: value,
      last_unit: 'm³',
      last_read: now,
      read_errors: 0,
    };
    if (shouldPublishHouseAiHourly(state)) {
      await this.publisher.publish(
        houseAiTopic(this.config.property, dev.meter_number ?? eui),
        { value, timestamp: now },
      );
      update.last_houseai_hourly = now;
    }
    this.store.update(eui, update);
    this.store.save();
  }
}
