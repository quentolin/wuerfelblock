<?php
// Mehrspieler: Räume, Spieler und Einträge, in derselben SQLite-Datei wie die Bestenliste.
// Wird von api.php geladen und ist allein aufgerufen wirkungslos.
declare(strict_types=1);

if (!defined('WB_API')) {
    http_response_code(403);
    exit;
}

const ROOM_TTL = 172800;   // Räume ohne Aktivität verfallen nach 2 Tagen
const ROOM_MAX = 300;      // so viele offene Räume gleichzeitig
const ONLINE_SECS = 8;     // so lange gilt ein Spieler nach seiner letzten Anfrage als online
const CLAIM_SECS = 20;     // danach darf jemand seinen Platz per Namen übernehmen
const MAX_SEATS = 8;
const MAX_EXTRA = 12;
const CAT_RULES = [
    'ones' => ['upper', 1], 'twos' => ['upper', 2], 'threes' => ['upper', 3],
    'fours' => ['upper', 4], 'fives' => ['upper', 5], 'sixes' => ['upper', 6],
    'kind3' => ['sum', 0], 'kind4' => ['sum', 0], 'full' => ['fixed', 25],
    'small' => ['fixed', 30], 'large' => ['fixed', 40], 'kniffel' => ['fixed', 50], 'chance' => ['sum', 0],
];

function roomDb(): PDO
{
    $db = database();
    $db->exec('CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY, status TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
        starter INTEGER NOT NULL DEFAULT 0, bonus INTEGER NOT NULL DEFAULT 0, kfull INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL DEFAULT 1, last TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)');
    $db->exec('CREATE TABLE IF NOT EXISTS room_players (
        room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
        id TEXT NOT NULL, seat INTEGER NOT NULL, name TEXT NOT NULL, token TEXT NOT NULL,
        host INTEGER NOT NULL DEFAULT 0, scores TEXT NOT NULL DEFAULT \'{}\', extra INTEGER NOT NULL DEFAULT 0,
        seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (room, id))');
    return $db;
}

function roomRow(PDO $db, $code): array
{
    $code = is_string($code) ? strtoupper(trim($code)) : '';
    if (!preg_match('/^[A-HJ-NP-Z2-9]{4}$/D', $code)) {
        fail('Ungültiger Raumcode.', 400);
    }
    $st = $db->prepare('SELECT * FROM rooms WHERE code = ?');
    $st->execute([$code]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) {
        fail('Diesen Raum gibt es nicht (mehr).', 404);
    }
    return $row;
}

function roomSeats(PDO $db, string $code): array
{
    $st = $db->prepare('SELECT * FROM room_players WHERE room = ? ORDER BY seat');
    $st->execute([$code]);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}

function authSeat(array $seats, $token): array
{
    if (is_string($token) && $token !== '') {
        foreach ($seats as $s) {
            if (hash_equals((string)$s['token'], $token)) {
                return $s;
            }
        }
    }
    fail('Du gehörst nicht (mehr) zu diesem Raum.', 403);
}

function cleanName($name): string
{
    $name = is_string($name) ? trim(preg_replace('/[\x00-\x1F\x7F]/u', '', $name) ?? '') : '';
    if (!preg_match('/^.{1,14}$/us', $name)) {
        fail('Bitte einen Namen eingeben (bis 14 Zeichen).', 400);
    }
    return $name;
}

function seatScores(array $seat): array
{
    $a = json_decode((string)$seat['scores'], true);
    return is_array($a) ? $a : [];
}

function validValue(string $cat, $v): bool
{
    if ($v === null) {
        return true; // Feld leeren
    }
    if (!is_int($v)) {
        return false;
    }
    [$type, $n] = CAT_RULES[$cat];
    if ($type === 'upper') {
        return $v >= 0 && $v <= 5 * $n && $v % $n === 0;
    }
    if ($type === 'fixed') {
        return $v === 0 || $v === $n;
    }
    return $v === 0 || ($v >= 5 && $v <= 30);
}

