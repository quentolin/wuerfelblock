<?php
// Bestenliste und Mehrspieler-Räume des Würfelblocks in SQLite.
declare(strict_types=1);

define('WB_API', true);

const SCHEMA = 1;             // Stand der Datenbank, siehe migrate()
const LIMITS = [              // je Internetanschluss: [Anzahl, Zeitraum in Sekunden]
    'code' => [20, 600],      // falscher Familien-Code
    'room' => [30, 600],      // Raumcode, den es nicht gibt
    'create' => [30, 86400],  // neue Räume
    'write' => [120, 600],    // Spiele eintragen oder löschen
];

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
ini_set('display_errors', '0');

function out(array $data, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}
function fail(string $msg, int $status): void
{
    out(['ok' => false, 'error' => $msg], $status);
}

function database(): PDO
{
    if (!extension_loaded('pdo_sqlite')) {
        fail('Auf dem Webspace fehlt die PHP-Erweiterung pdo_sqlite.', 500);
    }
    $dir = __DIR__ . '/data';
    if (!is_dir($dir) && !@mkdir($dir, 0750) && !is_dir($dir)) {
        fail('Der Ordner "data" kann nicht angelegt werden (Schreibrechte prüfen).', 500);
    }
    if (!is_file("$dir/.htaccess")) {
        @file_put_contents("$dir/.htaccess", "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
    }
    // Zufälliger Dateiname, damit die Datenbank auch ohne .htaccess (z. B. nginx) nicht erratbar ist
    $nameFile = "$dir/dbname.php";
    if (!is_file($nameFile) && ($fh = @fopen($nameFile, 'x'))) {
        fwrite($fh, "<?php return '.htbestenliste-" . bin2hex(random_bytes(12)) . ".sqlite';\n");
        fclose($fh);
    }
    $name = is_file($nameFile) ? include $nameFile : null;
    if (!is_string($name)) {
        fail('Im Ordner "data" kann nicht geschrieben werden (Schreibrechte prüfen).', 500);
    }
    if (!defined('WB_SECRET')) {
        define('WB_SECRET', $name);   // zufällig und nur auf dem Server bekannt, siehe limitKey()
    }
    $db = new PDO("sqlite:$dir/$name", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('PRAGMA foreign_keys = ON');
    migrate($db);
    return $db;
}

/** Tabellen anlegen und Datenbanken früherer Versionen einmalig umstellen */
function migrate(PDO $db): void
{
    $version = function () use ($db): int {
        return (int)$db->query('PRAGMA user_version')->fetchColumn();
    };
    if ($version() >= SCHEMA) {
        return;
    }
    $db->exec('BEGIN IMMEDIATE');
    if ($version() >= SCHEMA) {   // eine andere Anfrage war schneller
        $db->exec('COMMIT');
        return;
    }
    $columns = function (string $table) use ($db): array {
        return array_column($db->query("PRAGMA table_info($table)")->fetchAll(PDO::FETCH_ASSOC), 'name');
    };
    $old = 'kniffel';   // so hieß das Feld "kind5" bis Dezember 2026, nur noch für diese Umstellung nötig

    $db->exec('CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, played_at INTEGER NOT NULL)');
    $hadOld = in_array($old, $columns('results'), true);
    if ($hadOld) {
        $db->exec('ALTER TABLE results RENAME TO results_old');
    }
    $db->exec('CREATE TABLE IF NOT EXISTS results (
        game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        seat INTEGER NOT NULL, name TEXT NOT NULL, total INTEGER NOT NULL, kind5 INTEGER NOT NULL,
        PRIMARY KEY (game_id, seat))');
    if ($hadOld) {
        $db->exec("INSERT INTO results (game_id, seat, name, total, kind5) SELECT game_id, seat, name, total, $old FROM results_old");
        $db->exec('DROP TABLE results_old');
    }

    // kfull: Fünferpasch zählt als Full House. uid: unverwechselbarer Teil der Spiel-ID, Raumcodes werden wiederverwendet
    $db->exec('CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY, status TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
        starter INTEGER NOT NULL DEFAULT 0, bonus INTEGER NOT NULL DEFAULT 0, kfull INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL DEFAULT 1, last TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        uid TEXT NOT NULL DEFAULT \'\')');
    if (!in_array('uid', $columns('rooms'), true)) {
        $db->exec('ALTER TABLE rooms ADD COLUMN uid TEXT NOT NULL DEFAULT \'\'');
    }
    $db->exec('CREATE TABLE IF NOT EXISTS room_players (
        room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
        id TEXT NOT NULL, seat INTEGER NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL,
        host INTEGER NOT NULL DEFAULT 0, scores TEXT NOT NULL DEFAULT \'{}\', extra INTEGER NOT NULL DEFAULT 0,
        seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (room, id))');
    $db->prepare('UPDATE room_players SET scores = REPLACE(scores, ?, ?)')->execute(["\"$old\":", '"kind5":']);
    $db->prepare('UPDATE rooms SET last = REPLACE(last, ?, ?)')->execute(["\"cid\":\"$old\"", '"cid":"kind5"']);

    $db->exec('CREATE TABLE IF NOT EXISTS limits (id TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)');
    $db->exec('PRAGMA user_version = ' . SCHEMA);
    $db->exec('COMMIT');
}

/* ---------- Bremse gegen Durchprobieren und Überfluten ---------- */

/** Kennung des Anfragenden: ein Hash, die IP-Adresse selbst wird nicht gespeichert */
function limitKey(string $what): string
{
    global $config;
    $ip = $_SERVER['REMOTE_ADDR'] ?? '';
    if (!empty($config['proxy']) && !empty($_SERVER['HTTP_X_FORWARDED_FOR'])) {
        $list = explode(',', $_SERVER['HTTP_X_FORWARDED_FOR']);
        $ip = trim(end($list));   // den letzten Eintrag hat der eigene Proxy angehängt
    }
    $bin = @inet_pton($ip);
    if ($bin !== false && strlen($bin) === 16) {
        // IPv6: ein Anschluss hat ein ganzes /64-Netz. ::ffff:1.2.3.4 ist dagegen eine IPv4-Adresse.
        $mapped = substr($bin, 0, 12) === str_repeat("\0", 10) . "\xff\xff";
        $ip = bin2hex($mapped ? $bin : substr($bin, 0, 8));
    }
    return $what . ':' . hash_hmac('sha256', $ip, WB_SECRET);
}

/** Bricht mit 429 ab, wenn das Kontingent aus LIMITS verbraucht ist */
function checkLimit(PDO $db, string $what): void
{
    $st = $db->prepare('SELECT until FROM limits WHERE id = ? AND n >= ? AND until > ?');
    $st->execute([limitKey($what), LIMITS[$what][0], time()]);
    $until = $st->fetchColumn();
    if ($until !== false) {
        $wait = max(1, (int)$until - time());
        header('Retry-After: ' . $wait);
        $text = $wait > 5400 ? round($wait / 3600) . ' Stunden' : ($wait > 90 ? ceil($wait / 60) . ' Minuten' : 'einer Minute');
        fail('Zu viele Versuche. Bitte in ' . $text . ' noch einmal.', 429);
    }
}

function countLimit(PDO $db, string $what): void
{
    $key = limitKey($what);
    $db->prepare('DELETE FROM limits WHERE until <= ?')->execute([time()]);
    $db->prepare('INSERT OR IGNORE INTO limits (id, n, until) VALUES (?, 0, ?)')->execute([$key, time() + LIMITS[$what][1]]);
    $db->prepare('UPDATE limits SET n = n + 1 WHERE id = ?')->execute([$key]);
}

/** Inhalt von impressum.txt oder datenschutz.txt, leer solange die Datei fehlt oder noch [[Platzhalter]] enthält */
function legalText(string $name): string
{
    $file = __DIR__ . "/$name.txt";
    $text = is_file($file) ? (string)@file_get_contents($file, false, null, 0, 60000) : '';
    if (!preg_match('//u', $text) && function_exists('iconv')) {
        $text = (string)@iconv('Windows-1252', 'UTF-8//IGNORE', $text);   // mit altem Editor gespeichert
    }
    $text = trim(preg_replace('/^\xEF\xBB\xBF/', '', $text));
    return strpos($text, '[[') === false ? $text : '';
}

function validId($id): string
{
    if (!is_string($id) || !preg_match('/^[a-z0-9]{6,40}$/D', $id)) {
        fail('Ungültige Spiel-ID.', 400);
    }
    return $id;
}

$config = is_file(__DIR__ . '/config.php') ? include __DIR__ . '/config.php' : [];
$code = (string)($config['code'] ?? '');

// Impressum und Datenschutz müssen auch ohne Familien-Code lesbar sein
if ($_SERVER['REQUEST_METHOD'] === 'GET' && isset($_GET['info'])) {
    out(['ok' => true, 'legal' => ['impressum' => legalText('impressum'), 'datenschutz' => legalText('datenschutz')]]);
}

try {
    if ($code !== '') {
        $given = rawurldecode($_SERVER['HTTP_X_CODE'] ?? '');
        if ($given === '') {
            fail('Bitte den Familien-Code eingeben.', 401);
        }
        $db = database();
        checkLimit($db, 'code');
        if (!hash_equals($code, $given)) {
            countLimit($db, 'code');
            fail('Der Familien-Code ist falsch.', 401);
        }
    }

    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        $db = database();
        require_once __DIR__ . '/rooms.php';
        purgeRooms($db, time());
        $rows = $db->query(
            'SELECT g.id, g.played_at, r.name, r.total, r.kind5
             FROM games g JOIN results r ON r.game_id = g.id
             ORDER BY g.played_at, g.id, r.seat'
        );
        $games = [];
        foreach ($rows as $r) {
            $games[$r['id']] ??= ['id' => $r['id'], 'date' => (int)$r['played_at'], 'players' => []];
            $games[$r['id']]['players'][] = ['name' => $r['name'], 'total' => (int)$r['total'], 'kind5' => (int)$r['kind5']];
        }
        out(['ok' => true, 'canWipe' => $code !== '', 'games' => array_values($games)]);
    }

    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        fail('Methode nicht erlaubt.', 405);
    }
    // Nur JSON: verhindert, dass fremde Seiten per Formular schreiben
    if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) {
        fail('JSON erwartet.', 415);
    }
    $raw = (string)file_get_contents('php://input', false, null, 0, 20000);
    $body = json_decode($raw, true);
    $action = is_array($body) ? ($body['action'] ?? '') : '';

    if ($action === 'save') {
        $game = $body['game'] ?? null;
        if (!is_array($game) || !is_numeric($game['date'] ?? null)) {
            fail('Spiel unvollständig.', 400);
        }
        $id = validId($game['id'] ?? null);
        $players = $game['players'] ?? null;
        if (!is_array($players) || count($players) < 1 || count($players) > 8) {
            fail('1 bis 8 Spieler erwartet.', 400);
        }
        foreach ($players as $p) {
            if (is_array($p) && !array_key_exists('kind5', $p)) {
                // kein 400: sonst würde eine noch offene alte Version der App das Spiel verwerfen
                fail('Die App ist veraltet. Bitte die Seite neu laden.', 409);
            }
            if (!is_array($p) || !is_string($p['name'] ?? null) || !preg_match('/^.{1,30}$/u', $p['name'])
                || !is_int($p['total'] ?? null) || $p['total'] < 0 || $p['total'] > 2000
                || !is_int($p['kind5'] ?? null) || $p['kind5'] < 0 || $p['kind5'] > 20) {
                fail('Ungültiges Ergebnis.', 400);
            }
        }
        $db = database();
        checkLimit($db, 'write');
        countLimit($db, 'write');
        $db->exec('BEGIN IMMEDIATE');
        $db->prepare('DELETE FROM games WHERE id = ?')->execute([$id]);
        $db->prepare('INSERT INTO games (id, played_at) VALUES (?, ?)')->execute([$id, (int)$game['date']]);
        $insert = $db->prepare('INSERT INTO results (game_id, seat, name, total, kind5) VALUES (?, ?, ?, ?, ?)');
        foreach (array_values($players) as $seat => $p) {
            $insert->execute([$id, $seat, $p['name'], $p['total'], $p['kind5']]);
        }
        $db->exec('COMMIT');
        out(['ok' => true]);
    }

    if ($action === 'delete') {
        $id = validId($body['id'] ?? null);
        $db = database();
        checkLimit($db, 'write');
        countLimit($db, 'write');
        $db->prepare('DELETE FROM games WHERE id = ?')->execute([$id]);
        out(['ok' => true]);
    }

    if ($action === 'wipe') {
        if ($code === '') {
            fail('Löschen geht nur mit gesetztem Code in config.php.', 403);
        }
        database()->exec('DELETE FROM games');
        out(['ok' => true]);
    }

    if (strpos((string)$action, 'room_') === 0) {
        require_once __DIR__ . '/rooms.php';
        handleRoom((string)$action, $body);
    }

    fail('Unbekannte Aktion.', 400);
} catch (PDOException $e) {
    error_log('Würfelblock: ' . $e->getMessage());
    fail('Datenbankfehler (Schreibrechte für "data" prüfen).', 500);
}
