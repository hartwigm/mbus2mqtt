# mbus2mqtt

M-Bus to MQTT Gateway — liest Smartmeter (Wasser, Wärme, Gas, Strom) über M-Bus USB-Adapter aus und publiziert die Werte per MQTT. Unterstützt Home Assistant Auto-Discovery und house.ai Integration.

## Features

- Automatische Erkennung von M-Bus USB-Adaptern (FTDI, Prolific, CH340)
- Scan mit Fortschrittsanzeige und Extended Scan über alle Baudraten
- Pro-Gerät konfigurierbare Baudrate (für gemischte Busse)
- Home Assistant MQTT Auto-Discovery
- Scheduler mit konfigurierbaren Leseintervallen pro Gerät
- Web-UI mit Sofort-Lesung aller Zähler + HTTP-Trigger (z. B. für house.ai)
- LoRaWAN-Zähler über ChirpStack (z. B. ZENNER/Minol Minolas), Abschnitt `lorawan:` in der Config, siehe [docs/LORAWAN.md](docs/LORAWAN.md)
- Persistenter State (überlebt Neustarts)
- CLI-Tool `m2q` für Scan, Setup, Lesen und Daemon-Betrieb

## Installation

### Raspberry Pi (empfohlen für Standalone-Betrieb)

Auf einem frisch installierten **Raspberry Pi OS Lite** (Bookworm oder Trixie):

```bash
curl -fsSL https://raw.githubusercontent.com/hartwigm/mbus2mqtt/main/deploy/rpi/setup-rpi.sh | sudo bash -s -- M47 2412
```

> 1. Parameter: Property-Name (z.B. `M47`).
> 2. Parameter: Passwort für die Web-UI (Default `2412`, wenn weggelassen).

Unterstützt **Raspberry Pi 2/3/4/5** (armhf und arm64).

Nach der Installation:

```bash
m2q setup                              # USB-Adapter erkennen
sudo nano /etc/mbus2mqtt/config.yaml   # Config anpassen
sudo systemctl start mbus2mqtt         # Dienst starten
```

### Proxmox LXC Container (Alpine Linux)

Auf dem Proxmox Host:

```bash
curl -fsSL https://raw.githubusercontent.com/hartwigm/mbus2mqtt/main/deploy/create-lxc.sh | bash -s -- 200 M47 vmbr0
```

> Parameter: `CTID` `PROPERTY` `BRIDGE`

### Manuelle Installation

```bash
git clone https://github.com/hartwigm/mbus2mqtt.git
cd mbus2mqtt
npm install
npm run build
cp config/config.example.yaml /etc/mbus2mqtt/config.yaml
```

## CLI-Befehle

```
m2q setup                  USB-Adapter erkennen und konfigurieren
m2q scan                   Alle Ports scannen (konfigurierte Baudrate)
m2q scan -e                Extended Scan (alle Baudraten 300–921600)
m2q scan -e -p usb1        Extended Scan nur auf einem Port
m2q list                   Konfigurierte Geräte und letzte Werte
m2q read <device-id>       Einzelnes Gerät auslesen
m2q run                    Daemon starten (liest + publiziert)
m2q update                 Update von GitHub (nur LXC)
```

## Konfiguration

Konfigurationsdatei: `/etc/mbus2mqtt/config.yaml`

```yaml
property: "M47"
gateway_name: "Pi Keller"            # optional: Gerätename
location: "Haus A, Heizungsraum UG"  # optional: Standort

mqtt:
  broker: "mqtt://192.168.133.11:1883"
  username: "mbus2mqtt"
  password: "changeme"

ports:
  - path: "/dev/serial/by-id/usb-FTDI_FT232R_USB_UART_AQ03MP6X-if00-port0"
    alias: "usb0"
    baud_rate: 2400
  - path: "/dev/serial/by-id/usb-Prolific_Technology_Inc._USB-Serial_Controller_DTEAt114J20-if00-port0"
    alias: "usb1"
    baud_rate: 2400

read_interval_minutes: 15

devices:
  - secondary_address: "20135442523B0307"
    port: "usb0"
    name: "WZ 20135442"
    medium: "water"

  # Gerät mit abweichender Baudrate
  - secondary_address: "21000094523B0504"
    port: "usb1"
    name: "Wärmemengenzähler"
    medium: "heat"
    baud_rate: 9600
    read_interval_minutes: 5
```

### Device-Optionen