/** [Endsumme, Anzahl Fünferpasch] wie im Browser berechnet */
function seatTotals(array $scores, int $extra, int $bonus): array
{
    $upper = 0;
    $lower = 0;
    foreach (CAT_RULES as $id => $rule) {
        $v = (int)($scores[$id] ?? 0);
        if ($rule[0] === 'upper') {
            $upper += $v;
        } else {
            $lower += $v;
        }
    }
    $total = $upper + ($upper >= 63 ? 35 : 0) + $lower + $extra * $bonus;
    $count = (($scores['kniffel'] ?? null) === 50 ? 1 : 0) + $extra;
    return [$total, $count];
}

function allComplete(array $seats): bool
{
    foreach ($seats as $s) {
        if (count(seatScores($s)) !== count(CAT_RULES)) {
            return false;
        }
    }
    return count($seats) > 0;
}

function gameIdOf(array $room): string
{
    return 'r' . strtolower($room['code']) . $room['round'];
}

/** Ergebnis in die Bestenliste (läuft innerhalb einer Transaktion) */
function saveResults(PDO $db, array $room, array $seats): void
{
    $id = gameIdOf($room);
    $st = $db->prepare('SELECT played_at FROM games WHERE id = ?');
    $st->execute([$id]);
    $when = $st->fetchColumn();
    $db->prepare('DELETE FROM games WHERE id = ?')->execute([$id]);
    $db->prepare('INSERT INTO games (id, played_at) VALUES (?, ?)')->execute([$id, $when !== false ? (int)$when : (int)(microtime(true) * 1000)]);
    $ins = $db->prepare('INSERT INTO results (game_id, seat, name, total, kniffel) VALUES (?, ?, ?, ?, ?)');
    foreach ($seats as $i => $s) {
        [$total, $count] = seatTotals(seatScores($s), (int)$s['extra'], (int)$room['bonus']);
        $ins->execute([$id, $i, $s['name'], min(2000, $total), min(20, $count)]);
    }
}

/** Status nach einer Änderung neu bestimmen und die Bestenliste nachziehen */
function settleRoom(PDO $db, array $room, array $seats, ?string $last): void
{
    $status = $room['status'];
    $done = allComplete($seats);
    if ($done && $status === 'playing') {
        $status = 'done';
    } elseif (!$done && $status === 'done') {
        $status = 'playing';
    }
    if ($status === 'done') {
        saveResults($db, $room, $seats);
    } elseif ($room['status'] === 'done') {
        $db->prepare('DELETE FROM games WHERE id = ?')->execute([gameIdOf($room)]);
    }
    $db->prepare('UPDATE rooms SET status = ?, rev = rev + 1, updated_at = ?, last = COALESCE(?, last) WHERE code = ?')
       ->execute([$status, time(), $last, $room['code']]);
}

function roomState(PDO $db, string $code, array $me, ?int $knownRev = null): array
{
    $room = roomRow($db, $code);
    $seats = roomSeats($db, $code);
    $now = time();
    $online = [];
    foreach ($seats as $s) {
        $online[$s['id']] = $s['id'] === $me['id'] || $now - (int)$s['seen'] <= ONLINE_SECS;
    }
    if ($knownRev !== null && $knownRev === (int)$room['rev']) {
        return ['ok' => true, 'same' => true, 'online' => $online];
    }
    $players = [];
    $scores = [];
    $extra = [];
    $hostId = '';
    foreach ($seats as $s) {
        $players[] = ['id' => $s['id'], 'name' => $s['name'], 'online' => $online[$s['id']]];
        $scores[$s['id']] = (object)seatScores($s);
        $extra[$s['id']] = (int)$s['extra'];
        if ($s['host']) {
            $hostId = $s['id'];
        }
    }
    return [
        'ok' => true, 'code' => $room['code'], 'rev' => (int)$room['rev'], 'status' => $room['status'],
        'round' => (int)$room['round'], 'starter' => (int)$room['starter'],
        'settings' => ['bonusKniffel' => (int)$room['bonus'], 'kniffelFull' => (bool)$room['kfull']],
        'you' => $me['id'], 'host' => (bool)$me['host'], 'hostId' => $hostId,
        'players' => $players, 'scores' => (object)$scores, 'extra' => (object)$extra,
        'last' => $room['last'] ? json_decode((string)$room['last'], true) : null,
    ];
}

