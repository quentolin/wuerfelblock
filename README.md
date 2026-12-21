# Würfelblock

Digitaler Punkteblock für das Würfelspiel mit fünf Würfeln, für Handy, Tablet und Laptop.

![Würfelblock auf Laptop und Handy](docs/screenshot.png)

## Funktionen

- 1 bis 8 Spieler, Summen und Bonus werden automatisch berechnet
- Werte antippen oder den Wurf eingeben und das passende Feld wählen
- Rückgängig, Revanche, heller und dunkler Modus, Tastaturbedienung
- Gemeinsame Bestenliste in SQLite, offline gespielte Spiele werden nachgetragen
- Optional: Mehrspieler, bei dem jeder am eigenen Handy seine Spalte ausfüllt (siehe unten)
- Als Web-App installierbar (über https) und offline nutzbar
- Keine Anfragen an fremde Server

## Weitere Fünferpasche

Wer schon 50 Punkte im Feld Fünferpasch hat und noch einen Fünferpasch würfelt, macht zwei Dinge
(Meisterschaftsregel der aktuellen Schmidt-Anleitung):

1. Den Bonus gutschreiben, in der Zeile "Weitere Fünferpasche" (im Menü einstellbar: aus, 50 oder 100).
2. Den Wurf zusätzlich in ein passendes freies Feld eintragen: oben bei der Augenzahl, sonst unten bei
   Dreierpasch, Viererpasch oder Chance. Full House und Straßen zählen dafür nicht, außer die Option
   "Fünferpasch zählt als Full House" ist an. Ist nichts davon frei, streicht man ein Feld nach Wahl.

Im Würfel-Dialog führt die App durch beide Schritte. Die Reihenfolge "oben zuerst" ist eine Empfehlung der App,
die Anleitung schreibt sie nicht vor. Die Option "100" entspricht älteren Regelfassungen und dem amerikanischen Original.

## Installation

Voraussetzung: Webspace mit PHP 7.4 oder neuer und der Erweiterung `pdo_sqlite`.

1. Den Inhalt von `public/` auf den Webspace laden.
2. Empfohlen: `config.example.php` zu `config.php` kopieren und einen Familien-Code eintragen.
   Der Familien-Code muss beim erstmaligen Öffnen der Seite auf einem neuen Gerät einmalig gesetzt werden, um in der richtigen Bestenliste zu speichern.
   Ohne Familien-Code kann jeder, der die Adresse kennt, die Bestenliste lesen und Spiele eintragen oder entfernen.
4. Die Seite im Browser öffnen.


### Datenbank prüfen

Die Datenbank wird im Ordner `data/` unter einem zufälligen Namen angelegt und per
`.htaccess` gesperrt. nginx und manche andere Server ignorieren `.htaccess`. Deshalb
nach der Einrichtung einmal die Datei direkt im Browser aufrufen: Sie darf nicht
heruntergeladen werden.

## Mehrspieler (optional)

Unter "Neues Spiel" gibt es zwei Möglichkeiten. "Ein Gerät für alle" ist der Block wie bisher, auch
ohne Netz. "Jeder am eigenen Handy" legt einen Raum auf dem Server an:

- Der Spielleiter bekommt einen vierstelligen Raumcode, einen Link und einen QR-Code.
  Die anderen öffnen den Link (oder tippen den Code unter "Ich habe einen Raumcode") und tragen ihren Namen ein.
- Jeder trägt nur in seiner eigenen Spalte ein. Der Spielleiter darf auch fremde Felder korrigieren.
- Die Geräte fragen alle zwei Sekunden den Server, es sind keine WebSockets nötig.
  Die Regeln (Bonus für weitere Fünferpasche, Fünferpasch als Full House) legt der Spielleiter beim Anlegen fest.
- Wer später kommt, kann bis zum ersten Eintrag noch einsteigen. Wer die Seite neu lädt, bleibt im Raum.
  Hat jemand sein Gerät gewechselt, tippt er im Beitrittsdialog auf seinen Namen (möglich, wenn der Platz seit 20 Sekunden still ist).
- Sind alle Felder voll, trägt der Server das Ergebnis selbst in die Bestenliste ein. Der Spielleiter startet die Revanche.
- Der Modus braucht Netz. Ein Eintrag ohne Verbindung wird nicht gespeichert, die App meldet das.
- Räume ohne Aktivität werden nach zwei Tagen gelöscht, es gibt höchstens 300 gleichzeitig.

Der Raumcode ist das einzige Geheimnis eines Raums. Wer öffentlich hostet, sollte deshalb einen Familien-Code
in `config.php` setzen, sonst kann jeder, der die Adresse kennt, Räume anlegen.

## Aufbau

Alles, was auf den Webspace gehört, liegt in `public/`.

| Datei | Inhalt |
| --- | --- |
| `index.html` | Grundgerüst der Seite |
| `style.css` | Aussehen |
| `app.js` | Spielregeln und Bedienung |
| `api.php` | Bestenliste in SQLite |
| `rooms.php` | Mehrspieler-Räume, wird von `api.php` geladen |
| `qr.js` | QR-Code für den Einladungslink, ohne Fremdbibliothek |
| `config.example.php` | Vorlage für den Familien-Code |
| `sw.js` | Offline-Betrieb |
| `manifest.webmanifest` | Name und Icons der installierten App |
| `fonts/` | Schriften samt Lizenztexten |

Lokal ausprobieren: `php -S localhost:8000 -t public` (ignoriert `.htaccess`, nur lokal verwenden).

## Schriften

Die Schriften Barlow Semi Condensed und Kalam stammen von Dritten und stehen unter der
SIL Open Font License 1.1, siehe [public/fonts](public/fonts).
