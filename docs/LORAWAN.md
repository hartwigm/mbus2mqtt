# LoRaWAN-Zähler in mbus2mqtt

mbus2mqtt kann neben M-Bus-Zählern auch LoRaWAN-Funkzähler verarbeiten. Die Zähler
senden ihre Werte selbst. Ein LoRaWAN-Gateway empfängt sie, **ChirpStack** entschlüsselt
sie, und mbus2mqtt holt die Meldungen per MQTT ab. Danach werden sie wie M-Bus-Werte
veröffentlicht (Home Assistant + house.ai).

```
Zähler ──Funk 868 MHz──▶ wAP LR8G ──UDP 1700──▶ ChirpStack Gateway Bridge
                                                    │ MQTT eu868/gateway/…
                                                    ▼
                                               ChirpStack v4 ──MQTT application/<app>/device/<eui>/event/up
                                                                    │ (Mosquitto im ChirpStack-Container)
                                                                    ▼
                                               mbus2mqtt (lorawan:) ──▶ Haupt-Broker: HA-State/Discovery + house.ai
```

## Konfiguration in mbus2mqtt

Abschnitt `lorawan:` in `/etc/mbus2mqtt/config.yaml` (Vorlage in `config/config.example.yaml`):

```yaml
lorawan:
  broker: "mqtt://192.168.178.74:1883"   # Mosquitto im ChirpStack-Container
  username: "mbus2mqtt"                  # braucht nur Leserecht auf application/#
  password: "…"
  application_id: "<ChirpStack-Application-UUID>"   # optional, sonst alle Applications
  homeassistant: false                   # nur house.ai; false entfernt auch zuvor angelegte HA-Entitäten
  devices:
    - dev_eui: "04b6481958579011"
      name: "WZ EG3 8ZRI0170892411"
      medium: "water"                    # water | warm_water
      meter_number: "8ZRI0170892411"     # house.ai-Zählernummer (Default: dev_eui)
      # value_factor: 1                  # Faktor auf den m³-Wert
      # value_offset: 0.0                # Mechanik − Elektronik (m³), nach dem Faktor addiert
      # decoder: zenner                  # Standard
```

Veröffentlicht wird:

| Ziel | Topic | Inhalt |
|------|-------|--------|
| HA-Discovery | `homeassistant/sensor/mbus2mqtt_<property>_<dev_eui>/config` | Wasserzähler-Sensor (m³, `total_increasing`) |
| HA-State | `mbus2mqtt/<property>/<dev_eui>/state` (retained) | `value`, `unit`, Attribute `rssi_dbm`, `snr_db`, `fcnt`, `serial`, `manufacturer` |
| house.ai | `property/<property>/meters/<meter_number>` | `{value, timestamp}`, höchstens einmal pro Stunde |

Hinweise:
- Es gibt kein Abfrageintervall. Werte kommen nur, wenn der Zähler sendet.
- Meldungen, während mbus2mqtt nicht läuft, gehen verloren (nicht retained). Der nächste Tageswert holt das nach.
- In der Web-UI von mbus2mqtt erscheinen die LoRaWAN-Zähler (noch) nicht.
- Im ChirpStack muss `[integration.mqtt] json = true` gesetzt sein (Standard).

## Payload-Format ZENNER/Minol (`decoder: zenner`)

Erstes Byte: oberes Nibble = Pakettyp (SP*n*), unteres Nibble = Untertyp.

| Paket | Beispiel | Bedeutung |
|-------|----------|-----------|
| SP1.1 | `11 9f210000` | Tageswert, uint32 little endian in **Litern** → 0x219f = 8607 l = 8,607 m³ |
| SP9.2 | `92 2520…` | statische Geräteinfo (wird nur roh geloggt) |
| SP9.3 | `93 01 11248970 496a 01 16 …` | Kennung: Seriennummer BCD LE (`70892411`), Hersteller 0x6a49 = `ZRI`, Version, Medium 0x16 = Kaltwasser |

Unbekannte Pakete werden roh (hex) ins Log geschrieben: `LoRaWAN: <name> SP<x>.<y> <hex>`.
Frames ohne Nutzdaten (nur MAC-Kommandos) werden ignoriert.

> Die Einheit Liter ist aus den Daten abgeleitet. Beim ersten Vor-Ort-Termin mit der Zähleranzeige
> abgleichen und bei Bedarf `value_factor`/`value_offset` setzen.

## Installation BT6 (Bullentäle 6), Stand 2026-11-30