| Option | Beschreibung |
|--------|-------------|
| `secondary_address` | M-Bus Sekundäradresse (16-stellig hex) |
| `port` | Port-Alias (z.B. `usb0`) |
| `name` | Anzeigename |
| `medium` | `water`, `warm_water`, `heat`, `gas`, `electricity` |
| `baud_rate` | Baudrate für dieses Gerät (überschreibt Port-Standard) |
| `value_factor` | Multiplikator für den **Primärwert** (Default: 0.001 für Wasser). Gilt nur für den Haupt-Zählerwert — die Wärmezähler-Detailattribute (Vorlauf/Rücklauf/Durchfluss/Volumen) werden aus dem M-Bus-VIF-Exponenten skaliert, nicht über `value_factor`. |
| `read_interval_minutes` | Leseintervall (überschreibt globalen Wert) |
| `cold_meter` | *(heat)* Kälte-Zähler an/aus (Default: an). Integriert die Kälteleistung (Vorlauf<Rücklauf) per Riemann-Summe zu `cold_kwh` (kWh) + `cold_power_w` (W). |
| `cold_cp` / `cold_density` | *(heat)* spez. Wärmekapazität kJ/(kg·K) / Dichte kg/m³ für die Kälteberechnung (Default Wasser 4.186 / 1000; bei Glykol anpassen). |
| `cold_max_flow_temp_c` | *(heat)* Vorlauf-Obergrenze °C für die Kältezählung (Default 24). Liegt der Vorlauf darüber, wird nicht gezählt — verhindert Fehlzählung im Heizbetrieb, wenn der Rücklauf kurzzeitig wärmer ist als der Vorlauf. |
| `cold_meter_number` | *(heat)* house.ai-Zählernummer des Kälte-Zählers (Default `<secondary_address>_cold`). |

### Kälte-Zähler (virtuell)

Für jeden Wärmezähler mit `cold_meter` (Default an) entsteht ein **virtueller Kälte-Zähler**:
- **HA**: Sub-Sensoren *Kälte* (kWh, `cold_kwh`) + *Kälteleistung* (W, `cold_power_w`).
- **Web-UI**: eigene Zeile in „Konfigurierte Geräte" mit Badge *virtuell*.
- **house.ai**: der `cold_kwh`-Wert wird zusätzlich unter `property/<property>/meters/<cold_meter_number>`
  weitergeleitet (stündlich/täglich wie die anderen Zähler, sowie bei der Sofort-Lesung).

### Skalierung der Messwerte

node-mbus liefert die rohe Mantisse; der dezimale VIF-Exponent steckt im Unit-String
(`"Flow temperature (1e-2 °C)"`, `"Volume (1e-2 m^3)"`). `src/mbus/reader.ts` wertet ihn je Feld aus
(`vifDecimalFactor`), sodass Temperaturen, Durchfluss und Volumen korrekt skaliert publiziert werden.
Downstream-Consumer (Dashboards) müssen **nicht** mehr nachskalieren.

## Web-UI

Erreichbar unter `http://<host>:<port>/` (Default Port `8080`), Login mit dem
unter `web.password` gesetzten Passwort.

- **Aktualisieren** — Geräteübersicht neu laden
- **Sofort-Lesung & Senden** — liest *alle* Zähler sofort aus und sendet die
  exakten Stände unmittelbar per MQTT (HA-State + house.ai-Topic). Gedacht für
  die Wohnungs-Rücknahme, wenn der genaue Zählerstand aller Zähler zu einem
  bestimmten Zeitpunkt benötigt wird.
- **Rescan** — M-Bus-Ports neu scannen
- **Neustart** / **Update** — Dienst neu starten bzw. von GitHub aktualisieren

### HTTP-Trigger für Sofort-Lesung (Automation)

Damit z. B. house.ai die Rücknahme-Lesung automatisch auslösen kann, gibt es
einen Endpunkt ohne Login. POST oder GET, damit er auch direkt im Browser
aufrufbar ist:

```bash
curl -X POST http://<host>:8080/api/trigger/readout
# oder einfach im Browser öffnen:
#   http://<host>:8080/api/trigger/readout
```

Es gibt bewusst keine Authentifizierung — alle mbus2mqtt-Instanzen liegen im
VPN und sind nie öffentlich erreichbar; das Schlimmste, was ein unerwarteter
Aufruf bewirkt, sind frische Zählerwerte.

Der Request liest alle Zähler, sendet die exakten Stände per MQTT und antwortet
**synchron** mit den Werten als JSON:

```json
{
  "status": "done",
  "started_at": "2026-06-29T10:00:00.000Z",
  "finished_at": "2026-06-29T10:00:08.000Z",
  "trigger": "http",
  "results": [
    { "secondary_address": "20135442523B0307", "name": "WZ 20135442",
      "medium": "water", "value": 123.456, "unit": "m³", "ok": true }
  ]
}
```

## MQTT Topics

```
mbus2mqtt/{property}/{device_id}/state          # Messwerte (HA)
homeassistant/sensor/{uid}/config               # HA Auto-Discovery
property/{property}/meters/{device_id}          # house.ai
mbus2mqtt/status                                # online/offline
```

## Hardware

### Getestete USB-Adapter

- **FTDI FT232R** — Standard M-Bus USB-Adapter
- **Prolific PL2303** — günstiger USB-Seriell-Adapter
- **CH340** — China-Adapter

### Getestete Zähler

- Wasserzähler (Sensus, div. Hersteller, 2400 baud)
- Wärmemengenzähler (9600 baud)

## Zählerstand korrigieren

Abweichungen zwischen Zählwerk und M-Bus-Modul: siehe [docs/ZAEHLERSTAND_KORREKTUR.md](docs/ZAEHLERSTAND_KORREKTUR.md).

## Entwicklung

```bash
npm run dev      # Dev-Mode mit Hot-Reload (tsx watch)
npm run build    # TypeScript kompilieren
npm start        # Daemon starten
```

## Lizenz

MIT
