# Fremdwärmequellen – Dokumentation

## Überblick

Mit der **Fremdwärme-Funktionalität** können Sie externe Wärmequellen (z.B. Solaranlagen, Abwärmenutzung, interne Wärmequellen) zur Simulation hinzufügen. Diese beeinflussen die Raumtemperatur **unabhängig von der hydraulischen Heizfläche**.

Die Verwaltung erfolgt über eine **dauerhafte Tabelle** in der Toolbar – direkt, ohne Modal, mit Inline-Editing.

---

## Schritt-für-Schritt Anleitung

### 1. Fremdwärmequellen definieren

1. Öffnen Sie die **Toolbar** auf der linken Seite
2. Scrollen Sie nach unten und klicken Sie auf **"⚡ Verwalten"** unter „Fremdwärmequellen"
3. Das **Modal-Fenster** öffnet sich und zeigt eine Tabelle mit bestehenden Quellen
4. **Neue Quelle hinzufügen**: Klicken Sie auf **„+ Quelle"**
5. Geben Sie einen Namen für die Quelle ein (direkt in der Tabelle anklicken und editieren)
6. **Expandieren** Sie die Quelle (Klick auf den Pfeil **▶**)
7. Klicken Sie auf **„+ Zeile"**, um einen Zeiteintrag hinzuzufügen
8. Bearbeiten Sie die Einträge direkt in der Tabelle:
   - **Von (s)**: Startzeitpunkt in Sekunden
   - **Bis (s)**: Endzeitpunkt in Sekunden
   - **Leistung (W)**: Wärmeleistung in diesem Zeitbereich
9. Klicken Sie **✕**, um Einträge oder ganze Quellen zu löschen
10. Klicken Sie **"Fertig"**, um das Modal zu schließen

### 2. Fremdwärmequellen zu Heizkörpern zuordnen

1. Wählen Sie einen **Heizkörper** im Netzwerk-Editor
2. Im **Eigenschaften-Panel** (rechts) scrollen Sie nach unten
3. Unter **„Fremdwärmequellen"** sehen Sie alle definierten Quellen
4. Aktivieren Sie die Checkboxen der Quellen, die diesen Raum beeinflussen
5. Die Zuordnung wird sofort gespeichert

### 3. Simulation ausführen

1. Klicken Sie **„Simulation starten"** (Play-Button in der Toolbar)
2. Die Simulation berücksichtigt jetzt die Fremdwärmequellen
3. Die Raumtemperatur wird mit der Formel berechnet:
   ```
   dT/dt = (Heizleistung + FremdwärmeLEISTUNG - Wärmeverlust) / Wärmekapazität
   ```

---

## Struktur einer Fremdwärmequelle

```typescript
type ExternalHeatSource = {
  id: string;                   // Eindeutige ID
  label: string;                // Name der Quelle
  entries: ExternalHeatEntry[]; // Liste von Zeiteinträgen
};

type ExternalHeatEntry = {
  startTime: number;  // Startzeit in Sekunden
  endTime: number;    // Endzeit in Sekunden (exklusiv)
  powerW: number;     // Leistung in Watt
};
```

---

## Beispiele

### Beispiel 1: Solaranlage
Solaranlage, die von 10:00–16:00 Uhr aktiv ist (9000–57600 Sekunden in einem 24h-Tagesablauf):

| Zeitbereich | Leistung |
|-------------|----------|
| 9000–14400 s | 500 W (Morgens: Aufbau) |
| 14400–50400 s | 1500 W (Mittags: Peak) |
| 50400–57600 s | 300 W (Nachmittags: Abbau) |

### Beispiel 2: Abwärmenutzung
Konstante 50 W über die gesamte Simulationsdauer:

| Zeitbereich | Leistung |
|-------------|----------|
| 0–86400 s | 50 W |

### Beispiel 3: Intermittierende Quelle
Wechselnde Betriebsmodi (z.B. Häufig geöffnete Fenster):

| Zeitbereich | Leistung |
|-------------|----------|
| 0–1800 s | 0 W (Nacht) |
| 1800–3600 s | 200 W (Lüftung) |
| 3600–5400 s | 0 W (Ruhe) |
| 5400–7200 s | 200 W (Lüftung) |

---

## Technische Hinweise

- **Implizite Nullleistung**: Zeitbereiche außerhalb der definierten Einträge haben automatisch 0 W
- **Überlappende Einträge**: Sind nicht erlaubt und sollten konsolidiert werden
- **Reihenfolge**: Einträge werden automatisch chronologisch sortiert
- **Simulation**: Die Leistung wird bei jedem Simulationsschritt ermittelt (`getExternalHeatPowerAtTime()`)

---

## Speichern und Laden

- Fremdwärmequellen werden im **Netzwerk-Export** gespeichert
- Beim Laden einer `.json`-Datei werden alle Quellen wiederhergestellt
- Siehe: `examples/external_heat.json` für ein vollständiges Beispiel
