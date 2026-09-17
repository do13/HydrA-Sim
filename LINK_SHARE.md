# Link-Share Funktion

Die **Link-Share-Funktion** ermöglicht es, den kompletten Anwendungszustand (Netzwerk, Parameter, Einstellungen) über einen URL-Link zu teilen.

## Funktionalität

### Link generieren und teilen

1. Konfigurieren Sie Ihr Netzwerk und die Parameter wie gewünscht
2. Klicken Sie auf den **"🔗 Link-Share"** Button in der Toolbar (Sektion "Teilen")
3. Der Link wird automatisch in Ihre Zwischenablage kopiert
4. Teilen Sie den Link mit anderen Benutzern

### Link laden

Wenn Sie einen Link erhalten:
1. Öffnen Sie die URL in einem Browser
2. Der Zustand wird **automatisch geladen** und das Netzwerk erscheint sofort

## Technische Details

### URL-Format

Der Share-Link hat das folgende Format:
```
https://hydra-sim.example.com/#state=z%3AH4sICHfAA2YCAAAA...
```

- **Hash-basiert**: Der Zustand wird im URL-Fragment (`#state=...`) gespeichert
- **Komprimiert**: Verwendet gzip-Kompression (Prefix `z:`) für kleinere URLs
- **Fallback**: Falls Kompression nicht verfügbar, wird unkomprimierte Base64 verwendet (Prefix `b:`)

### Inhalt des Zustands

Der Link speichert:
- **Knoten** (Nodes): Alle Komponenten (Quellen, Pumpen, Heizkörper, T-Stücke, Pufferspeicher)
- **Rohre** (Edges): Alle Rohre mit Durchmesser, Länge, etc.
- **Globale Parameter**: Außentemperatur, Simulationsdauer, kVs-Berechnung, Fremdwärmequellen

### Browser-Kompatibilität

- ✅ Modern Browsers (Chrome, Firefox, Safari, Edge)
- ✅ Compression API nicht erforderlich (Fallback vorhanden)
- ✅ Keine Server-Abhängigkeit (alles im Browser)

## Sicherheit

- ⚠️ **Keine Verschlüsselung**: Der Zustand ist Base64-kodiert, nicht verschlüsselt
- ⚠️ **Länge**: Bei komplexen Netzwerken können URLs sehr lang werden (Browser-Limit beachten)
- ✅ **Lokal**: Der Zustand wird nicht auf Servern gespeichert

## Beispiele

### Kleine Konfig laden
```
https://hydra-sim.local/#state=z%3AH4sIAPEAAA2BAOx9BQAAAAUAAAADAAAAByQkQEAw...
```

### Mit anderen teilen
1. Setup erstellen
2. Link kopieren
3. Per Mail/Slack/Chat versenden
4. Empfänger öffnet Link → alles wird geladen

## Zusammenhang mit JSON-Export

| Funktion | Ziel | Format | Speicherort |
|----------|------|--------|-------------|
| **JSON Export** | Archivierung, Dateiensicherung | JSON-Datei | Lokales Dateisystem |
| **JSON Import** | Gespeicherte Dateien laden | JSON-Datei | Datei-Dialog |
| **Link-Share** | Kollaboration, schnelles Teilen | URL | Browser-Hash |

Alle drei Methoden können kombiniert werden!
