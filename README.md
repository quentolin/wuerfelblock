# Würfelblock

Digitaler Punkteblock für das Würfelspiel mit fünf Würfeln, für Handy, Tablet und Laptop.

![Würfelblock auf Laptop und Handy](docs/screenshot.png)

## Funktionen

- 1 bis 8 Spieler, Summen und Bonus werden automatisch berechnet
- Werte antippen oder den Wurf eingeben und das passende Feld wählen
- Rückgängig, Revanche, heller und dunkler Modus, Tastaturbedienung
- Gemeinsame Bestenliste in SQLite, offline gespielte Spiele werden nachgetragen
- Als Web-App installierbar (über https) und offline nutzbar
- Keine Anfragen an fremde Server

## Installation

Voraussetzung: Webspace mit PHP 7.4 oder neuer und der Erweiterung `pdo_sqlite`.

1. Den Inhalt von `public/` auf den Webspace laden.
2. Empfohlen: `config.example.php` zu `config.php` kopieren und einen Familien-Code eintragen.
   Der Familien-Code muss beim erstmaligen Öffnen der Seite auf einem neuen Gerät einmalig gesetzt werden, um in der richtigen Bestenliste zu speichern.
   Wird kein Familien-Code gesetzt, entfällt dieser Schritt und jeder Spieler mit Zugriff auf die URL des Würfelblocks kommt auf dieselbe Bestenlsite.
4. Die Seite im Browser öffnen.

Ohne Code kann jeder, der die Adresse kennt, die Bestenliste lesen und Spiele eintragen oder entfernen.

### Datenbank prüfen

Die Datenbank wird im Ordner `data/` unter einem zufälligen Namen angelegt und per
`.htaccess` gesperrt. nginx und manche andere Server ignorieren `.htaccess`. Deshalb
nach der Einrichtung einmal die Datei direkt im Browser aufrufen: Sie darf nicht
heruntergeladen werden.

## Aufbau

Alles, was auf den Webspace gehört, liegt in `public/`.

| Datei | Inhalt |
| --- | --- |
| `index.html` | Grundgerüst der Seite |
| `style.css` | Aussehen |
| `app.js` | Spielregeln und Bedienung |
| `api.php` | Bestenliste in SQLite |
| `config.example.php` | Vorlage für den Familien-Code |
| `sw.js` | Offline-Betrieb |
| `manifest.webmanifest` | Name und Icons der installierten App |
| `fonts/` | Schriften samt Lizenztexten |

Lokal ausprobieren: `php -S localhost:8000 -t public` (ignoriert `.htaccess`, nur lokal verwenden).

## Schriften

Die Schriften Barlow Semi Condensed und Kalam stammen von Dritten und stehen unter der
SIL Open Font License 1.1, siehe [public/fonts](public/fonts).
