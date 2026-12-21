<?php
// Bestenliste und Mehrspieler-Räume des Würfelblocks in SQLite.
declare(strict_types=1);

define('WB_API', true);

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
    $db = new PDO("sqlite:$dir/$name", null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('PRAGMA foreign_keys = ON');
    $db->exec('CREATE TABLE IF NOT EXISTS games (id TEXT PRIMARY KEY, played_at INTEGER NOT NULL)');
    $db->exec('CREATE TABLE IF NOT EXISTS results (
        game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
        seat INTEGER NOT NULL, name TEXT NOT NULL, total INTEGER NOT NULL, kniffel INTEGER NOT NULL,
        PRIMARY KEY (game_id, seat))');
    return $db;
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
if ($code !== '' && !hash_equals($code, rawurldecode($_SERVER['HTTP_X_CODE'] ?? ''))) {
    sleep(1); // bremst Durchprobieren
    fail('Code fehlt oder ist falsch.', 401);
}

try {
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        $rows = database()->query(
            'SELECT g.id, g.played_at, r.name, r.total, r.kniffel
             FROM games g JOIN results r ON r.game_id = g.id
             ORDER BY g.played_at, g.id, r.seat'
        );
        $games = [];
        foreach ($rows as $r) {
            $games[$r['id']] ??= ['id' => $r['id'], 'date' => (int)$r['played_at'], 'players' => []];
            $games[$r['id']]['players'][] = ['name' => $r['name'], 'total' => (int)$r['total'], 'kniffel' => (int)$r['kniffel']];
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
            if (!is_array($p) || !is_string($p['name'] ?? null) || !preg_match('/^.{1,30}$/u', $p['name'])
                || !is_int($p['total'] ?? null) || $p['total'] < 0 || $p['total'] > 2000
                || !is_int($p['kniffel'] ?? null) || $p['kniffel'] < 0 || $p['kniffel'] > 20) {
                fail('Ungültiges Ergebnis.', 400);
            }
        }
        $db = database();
        $db->exec('BEGIN IMMEDIATE');
        $db->prepare('DELETE FROM games WHERE id = ?')->execute([$id]);
        $db->prepare('INSERT INTO games (id, played_at) VALUES (?, ?)')->execute([$id, (int)$game['date']]);
        $insert = $db->prepare('INSERT INTO results (game_id, seat, name, total, kniffel) VALUES (?, ?, ?, ?, ?)');
        foreach (array_values($players) as $seat => $p) {
            $insert->execute([$id, $seat, $p['name'], $p['total'], $p['kniffel']]);
        }
        $db->exec('COMMIT');
        out(['ok' => true]);
    }

    if ($action === 'delete') {
        $id = validId($body['id'] ?? null);
        database()->prepare('DELETE FROM games WHERE id = ?')->execute([$id]);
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
        require __DIR__ . '/rooms.php';
        handleRoom((string)$action, $body);
    }

    fail('Unbekannte Aktion.', 400);
} catch (PDOException $e) {
    error_log('Würfelblock: ' . $e->getMessage());
    fail('Datenbankfehler (Schreibrechte für "data" prüfen).', 500);
}
