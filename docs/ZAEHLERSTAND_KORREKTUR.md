# Zählerstand im M-Bus-Modul korrigieren (NZR Modularis)

Das M-Bus-Modul zählt Impulse in einem eigenen Register. Weicht es vom Rollenzählwerk ab,
wird **das Modul** auf den Stand des Zählwerks gesetzt. Das Zählwerk ist maßgeblich.
Erstmals angewendet am 08.12.2026 in M47 (Kabinen 1–3). mbus2mqtt selbst schreibt nie in Zähler.

## Voraussetzungen

- **M47-Gateway:** Raspberry Pi `192.168.109.46` (CH340-Adapter) mit `ser2net`,
  `mbus-bruecke`, `/etc/ser2net-mbus.yaml` und `mbus-adresse` (alles in `tools/zaehlerkorrektur/`).
- **PC:** NZR M-Tool und HW VSP3 Single 3.1.2 (hw-group.com, unsigniert).
- Zugriff auf die Brücke hat nur `192.168.133.121` (anderer PC: IP beim Start angeben).
- **Foto vom Zählwerk** als Nachweis und Zielwert.

## Ablauf

1. **Zielwert bestimmen.** Liegt zwischen Foto und Schreiben Verbrauch, die Differenz verwenden:
   `neu = Modulstand jetzt + (Zählwerk auf Foto − Modulstand zum Fotozeitpunkt)`.
2. **Jedem Zähler eine eigene Primäradresse geben** (auf dem Pi). Nötig, weil M-Tool nicht per
   Seriennummer auswählt und mit Adresse 254 alle Zähler gleichzeitig antworten.
   ```
   mbus-adresse lesen  20132281        # alte Adresse notieren (in M47: 0)
   mbus-adresse setzen 20132281 22     # freie Adresse 1–250
   ```
3. **Brücke starten:** `mbus-bruecke start [PC-IP] [Minuten]` (Vorgabe 60 min).
   mbus2mqtt pausiert so lange, nach Ablauf läuft alles von selbst wieder.
4. **PC:** HW-VSP3-Dienst bereitstellen (Administrator-PowerShell). M-Tool bot nur `COM7` an,
   deshalb einen dort angesteckten echten Adapter vorher abziehen.
   ```
   Set-Service HW_VSP3s_Service -StartupType Manual
   powershell -ExecutionPolicy Bypass -File C:\claude\mbus2mqtt\tools\zaehlerkorrektur\port-einrichten.ps1 -Com COM7
   ```
   Bleibt „Create COM“ in der Oberfläche grau, ist das egal: Das Skript lässt den Dienst den Port anlegen.
5. **M-Tool:** COM7, M-Bus-Adresse = die gesetzte Adresse → „Finde M-Bus Gerät…“ →
   **Seriennummer prüfen** → Feld „Zählerstand“ **in Litern** (0,783 m³ = `783`) →
   „Parametrierung schreiben!“ → erneut suchen und Wert prüfen.
   Nichts anderes ändern, nicht „Kalibrierung starten!“ oder „Schreibschutz!“.
6. **house.ai, VOR dem Beenden der Brücke:** Hat der Zähler einen Korrekturwert (`reading_offset`),
   am Zähler zurücksetzen (`POST /api/v1/meters/{id}/calibrate/reset`), sonst wird doppelt korrigiert.
   Fehlt die M-Bus-ID am Zähler, eintragen.
7. **Beenden:**
   ```
   mbus-bruecke stop
   mbus-adresse setzen 20132281 0      # zurück auf die alte Adresse
   ```
   PC: `Stop-Service HW_VSP3s_Service; Set-Service HW_VSP3s_Service -StartupType Disabled`
   (sonst belegt der virtuelle Port dauerhaft COM7).
8. **Kontrolle:** Zähler in der mbus2mqtt-Config? Lesezyklus vollständig? house.ai übernimmt den Wert?

## Hinweise

- Ein neuer Wert **unter** der letzten Ablesung in house.ai wird dort als Rückgang abgelehnt.
- Das Korrigieren behebt nicht die Ursache. Weicht ein Modul erneut ab, bei NZR reklamieren.
  Die Monatsspeicherwerte (`mbus2mqtt read <Adresse>`) zeigen, seit wann.
- Kleine Differenzen lassen sich auch ohne Schreiben in house.ai ausgleichen
  (Zähler → Zählerstand-Korrektur). Nicht beides zugleich verwenden.
