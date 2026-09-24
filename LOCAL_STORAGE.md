# Projekte im lokalen Speicher (mit Versionen)

## Übersicht

Neben **JSON-Export/-Import** und **Share-Link** können Projekte im
**Local Storage des Browsers** abgelegt werden. Vorteil gegenüber der Datei:
Schnelles Zwischenspeichern ohne Dateidialog - und **jedes Speichern legt eine
neue Version an**, ältere Fassungen bleiben erhalten.

Alles bleibt lokal im Browser (kein Server, keine Übertragung). Der Speicher ist
pro Browser/Profil getrennt und geht verloren, wenn die Browserdaten gelöscht
werden - für dauerhafte Ablage weiterhin den JSON-Export verwenden.

## Bedienung

| Ort | Aktion |
|---|---|
| Titelleiste **💾 Lokal** | Aktuellen Stand als **neue Version** speichern |
| Titelleiste **🗄 Projekte (n)** | Projekte und Versionen verwalten (Modal) |

Im Modal:

- **Speichern** oben: legt eine weitere Version an - das Modal kann dabei
  geöffnet bleiben.
- **Projektzeile**: Name, Anzahl Versionen und „zuletzt gespeichert“;
  das aktuell geladene Projekt ist mit **geladen** markiert. Auf-/zuklappen
  zeigt die Versionen.
- **↓ Laden** je Version: lädt diese Fassung ins Netz (wie JSON-Import).
- **🗑** je Version: löscht genau diese Fassung. Wird die **letzte** Version
  eines Projekts gelöscht, verschwindet das Projekt.
- **🗑 Projekt**: löscht das Projekt mit **allen** Versionen.

Gelöscht wird sofort (kein Papierkorb); beide Löschaktionen fragen vorher nach.

## Zuordnung: Projekt oder neue Version?

- Nach dem Laden einer **Version** aus dem lokalen Speicher ist dieses Projekt
  „geladen“ - weitere Speicherungen hängen als neue Version dort an.
- Nach **JSON-Import**, **Beispiel laden** oder **Share-Link** gibt es keine
  Projektzuordnung: Das nächste Speichern legt ein **neues Projekt** an
  (Name aus dem Projektnamen der Titelleiste).
- Beim Speichern wird der aktuelle Projektname als Projektname mitgeschrieben;
  die älteren Versionen behalten ihren damaligen Namen.

## Technik

| Datei | Inhalt |
|---|---|
| `src/utils/localStore.ts` | Lesen/Schreiben, Versionierung, Löschen - reine Funktionen mit injizierbarem Speicher |
| `src/components/StorageModal.tsx` | Verwaltungsoberfläche |
| `src/__tests__/localStore.test.ts` | Tests (Versionierung, Löschen, Quota-Fehler, verlustfreier Rundlauf) |

- Speicherschlüssel: `hydra.projects.v1`
- Aufbau: `[ { id, name, versions: [ { id, savedAt, name, data } ] } ]`
  mit `data` = vollständiges `NetworkExport` (Knoten, Kanten, globale Parameter,
  Ventileinstellungen, kVs-Snapshots).
- Speicherstände sind reine JSON-Runden - es geht keine Information verloren
  (Test „Gespeicherte Netze bleiben vollständig“ prüft zusätzlich, dass der
  hydraulische Abgleich nach dem Laden dieselben Zahlen liefert).
- Ist der Speicher voll (~5 MB pro Origin), meldet die Anwendung das und bittet,
  alte Versionen oder Projekte zu löschen; es wird nichts halb geschrieben.