function hasEntries(array $seats): bool
{
    foreach ($seats as $s) {
        if (count(seatScores($s)) > 0) {
            return true;
        }
    }
    return false;
}

function canJoin(array $room, array $seats): bool
{
    if (count($seats) >= MAX_SEATS) {
        return false;
    }
    return $room['status'] === 'lobby' || ($room['status'] === 'playing' && !hasEntries($seats));
}

function newToken(): string
{
    return bin2hex(random_bytes(16));
}

function handleRoom(string $action, array $body): void
{
    $db = roomDb();
    $now = time();
    $code = $body['code'] ?? null;

    if ($action === 'room_create') {
        $name = cleanName($body['name'] ?? null);
        $bonus = $body['bonus'] ?? 0;
        $bonus = in_array($bonus, [0, 50, 100], true) ? $bonus : 0;
        $db->exec('BEGIN IMMEDIATE');
        $db->prepare('DELETE FROM rooms WHERE updated_at < ?')->execute([$now - ROOM_TTL]);
        if ((int)$db->query('SELECT COUNT(*) FROM rooms')->fetchColumn() >= ROOM_MAX) {
            fail('Gerade sind zu viele Räume offen. Bitte später noch einmal.', 503);
        }
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        $exists = $db->prepare('SELECT 1 FROM rooms WHERE code = ?');
        do {
            $new = '';
            for ($i = 0; $i < 4; $i++) {
                $new .= $alphabet[random_int(0, strlen($alphabet) - 1)];
            }
            $exists->execute([$new]);
        } while ($exists->fetchColumn());
        $db->prepare('INSERT INTO rooms (code, status, bonus, kfull, created_at, updated_at) VALUES (?, \'lobby\', ?, ?, ?, ?)')
           ->execute([$new, $bonus, !empty($body['kfull']) ? 1 : 0, $now, $now]);
        $token = newToken();
        $id = 'p' . bin2hex(random_bytes(3));
        $db->prepare('INSERT INTO room_players (room, id, seat, name, token, host, seen) VALUES (?, ?, 0, ?, ?, 1, ?)')
           ->execute([$new, $id, $name, $token, $now]);
        $db->exec('COMMIT');
        $me = authSeat(roomSeats($db, $new), $token);
        out(roomState($db, $new, $me) + ['token' => $token]);
    }

    if ($action === 'room_peek') {
        $room = roomRow($db, $code);
        $seats = roomSeats($db, $room['code']);
        $host = '';
        $list = [];
        foreach ($seats as $s) {
            if ($s['host']) {
                $host = $s['name'];
            }
            $list[] = ['id' => $s['id'], 'name' => $s['name'], 'online' => $now - (int)$s['seen'] <= ONLINE_SECS,
                       'claimable' => $now - (int)$s['seen'] > CLAIM_SECS];
        }
        out(['ok' => true, 'code' => $room['code'], 'host' => $host, 'status' => $room['status'],
             'canJoin' => canJoin($room, $seats), 'players' => $list]);
    }

    if ($action === 'room_join') {
        $db->exec('BEGIN IMMEDIATE');
        $room = roomRow($db, $code);
        $seats = roomSeats($db, $room['code']);
        $token = newToken();
        $claim = $body['claim'] ?? null;
        if ($claim !== null) {
            $seat = null;
            foreach ($seats as $s) {
                if ($s['id'] === $claim) {
                    $seat = $s;
                }
            }
            if (!$seat) {
                fail('Diesen Platz gibt es nicht.', 404);
            }
            if ($now - (int)$seat['seen'] <= CLAIM_SECS) {
                fail('Dieser Platz ist gerade besetzt.', 409);
            }
            $db->prepare('UPDATE room_players SET token = ?, seen = ? WHERE room = ? AND id = ?')
               ->execute([$token, $now, $room['code'], $seat['id']]);
        } else {
            $name = cleanName($body['name'] ?? null);
            if (!canJoin($room, $seats)) {
                fail(count($seats) >= MAX_SEATS ? 'Der Raum ist voll.' : 'Das Spiel läuft schon.', 409);
            }
            foreach ($seats as $s) {
                if (mb_strtolower_safe($s['name']) === mb_strtolower_safe($name)) {
                    fail('Den Namen gibt es hier schon. Nimm einen anderen.', 409);
                }
            }
            $id = 'p' . bin2hex(random_bytes(3));
            $db->prepare('INSERT INTO room_players (room, id, seat, name, token, seen) VALUES (?, ?, ?, ?, ?, ?)')
               ->execute([$room['code'], $id, count($seats), $name, $token, $now]);
            $db->prepare('UPDATE rooms SET rev = rev + 1, updated_at = ? WHERE code = ?')->execute([$now, $room['code']]);
        }
        $db->exec('COMMIT');
        $me = authSeat(roomSeats($db, $room['code']), $token);
        out(roomState($db, $room['code'], $me) + ['token' => $token]);
    }

    // ab hier ist ein Platz im Raum nötig
    $room = roomRow($db, $code);
    $seats = roomSeats($db, $room['code']);
    $me = authSeat($seats, $body['token'] ?? null);
    if ($now - (int)$me['seen'] >= 3) {
        $db->prepare('UPDATE room_players SET seen = ? WHERE room = ? AND id = ?')->execute([$now, $room['code'], $me['id']]);
    }

    if ($action === 'room_state') {
        $rev = $body['rev'] ?? null;
        out(roomState($db, $room['code'], $me, is_int($rev) && $rev > 0 ? $rev : null));
    }

    // Änderungen: Transaktion, Daten frisch lesen
    $db->exec('BEGIN IMMEDIATE');
    $room = roomRow($db, $room['code']);
    $seats = roomSeats($db, $room['code']);
    $me = authSeat($seats, $body['token'] ?? null);
    $find = function ($id) use ($seats) {
        foreach ($seats as $s) {
            if ($s['id'] === $id) {
                return $s;
            }
        }
        return null;
    };

    if ($action === 'room_start') {
        if (!$me['host']) {
            fail('Nur der Spielleiter startet das Spiel.', 403);
        }
        if ($room['status'] !== 'lobby' || count($seats) < 2) {
            fail('Zum Starten braucht es mindestens zwei Spieler.', 409);
        }
        $db->prepare('UPDATE rooms SET status = \'playing\', starter = 0, last = NULL, rev = rev + 1, updated_at = ? WHERE code = ?')
           ->execute([$now, $room['code']]);
    } elseif ($action === 'room_set') {
        $target = $find($body['player'] ?? null);
        $cat = $body['cat'] ?? null;
        if (!$target || !is_string($cat) || !isset(CAT_RULES[$cat]) || !array_key_exists('value', $body)) {
            fail('Eintrag unvollständig.', 400);
        }
        if ($room['status'] === 'lobby') {
            fail('Das Spiel hat noch nicht begonnen.', 409);
        }
        if ($target['id'] !== $me['id'] && !$me['host']) {
            fail('Du darfst nur in deiner eigenen Spalte eintragen.', 403);
        }
        if (!validValue($cat, $body['value'])) {
            fail('Dieser Wert geht in diesem Feld nicht.', 400);
        }
        $scores = seatScores($target);
        $extra = (int)$target['extra'];
        if ($body['value'] === null) {
            unset($scores[$cat]);
        } else {
            $scores[$cat] = $body['value'];
        }
        if ($cat === 'kniffel' && $body['value'] !== 50) {
            $extra = 0;
        }
        $db->prepare('UPDATE room_players SET scores = ?, extra = ? WHERE room = ? AND id = ?')
           ->execute([json_encode((object)$scores), $extra, $room['code'], $target['id']]);
        $seats = roomSeats($db, $room['code']);
        settleRoom($db, $room, $seats, json_encode(['by' => $me['id'], 'pid' => $target['id'], 'cid' => $cat,
            'value' => $body['value'], 'n' => (int)$room['rev'] + 1]));
    } elseif ($action === 'room_extra') {
        $target = $find($body['player'] ?? null);
        $n = $body['n'] ?? null;
        if (!$target || !is_int($n) || $n < 0 || $n > MAX_EXTRA) {
            fail('Ungültiger Bonus.', 400);
        }
        if ($room['status'] === 'lobby') {
            fail('Das Spiel hat noch nicht begonnen.', 409);
        }
        if ($target['id'] !== $me['id'] && !$me['host']) {
            fail('Du darfst nur in deiner eigenen Spalte eintragen.', 403);
        }
        if ($n > 0 && (seatScores($target)['kniffel'] ?? null) !== 50) {
            fail('Den Bonus gibt es erst nach 50 Punkten im Fünferpasch.', 400);
        }
        $db->prepare('UPDATE room_players SET extra = ? WHERE room = ? AND id = ?')->execute([$n, $room['code'], $target['id']]);
        settleRoom($db, $room, roomSeats($db, $room['code']), null);
    } elseif ($action === 'room_remove') {
        $target = $find($body['player'] ?? null);
        if (!$target) {
            fail('Diesen Spieler gibt es nicht.', 404);
        }
        if ($room['status'] !== 'lobby') {
            fail('Nach dem Start bleiben alle Plätze bestehen.', 409);
        }
        if ($target['id'] !== $me['id'] && !$me['host']) {
            fail('Nur der Spielleiter nimmt andere aus dem Raum.', 403);
        }
        if ($target['host']) {
            $db->prepare('DELETE FROM rooms WHERE code = ?')->execute([$room['code']]);
            $db->exec('COMMIT');
            out(['ok' => true, 'gone' => true]);
        }
        $db->prepare('DELETE FROM room_players WHERE room = ? AND id = ?')->execute([$room['code'], $target['id']]);
        $left = roomSeats($db, $room['code']);
        $fix = $db->prepare('UPDATE room_players SET seat = ? WHERE room = ? AND id = ?');
        foreach ($left as $i => $s) {
            $fix->execute([$i, $room['code'], $s['id']]);
        }
        $db->prepare('UPDATE rooms SET rev = rev + 1, updated_at = ? WHERE code = ?')->execute([$now, $room['code']]);
        if ($target['id'] === $me['id']) {
            $db->exec('COMMIT');
            out(['ok' => true, 'left' => true]);
        }
    } elseif ($action === 'room_again') {
        if (!$me['host']) {
            fail('Nur der Spielleiter startet die Revanche.', 403);
        }
        if ($room['status'] !== 'done') {
            fail('Die Runde ist noch nicht zu Ende.', 409);
        }
        $db->prepare('UPDATE room_players SET scores = \'{}\', extra = 0 WHERE room = ?')->execute([$room['code']]);
        $db->prepare('UPDATE rooms SET status = \'playing\', round = round + 1, starter = ?, last = NULL, rev = rev + 1, updated_at = ? WHERE code = ?')
           ->execute([((int)$room['starter'] + 1) % count($seats), $now, $room['code']]);
    } else {
        fail('Unbekannte Aktion.', 400);
    }

    $db->exec('COMMIT');
    out(roomState($db, $room['code'], authSeat(roomSeats($db, $room['code']), $body['token'] ?? null)));
}

function mb_strtolower_safe(string $s): string
{
    return function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
}
