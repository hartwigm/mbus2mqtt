import { Config } from '../types';
import { PortManager } from '../mbus/port-manager';
import { MqttPublisher } from '../mqtt/client';
import { ReadingsStore } from '../store/readings-store';
import { Scheduler } from '../scheduler/scheduler';
import { WebServer } from '../web/server';
import { getLogger } from '../util/logger';
import { gatewayLabel } from '../config';
import { ChirpStackBridge } from '../lorawan/chirpstack';

export async function cmdRun(config: Config): Promise<void> {
  const log = getLogger();
  const label = gatewayLabel(config);
  log.info(`mbus2mqtt starting for property: ${config.property}${label ? ` (${label})` : ''}`);

  const portManager = new PortManager(config);
  const mqttClient = new MqttPublisher(config.mqtt);
  mqttClient.setIdentity({ gateway_name: config.gateway_name, location: config.location });
  const store = new ReadingsStore(config.state_file);
  const scheduler = new Scheduler(config, portManager, mqttClient, store);
  const webServer = config.web.enabled
    ? new WebServer(config, portManager, store, scheduler, mqttClient)
    : null;
  const lorawan = config.lorawan?.devices.length
    ? new ChirpStackBridge(config, mqttClient, store)
    : null;

  // Graceful shutdown
  const shutdown = async () => {
    log.info('Shutting down...');
    scheduler.stop();
    if (lorawan) await lorawan.stop();
    if (webServer) await webServer.stop();
    await portManager.disconnectAll();
    await mqttClient.disconnect();
    store.save();
    log.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  try {
    // Connect MQTT first so the "online <ip>" status beacon is published before
    // we touch the serial ports. Opening a missing/broken adapter can block on
    // slow timeouts (or the box may have no working adapter at all) — we still
    // want the gateway locatable by IP via MQTT and reachable on the web UI.
    // Port connect failures are non-fatal (PortManager.connectAll catches them).
    await mqttClient.connect();
    await portManager.connectAll();
    await scheduler.publishDiscovery();
    if (lorawan) {
      await lorawan.publishDiscovery();
      lorawan.start();
    }
    scheduler.start();

    if (webServer) {
      try {
        await webServer.start();
      } catch (err) {
        log.error(`Web UI failed to start: ${err}`);
      }
    }

    // Re-publish discovery every 6 hours
    setInterval(() => {
      scheduler.publishDiscovery().catch(err => log.error(`Discovery error: ${err}`));
      lorawan?.publishDiscovery().catch(err => log.error(`LoRaWAN discovery error: ${err}`));
    }, 6 * 60 * 60 * 1000);

  } catch (err) {
    log.error(`Startup failed: ${err}`);
    await shutdown();
  }
}
