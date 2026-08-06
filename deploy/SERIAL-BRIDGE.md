# Serial-Bridge (Wartungsmodus) — Zähler aus der Ferne parametrieren

Damit lässt sich die M-Bus-/USB-Schnittstelle eines entfernten Gateways über das
VPN auf dem eigenen PC als **virtueller COM-Port** bereitstellen. Ein
Parametrier-Programm (z. B. das NZR-Tool) greift dann direkt auf den Zähler zu,
ohne dass man vor Ort sein muss.

## Warum ein Wartungsmodus?

Der Daemon hält den seriellen Port **exklusiv** offen, solange er läuft — ein
zweites Programm kann nicht gleichzeitig zugreifen. Der Wartungsmodus pausiert
deshalb den Daemon, gibt den Port frei und startet `ser2net` darauf. Nach Ablauf
des Zeitfensters (oder auf Abruf) gibt der Daemon den Port automatisch wieder
zurück und nimmt den Normalbetrieb auf.

## Kette

```
NZR-Programm (Windows)
  → virtueller COM-Port (RFC2217-fähig: HW-group HW VSP3 oder com0com+com2tcp)
    → TCP über VPN / SSH-Tunnel
      → ser2net auf dem Gateway (RFC2217) auf /dev/serial/by-id/...
        → M-Bus-USB-Adapter → Zähler
```

RFC2217 reicht Baudrate/Parität vom NZR-Tool bis an ser2net durch. M-Bus fährt
standardmäßig 2400 8E1.

## Voraussetzung

`ser2net` muss auf dem Gateway installiert sein (die Setup-Skripte
`deploy/rpi/setup-rpi.sh` und `deploy/create-lxc.sh` erledigen das). Nachrüsten:

```bash
# Debian / Raspberry Pi
apt-get install -y ser2net
# Alpine (LXC)
apk add ser2net
```

## Bedienung

Die Endpoints liegen hinter dem Web-UI-Login (`?pw=<passwort>` bzw. Session-Cookie).

Bridge starten (Alias `usb0`, 15 Minuten, TCP-Port 3999, nur an localhost gebunden):

```bash
curl -X POST "http://<gateway>:8080/api/maintenance/serial-bridge?port=usb0&minutes=15&pw=<passwort>"
```

Status abfragen (u. a. verbleibende Sekunden):

```bash
curl "http://<gateway>:8080/api/maintenance/serial-bridge?pw=<passwort>"
```

Vorzeitig beenden:

```bash
curl -X DELETE "http://<gateway>:8080/api/maintenance/serial-bridge?pw=<passwort>"
```

Parameter:

| Param      | Default     | Bereich       | Bedeutung                                   |
|------------|-------------|---------------|---------------------------------------------|
| `port`     | erster Port | Alias         | Port-Alias aus der Config (`usb0`, `usb1`)  |
| `minutes`  | 15          | 1–60          | Auto-Ende; danach kehrt der Daemon zurück   |
| `tcp_port` | 3999        | 1024–65535    | TCP-Port, auf dem ser2net lauscht           |
| `bind`     | 127.0.0.1   | IP            | Bind-Adresse (Standard: nur localhost)      |

## PC-Seite (einmalig)

1. **SSH-Tunnel** vom PC auf das Gateway (empfohlen, da ser2net standardmäßig nur
   an `127.0.0.1` gebunden ist):

   ```bash
   ssh -L 3999:127.0.0.1:3999 <gateway>
   ```

   Alternativ die Bridge mit `bind=<vpn-ip>` starten und direkt darauf zugreifen,
   wenn das VPN als vertrauenswürdig gilt.

2. **Virtueller COM-Port** mit RFC2217-Unterstützung einrichten, Ziel
   `127.0.0.1:3999` (bzw. `<vpn-ip>:3999`):
   - **HW-group HW VSP3** (kostenlos) — Mode „RFC2217", IP/Port eintragen, oder
   - **com0com + com2tcp**.

3. Im NZR-Programm den virtuellen COM-Port wählen. Baudrate/Parität setzt das
   Programm selbst; sie werden per RFC2217 an ser2net durchgereicht.

## Ablauf

1. Bridge per API (oder Web-UI) starten → Daemon pausiert, Port frei, ser2net läuft.
2. SSH-Tunnel aufbauen, virtuellen COM-Port öffnen, Zähler parametrieren.
3. Bridge beenden (`DELETE`) **oder** Auto-Timeout abwarten → Daemon nimmt den
   Port zurück und liest im nächsten Zyklus wieder aus.

Stirbt `ser2net` unerwartet, gibt der Daemon den Port ebenfalls automatisch frei
und läuft normal weiter — der Port bleibt nie dauerhaft blockiert.