### Gateway: MikroTik wAP LR8G kit (Keller)
- RouterOS 7.20.7, Identity `lora-gw-wap`, Gateway-EUI `04F41CFFFFC16144`.
- Netzwerk: Netgear-Switch Port 2, IP 192.168.17.188 (DHCP, Reservierung empfohlen).
- Strom: **nur passives PoE 9–28 V** → mitgelieferten PoE-Injektor + 24-V-Netzteil verwenden (kein 802.3af/at).
- Zugang: SSH mit Infra-Key als `admin`. Werkstemplate „WISP AP“ sperrt ether1; Regel 0
  „Verwaltung aus AS43 + BT6“ erlaubt tcp 22/80/443/8291 aus der Adressliste `verwaltung`.
- LoRa: `/iot lora` gateway-0 aktiv, Kanalplan eu-868, Antenne uFL, Server „ChirpStack-BT6“
  → 192.168.178.74:1700 (UDP).
- Diagnose (per SSH; den ersten Befehl mit `:put x;` einleiten, sonst sporadisch Parserfehler):
  `:put x; /iot lora print detail` (rx-packets), `/iot lora traffic print detail` (letzte Pakete).

### ChirpStack: LXC 203 `chirpstack` auf proxmox-bt6
- Debian 13, IP 192.168.178.74 (DHCP, Reservierung empfohlen), startet mit dem Host.
- ChirpStack 4 (nur Region eu868) + Gateway Bridge (Semtech UDP :1700) + PostgreSQL + Redis + Mosquitto :1883.
- Web-UI: http://192.168.178.74:8080 (Kachel „ChirpStack LoRaWAN“ im Opsboard unter BT6).
  **Standard-Login ändern.**
- Mosquitto-Benutzer: `chirpstack` (lesen/schreiben `#`, intern), `mbus2mqtt` (nur lesen `application/#`).
- Passwörter: `C:\claude\.secrets\bt6_chirpstack.env` (nicht im Repo).
- Config-Dateien: `/etc/chirpstack/chirpstack.toml`, `/etc/chirpstack/region_eu868.toml`,
  `/etc/chirpstack-gateway-bridge/chirpstack-gateway-bridge.toml` (Topic-Präfix `eu868/`).
  Achtung: Die Dateien schreiben `key = "…"` mit Leerzeichen.

### Objekte in ChirpStack
- Application `bt6-zaehler` (`71807449-6027-4ab3-981b-4bda485d1ac4`).
- Geräteprofil „ZENNER Minolas B.One Wasserzaehler (OTAA)“: LoRaWAN 1.0.3, Rev A, Klasse A.
- Geräte (OTAA, JoinEUI `04b6480000000000`; AppKey aus dem Lieferschein; bei LoRaWAN 1.0.x im
  ChirpStack-Feld **nwkKey** eintragen):

| Zähler (Seriennr.) | DevEUI | Ort | Status 2026-11-30 |
|--------------------|--------|-----|-------------------|
| 8ZRI0170892411 | `04b6481958579011` | EG3 | angemeldet 29.11. 00:13 UTC, sendet |
| 8ZRI0170892398 | `04b6481958579116` | EG3 | noch keine Anmeldung |

Die Zähler (ZENNER Minolas B.One, Q3 2,5, T30) haben sich ohne IR-Aktivierung von selbst angemeldet.
Falls ein Zähler stumm bleibt: IR-Schnittstelle > 8 s mit hellem Licht anleuchten (kein LED-Licht)
oder per ZENNER-Optokopf/MinoConnect aktivieren.

### mbus2mqtt: LXC 202 auf proxmox-bt6
- Abschnitt `lorawan:` wie oben mit `homeassistant: false` (Werte nur nach house.ai), beide Zähler
  eingetragen, house.ai-Nummer = aufgedruckte Seriennummer.
- Update: `sh /opt/mbus2mqtt/deploy/update.sh`. Bleibt der Dienst danach auf „crashed“ hängen:
  `rc-service mbus2mqtt zap && rc-service mbus2mqtt start`.

## Fehlersuche

1. **Empfängt das Gateway?** Am wAP `rx-packets` und `/iot lora traffic`. Fremde Geräte in der
   Umgebung sind normal und zeigen, dass der Empfang funktioniert.
2. **Kommt es bei ChirpStack an?** Im Container `journalctl -u chirpstack | grep <dev_eui>`.
   `Unknown device` / `No device-session exists` betrifft fremde Geräte und ist unkritisch.
   Die Event-Historie eines Geräts liegt im Redis-Stream `device:{<dev_eui>}:stream:event`
   (Protobuf), sichtbar auch in der Web-UI unter Gerät → Events.
3. **Holt mbus2mqtt ab?** Im Log `/var/log/mbus2mqtt.log`:
   `LoRaWAN: connected to …` beim Start, danach je Meldung `LoRaWAN: <name> SP1.1 … → x m³`.
