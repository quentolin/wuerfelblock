(() => {
'use strict';

/* ---------- Regeln ---------- */
const UPPER = [['ones','Einser',1],['twos','Zweier',2],['threes','Dreier',3],['fours','Vierer',4],['fives','Fünfer',5],['sixes','Sechser',6]]
  .map(([id,name,face]) => ({id,name,face,type:'upper',hint:'nur ' + face + 'er'}));
const LOWER = [
  {id:'kind3', name:'Dreierpasch',   ico:'3×', type:'sum',   hint:'alle Augen'},
  {id:'kind4', name:'Viererpasch',   ico:'4×', type:'sum',   hint:'alle Augen'},
  {id:'full',  name:'Full House',    ico:'25', type:'fixed', pts:25, hint:'25'},
  {id:'small', name:'Kleine Straße', ico:'30', type:'fixed', pts:30, hint:'30'},
  {id:'large', name:'Große Straße',  ico:'40', type:'fixed', pts:40, hint:'40'},
  {id:'kind5',name:'Fünferpasch',  ico:'50', type:'fixed', pts:50, hint:'50'},
  {id:'chance',name:'Chance',        ico:'Σ',  type:'sum',   hint:'alle Augen'},
];
const CATS = [...UPPER, ...LOWER];
const CAT = Object.fromEntries(CATS.map(c => [c.id, c]));
const BONUS_AT = 63, BONUS = 35, MAX_PLAYERS = 8;

function totals(g, pid, kind5Bonus) {
  const s = g.scores[pid] || {};
  const add = list => list.reduce((a, c) => a + (s[c.id] || 0), 0);
  const upper = add(UPPER), lower = add(LOWER);
  const bonus = upper >= BONUS_AT ? BONUS : 0;
  const extra = (g.extra[pid] || 0) * kind5Bonus;
  const upperDone = UPPER.every(c => s[c.id] !== undefined);
  const par = UPPER.reduce((a, c) => a + (s[c.id] === undefined ? 0 : s[c.id] - 3 * c.face), 0);
  const reachable = upper + UPPER.reduce((a, c) => a + (s[c.id] === undefined ? 5 * c.face : 0), 0) >= BONUS_AT;
  return {upper, bonus, lower, extra, upperDone, par, reachable, total: upper + bonus + lower + extra};
}

/* Punkte, die ein Wurf in einem Feld bringt */
function scoreRoll(dice, cat, kind5AsFull) {
  const count = [0,0,0,0,0,0,0];
  dice.forEach(d => count[d]++);
  const sum = dice.reduce((a, b) => a + b, 0);
  const most = Math.max(...count);
  const run = n => { let r = 0; for (let f = 1; f <= 6; f++) { r = count[f] ? r + 1 : 0; if (r >= n) return true; } return false; };
  switch (cat.id) {
    case 'kind3': return most >= 3 ? sum : 0;
    case 'kind4': return most >= 4 ? sum : 0;
    case 'full': return (count.includes(3) && count.includes(2)) || (kind5AsFull && most === 5) ? 25 : 0;
    case 'small': return run(4) ? 30 : 0;
    case 'large': return run(5) ? 40 : 0;
    case 'kind5': return most === 5 ? 50 : 0;
    case 'chance': return sum;
    default: return count[cat.face] * cat.face;
  }
}

/* ---------- Speicher ---------- */
const KEY = 'wuerfelblock.v2';
// history ist der lokale Zwischenstand der Server-Bestenliste, queue wartet noch auf die Übertragung
const defaults = () => ({game:null, settings:{theme:'auto', kind5Bonus:0, kind5Full:false, wake:true}, history:[], names:[], queue:null, sent:null, code:'', room:null, legal:{}});
const RULES = ['kind5Bonus', 'kind5Full'];
const pickRules = from => Object.fromEntries(RULES.map(k => [k, from[k]]));
function parseDb(json) {
  const base = defaults(), saved = JSON.parse(json);
  if (!saved || typeof saved !== 'object') return base;
  const d = {...base, ...saved, settings:{...base.settings, ...saved.settings}};
  if (d.game && !d.game.rules) d.game.rules = pickRules(d.settings);   // Spiele von vor Dezember 2026
  return d;
}
/* Bis Dezember 2026 hießen Speicherplatz und Fünferpasch-Felder anders: einmalig übernehmen.
   Kann weg, sobald alle Geräte die App einmal neu geöffnet haben. */
function readOld() {
  const old = localStorage.getItem('kniffelblock.v1');
  return old && old.replace(/(\\?")kniffel(\\?":)/g, '$1kind5$2').replace(/"bonusKniffel":/g, '"kind5Bonus":').replace(/"kniffelFull":/g, '"kind5Full":');
}
let db = defaults();
try {
  const json = localStorage.getItem(KEY), old = json ? null : readOld();
  db = parseDb(json || old);
  if (old) { localStorage.setItem(KEY, JSON.stringify(db)); localStorage.removeItem('kniffelblock.v1'); }
} catch (e) { /* privater Modus: läuft ohne Speichern weiter */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) {} };

// Ergebnisse, die vor der Server-Bestenliste entstanden sind, einmalig mit übertragen
if (!db.queue) {
  db.queue = Object.fromEntries(db.history.map(h => [h.id, {action:'save', game:h}]));
  save();
}

/* ---------- Bestenliste auf dem Server (SQLite hinter api.php) ---------- */
let server = {state:'unknown', error:'', canWipe:false};
let syncing = null, syncAgain = false;

async function api(body) {
  const code = db.code, headers = code ? {'X-Code': encodeURIComponent(code)} : {};
  if (body) headers['Content-Type'] = 'application/json';
  let res, data;
  try {
    res = await fetch('api.php', {method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      cache:'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined});
  } catch (e) { throw {state:'offline'}; }
  try { data = await res.json(); } catch (e) { throw {state:'nophp'}; }
  if (res.ok && data.ok) return data;
  // Falschen Code vergessen, sonst zählt jede weitere Anfrage auf dem Server als Fehlversuch
  if (res.status === 401 && code && db.code === code) { db.code = ''; save(); }
  throw {state: res.status === 401 ? 'code' : 'error', status: res.status, error: data.error || 'Fehler ' + res.status};
}

function applyOp(list, op) {
  const id = op.game ? op.game.id : op.id;
  const rest = list.filter(h => h.id !== id);
  return op.game ? [...rest, op.game] : rest;
}

function sync() {
  if (!/^https?:$/.test(location.protocol)) { server = {state:'file'}; return Promise.resolve(); }
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    try {
      for (const [id, op] of Object.entries(db.queue)) {
        const sent = JSON.stringify(op);
        try { await api(op); }
        catch (e) {
          if (e.status !== 400) throw e;
          // Abgelehnt: erst nach mehreren Versuchen verwerfen, denn kurz nach einem Update kann noch die alte api.php antworten.
          // Bis dahin überspringen, damit der Eintrag die anderen nicht blockiert.
          op.tries = (op.tries || 0) + 1;
          if (op.tries < 5) { save(); continue; }
        }
        if (db.queue[id] === op || JSON.stringify(db.queue[id]) === sent) delete db.queue[id];
        save();
      }
      const data = await api();
      db.history = Object.values(db.queue).reduce(applyOp, data.games);
      server = {state:'ok', canWipe: data.canWipe};
      save();
    } catch (e) {
      server = {state: e.state || 'error', error: e.error || ''};
    }
  })().finally(() => {
    syncing = null;
    if (dlg.open && dlg.querySelector('.dlg.stats')) statsDialog(true);
    if (syncAgain) { syncAgain = false; sync(); }
  });
  return syncing;
}
window.addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });

/* ---------- Helfer ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const PIPS = {1:[[12,12]],2:[[7,7],[17,17]],3:[[7,7],[12,12],[17,17]],4:[[7,7],[17,7],[7,17],[17,17]],
  5:[[7,7],[17,7],[12,12],[7,17],[17,17]],6:[[7,6.5],[17,6.5],[7,12],[17,12],[7,17.5],[17,17.5]]};
const die = n => `<svg viewBox="0 0 24 24" aria-hidden="true"><rect class="die-body" x="1" y="1" width="22" height="22" rx="5"/>${PIPS[n].map(p => `<circle class="pip" cx="${p[0]}" cy="${p[1]}" r="2.2"/>`).join('')}</svg>`;
const miniDie = n => `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="21" rx="5" fill="none" stroke="currentColor" stroke-width="1.8"/>${PIPS[n].map(p => `<circle fill="currentColor" cx="${p[0]}" cy="${p[1]}" r="2.3"/>`).join('')}</svg>`;
const ICON = {
  menu:'<path d="M4 7h16M4 12h16M4 17h16"/>',
  close:'<path d="M6 6l12 12M18 6L6 18"/>',
  undo:'<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 016 6"/>',
  dice:'<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8.5 8.5h.01M15.5 8.5h.01M12 12h.01M8.5 15.5h.01M15.5 15.5h.01" stroke-width="2.8"/>',
  rank:'<path d="M5 20v-7M12 20V4M19 20v-11" stroke-width="3"/>',
  up:'<path d="M6 14l6-6 6 6"/>',
  phone:'<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>',
  phones:'<rect x="2.5" y="7" width="9" height="14" rx="2"/><rect x="12.5" y="3" width="9" height="14" rx="2"/>',
};
const icon = n => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;

/* ---------- Spielzustand ---------- */
let undoStack = [];
let fresh = null;              // zuletzt geschriebenes Feld (für die Schreib-Animation)
let announcedEnd = null;
let R = null;                  // Raum, in dem dieses Gerät gerade spielt (siehe Mehrspieler)
// Regeln: im Raum vom Spielleiter, sonst die des laufenden Spiels. db.settings gilt für das nächste neue Spiel.
const cfg = () => R ? R.settings : db.game ? db.game.rules : db.settings;
const G = () => R ? R.game : db.game;
const T = pid => totals(G(), pid, cfg().kind5Bonus);
const filled = pid => Object.keys(G().scores[pid] || {}).length;
const isOver = () => !!G() && G().players.every(p => filled(p.id) === CATS.length);
const playerName = pid => G().players.find(p => p.id === pid).name;

function currentPlayer() {
  const ps = G().players, n = ps.length;
  let best = null;
  for (let i = 0; i < n; i++) {
    const p = ps[(G().starter + i) % n];
    if (filled(p.id) < CATS.length && (!best || filled(p.id) < filled(best.id))) best = p;
  }
  return best;
}
function ranking() {
  const list = G().players.map(p => ({...p, ...T(p.id), open: CATS.length - filled(p.id)}))
    .sort((a, b) => b.total - a.total);
  list.forEach((p, i) => p.pos = i && p.total === list[i-1].total ? list[i-1].pos : i + 1);
  return list;
}

function mutate(fn) {
  undoStack.push(JSON.stringify(G()));
  if (undoStack.length > 150) undoStack.shift();
  fn(G());
  syncHistory();
  save();
  render();
  checkEnd();
}
function undo() {
  if (R) return roomUndo();
  if (!undoStack.length) return;
  const rules = db.game.rules;      // Regeländerungen aus dem Menü nimmt "Zurück" nicht mit zurück
  db.game = {...JSON.parse(undoStack.pop()), rules};
  fresh = null;
  if (!isOver()) announcedEnd = null;
  syncHistory(); save(); render(); toast('Zurückgenommen');
}
function setScore(pid, cid, value) {
  if (R) return roomSet(pid, cid, value);
  fresh = value === null ? null : pid + ':' + cid;
  mutate(g => {
    if (value === null) delete g.scores[pid][cid];
    else g.scores[pid][cid] = value;
    if (cid === 'kind5' && value !== 50) g.extra[pid] = 0;
  });
  if (navigator.vibrate) navigator.vibrate(12);
}
function syncHistory() {
  if (!G() || R) return;   // Raum-Spiele trägt der Server selbst in die Bestenliste ein
  const id = G().id;
  const known = db.history.find(h => h.id === id);
  const sent = db.sent && db.sent.id === id ? db.sent : null;
  if (!isOver()) {
    if (!known && !sent) return;
    db.sent = null;
    queue({action:'delete', id});
    return;
  }
  const entry = {id, date: sent ? sent.date : known ? known.date : Date.now(),
    players: G().players.map(p => ({name: p.name, total: T(p.id).total,
      kind5: (G().scores[p.id].kind5 === 50 ? 1 : 0) + (G().extra[p.id] || 0)}))};
  const json = JSON.stringify(entry);
  if (sent && sent.json === json) return;   // unverändert: nicht erneut schicken
  db.sent = {id, date: entry.date, json};
  queue({action:'save', game: entry});
}
function queue(op) {
  db.history = applyOp(db.history, op);
  db.queue[op.game ? op.game.id : op.id] = op;
  save();
  sync().then(() => {
    if (server.state === 'code') toast('Für die Bestenliste den Code eingeben: Menü, Bestenliste');
  });
}
function setExtra(pid, n) {
  if (R) return roomExtra(pid, n);
  mutate(g => g.extra[pid] = Math.max(0, n));
}
function newGame(players, starter) {
  db.game = {id: uid(), starter, players, rules: pickRules(db.settings), extra:{}, scores: Object.fromEntries(players.map(p => [p.id, {}]))};
  undoStack = []; fresh = null; announcedEnd = null;
  db.names = [...new Set([...players.map(p => p.name), ...db.names])].slice(0, 16);
  save(); render();
}

/* ---------- Block zeichnen ---------- */
const compact = matchMedia('(orientation: landscape) and (max-height: 520px)');
const STRIKE = '<path d="M4 27 C 18 24, 34 16, 56 5"/>';
function cellHTML(p, c, cls) {
  const v = G().scores[p.id][c.id];
  const isFresh = fresh === p.id + ':' + c.id;
  let inner = '', say = 'leer';
  if (v === 0) { inner = `<svg class="strike${isFresh ? ' fresh' : ''}" viewBox="0 0 60 32" aria-hidden="true">${STRIKE}</svg>`; say = 'gestrichen'; }
  else if (v !== undefined) { inner = `<span class="v${isFresh ? ' fresh' : ''}">${v}</span>`; say = v + ' Punkte'; }
  return `<td class="${cls}"><button class="cell" data-act="cell" data-p="${p.id}" data-c="${c.id}" aria-label="${esc(p.name)}, ${c.name}: ${say}">${inner}</button></td>`;
}

function render() {
  const g = G();
  document.body.classList.toggle('empty', !g);
  $('#undo').disabled = $('#undo2').disabled = !undoStack.length;
  if (!g) { $('#block').innerHTML = $('#block2').innerHTML = ''; $('#turn').textContent = ''; liveStrip(); return; }
  liveStrip();

  const over = isOver(), cur = over ? null : currentPlayer();
  const now = p => !!cur && p.id === cur.id && g.players.length > 1;
  const seat = p => R ? R.players.find(q => q.id === p.id) : null;
  const cls = p => [now(p) ? 'now' : '', R && p.id === R.me ? 'me' : '', R && seat(p) && !seat(p).online ? 'off' : ''].join(' ').trim();
  const tot = Object.fromEntries(g.players.map(p => [p.id, T(p.id)]));
  const best = Math.max(...g.players.map(p => tot[p.id].total));
  const sheet = $('.sheet'), scroll = [sheet.scrollLeft, sheet.scrollTop];
  const focused = document.activeElement && document.activeElement.dataset.act === 'cell'
    ? `[data-p="${document.activeElement.dataset.p}"][data-c="${document.activeElement.dataset.c}"]` : null;
  const split = compact.matches && g.players.length <= 4;
  sheet.classList.toggle('split', split);

  const row = (label, cells, cls = '') => `<tr class="${cls}"><th scope="row">${label}</th>${cells}</tr>`;
  const lab = (ico, name, hint = '', wrap = '') => `<span class="lbl${wrap}"><span class="ico">${ico}</span>${name}${hint ? `<span class="hint">${hint}</span>` : ''}</span>`;
  const sums = fn => g.players.map(p => `<td class="${cls(p)}">${fn(tot[p.id], p)}</td>`).join('');
  const num = v => `<div class="calc">${v}</div>`;
  const catRow = (c, ico) => row(lab(ico, c.name, c.hint), g.players.map(p => cellHTML(p, c, cls(p))).join(''));

  const upper = UPPER.map(c => catRow(c, miniDie(c.face))).join('')
    + row(lab('', 'Summe oben'), sums(t => num(t.upper)), 'sum')
    + row(lab('', 'Bonus', 'ab 63: +35'), sums(t => {
      if (t.bonus) return num('+35');
      if (t.upperDone || !t.reachable) return `<div class="calc need">kein Bonus</div>`;
      const d = t.par > 0 ? '+' + t.par : t.par < 0 ? '−' + -t.par : '';
      return `<div class="calc need" title="Es fehlen ${BONUS_AT - t.upper} Punkte">noch ${BONUS_AT - t.upper}${d ? `<i class="${t.par < 0 ? 'behind' : ''}">${d}</i>` : ''}</div>`;
    }), 'sum split');
  let lower = LOWER.map(c => catRow(c, c.ico)).join('');
  if (cfg().kind5Bonus) {
    lower += row(lab('+', '<span class="two">Weitere Fünferpasche</span>', 'je +' + cfg().kind5Bonus, ' wrap'), g.players.map(p =>
      `<td class="${cls(p)}"><button class="cell" data-act="extra" data-p="${p.id}" aria-label="${esc(p.name)}, weitere Fünferpasche, Bonuspunkte">${tot[p.id].extra || ''}</button></td>`).join(''));
  }
  const lowerSum = row(lab('', 'Summe unten'), sums(t => num(t.lower + t.extra)), 'sum');

  const RING = '<svg class="ring" viewBox="0 0 90 44" preserveAspectRatio="none" aria-hidden="true"><path d="M52 4C20 0 4 12 5 23s20 18 43 17 38-9 37-20S68 3 38 6"/></svg>';
  const foot = row(lab('', 'Endsumme'), sums(t => `<div class="calc">${t.total}${over && t.total === best ? RING : ''}</div>`));

  const cols = `<colgroup><col class="lab">${g.players.map(() => '<col class="ply">').join('')}</colgroup>`;
  const head = corner => `<thead><tr><th class="corner" scope="col">${corner}</th>${g.players.map(p =>
    `<th scope="col" class="${cls(p)}"><button class="name" data-act="players">${esc(p.name)}${R && p.id === R.me ? '<small>du</small>' : ''}</button></th>`).join('')}</tr></thead>`;
  const round = `Runde ${Math.min(CATS.length, Math.min(...g.players.map(p => filled(p.id))) + 1)} von ${CATS.length}`;
  $('#block').innerHTML = cols + head(round)
    + `<tbody>${upper}${split ? lowerSum : lower + lowerSum}</tbody><tfoot>${foot}</tfoot>`;
  $('#block2').innerHTML = split ? cols + head('Unten') + `<tbody>${lower}</tbody>` : '';

  const lw = window.innerWidth >= 600 ? 200 : window.innerWidth <= 360 ? 112 : 122;
  $('#block').style.minWidth = split ? '' : (lw + g.players.length * 58) + 'px';
  sheet.style.setProperty('--cols', g.players.length);
  sheet.scrollLeft = scroll[0]; sheet.scrollTop = scroll[1];
  sizeRows();

  $('#turn').innerHTML = over ? '<b>Spiel beendet</b>'
    : R && cur.id === R.me ? '<b>Du</b> bist dran'
    : g.players.length > 1 ? `<b>${esc(cur.name)}</b> ist dran` : '';
  $('#rank').innerHTML = ranking().map(p =>
    `<li><span class="pos">${p.pos}.</span><span class="n">${esc(p.name)}</span><small>${p.open ? p.open + ' offen' : 'fertig'}</small><span class="t">${p.total}</span></li>`).join('');

  if (focused) { const el = $('.sheet ' + focused); if (el) el.focus({preventScroll:true}); }
  if (fresh) revealColumn(fresh.split(':')[0]);
}

/* bei vielen Spielern die Spalte des Aktiven ins Bild holen */
let revealTimer;
function revealColumn() {
  clearTimeout(revealTimer);
  revealTimer = setTimeout(() => {
    const sheet = $('.sheet'), th = $('#block thead th.now');
    if (!th || sheet.scrollWidth <= sheet.clientWidth) return;
    const lw = $('#block thead th').offsetWidth;
    const left = th.offsetLeft - lw, right = th.offsetLeft + th.offsetWidth;
    if (left < sheet.scrollLeft) sheet.scrollTo({left, behavior:'smooth'});
    else if (right > sheet.scrollLeft + sheet.clientWidth) sheet.scrollTo({left: right - sheet.clientWidth, behavior:'smooth'});
  }, 500);
}

/* Zeilenhöhe so wählen, dass der ganze Block möglichst ohne Scrollen passt */
function sizeRows() {
  const stage = $('.stage');
  const style = getComputedStyle(stage);
  const h = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - 6;
  const extra = cfg().kind5Bonus ? 1 : 0;
  let r;
  if ($('.sheet').classList.contains('split')) r = Math.max(26, Math.floor(h / 11.2));
  else {
    const rows = 16 + extra;
    // Kopf mindestens 42px, Fuß mindestens 44px
    r = Math.max(30, Math.min(52, Math.floor((h - 86) / rows), Math.floor(h / (rows + 2.15))));
  }
  document.documentElement.style.setProperty('--row', r + 'px');
}

/* ---------- Dialoge ---------- */
const dlg = $('#dlg');
let keyHandler = null;
function openDialog(kind, title, html, onClick, sticky) {
  keyHandler = null;
  // sticky: lässt sich nicht wegtippen (Warteraum), nur über die Knöpfe darin verlassen
  dlg.innerHTML = `<div class="dlg ${kind}${sticky ? ' sticky' : ''}"><div class="dlg-head"><h2>${title}</h2>${sticky ? '' : `<button class="iconbtn" data-close aria-label="Schließen">${icon('close')}</button>`}</div>${html}</div>`;
  dlg.onclick = e => {
    if (!sticky && (e.target === dlg || e.target.closest('[data-close]'))) return closeDialog();
    const b = e.target.closest('button');
    if (b && onClick) onClick(b);
  };
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
}
function closeDialog() { if (dlg.open) dlg.close(); }
// 'close' kommt verzögert: nur aufräumen, wenn nicht schon der nächste Dialog offen ist
dlg.addEventListener('close', () => { if (!dlg.open) keyHandler = null; });
dlg.addEventListener('keydown', e => { if (keyHandler) keyHandler(e); });
dlg.addEventListener('cancel', e => { if (dlg.querySelector('.dlg.sticky')) e.preventDefault(); });

function confirmDialog(title, text, yes, fn) {
  openDialog('confirm', title, `<p>${text}</p><div class="pair"><button class="btn line" data-close>Abbrechen</button><button class="btn solid" data-yes>${yes}</button></div>`,
    b => { if (b.hasAttribute('data-yes')) { closeDialog(); fn(); } });
}

/* Ein Feld ausfüllen */
function cellDialog(pid, cid) {
  if (R && !mayEdit(pid)) return toast('Das ist die Spalte von ' + playerName(pid));
  const c = CAT[cid], v = G().scores[pid][cid];
  const opt = (val, big, small = '') => `<button class="opt" data-v="${val}" aria-pressed="${v === val}"><b>${big}</b>${small ? `<small>${small}</small>` : ''}</button>`;
  let html = '', allowed = [];
  if (c.type === 'upper') {
    allowed = [0,1,2,3,4,5].map(k => k * c.face);
    html = `<div class="grid">${[1,2,3,4,5].map(k => opt(k * c.face, k * c.face, k + ' × ' + miniDie(c.face))).join('')}${opt(0, '—', 'streichen')}</div>`;
  } else if (c.type === 'sum') {
    allowed = [0, ...Array.from({length:26}, (_, i) => i + 5)];
    html = `<div class="grid nums">${allowed.slice(1).map(n => opt(n, n)).join('')}</div>
      <button class="btn line wide" data-v="0">Streichen</button>`;
  } else {
    allowed = [0, c.pts];
    html = `<div class="pair">${opt(c.pts, c.pts, 'geschafft')}${opt(0, '—', 'streichen')}</div>`;
  }
  if (v !== undefined) html += `<button class="btn quiet wide" data-v="clear">Feld leeren</button>`;
  html += `<p class="typed-note" aria-live="polite"></p>`;
  if (R && pid !== R.me) html = `<p class="note">Du bist Spielleiter und darfst auch Einträge der anderen ändern. ${esc(playerName(pid))} sieht die Änderung sofort.</p>` + html;

  const write = val => { closeDialog(); setScore(pid, cid, val); };
  openDialog('entry', `<span>${esc(playerName(pid))}</span>${c.name}`, html, b => {
    if (b.dataset.v !== undefined) write(b.dataset.v === 'clear' ? null : Number(b.dataset.v));
  });

  let typed = '';
  keyHandler = e => {
    const note = dlg.querySelector('.typed-note');
    if (/^\d$/.test(e.key)) typed = (typed + e.key).slice(-2);
    else if (e.key === 'Backspace') typed = typed.slice(0, -1);
    else if ((e.key === 'Delete') && v !== undefined) return write(null);
    else if (e.key === 'Enter' && typed) {
      e.preventDefault();
      if (allowed.includes(Number(typed))) write(Number(typed));
      else note.textContent = typed + ' geht in diesem Feld nicht.';
      return;
    } else return;
    e.preventDefault();
    note.textContent = typed ? `Eingabe: ${typed}, mit Enter eintragen` : '';
    dlg.querySelectorAll('.opt').forEach(o => o.classList.toggle('typed', o.dataset.v === typed));
  };
  const sel = dlg.querySelector('[aria-pressed="true"]') || dlg.querySelector('[data-v]');
  if (sel) sel.focus({preventScroll:true});
}

function extraDialog(pid) {
  const has = G().scores[pid].kind5 === 50, n = G().extra[pid] || 0, b = cfg().kind5Bonus;
  openDialog('entry', `<span>${esc(playerName(pid))}</span>Weitere Fünferpasche`,
    has ? `<p>Bisher ${n === 1 ? 'ein weiterer' : n + ' weitere'}, das sind ${n * b} Bonuspunkte.</p>
           <p class="subhead">Wer nach dem ersten Fünferpasch noch einen würfelt, bekommt +${b} Punkte. Den Wurf trägt er zusätzlich in ein passendes Feld ein: oben bei der Augenzahl, sonst unten bei Dreierpasch, Viererpasch oder Chance. Ist nichts davon frei, streicht er ein Feld seiner Wahl.</p>
           <p class="subhead">Am einfachsten geht das über „Würfeln“, dort führt die App durch beide Schritte.</p>
           <div class="pair"><button class="btn line" data-d="-1" ${n ? '' : 'disabled'}>Einen entfernen</button><button class="btn solid" data-d="1">Einen dazu</button></div>`
        : '<p>Weitere Fünferpasche zählen erst, wenn im Feld Fünferpasch 50 Punkte stehen.</p>',
    b => { if (b.dataset.d) { closeDialog(); setExtra(pid, n + Number(b.dataset.d)); } });
}

/* Würfel antippen, Feld aussuchen */
function diceDialog() {
  if (!G()) return;
  if (isOver()) return toast('Alle Felder sind voll');
  let pid = R ? R.me : currentPlayer().id, dice = [], bonusDone = false;
  const draw = () => {
    const open = CATS.filter(c => G().scores[pid][c.id] === undefined);
    let list = '<p class="subhead">Tippe alle fünf Würfel an, dann siehst du, was sie in jedem freien Feld bringen.</p>';
    if (dice.length === 5) {
      const scored = open.map(c => ({c, v: scoreRoll(dice, c, cfg().kind5Full)}));
      const btn = ({c, v}) => `<button class="choice${v ? '' : ' zero'}" data-c="${c.id}" data-v="${v}">${c.name}<b>${v || '—'}</b></button>`;
      const good = scored.filter(x => x.v).sort((a, b) => b.v - a.v), zero = scored.filter(x => !x.v);
      list = '';
      const further = cfg().kind5Bonus && new Set(dice).size === 1 && G().scores[pid].kind5 === 50;
      if (further) {
        const bonus = cfg().kind5Bonus, face = dice[0], match = good.filter(x => x.c.face).concat(good.filter(x => !x.c.face));
        list += `<p class="subhead step"><b>Weiterer Fünferpasch.</b> Zwei Schritte:</p>`
          + (bonusDone
            ? `<div class="bonusdone"><span>✓ Bonus +${bonus} notiert</span><button data-unbonus>zurücknehmen</button></div>`
            : `<button class="btn solid wide" data-bonus>1. Bonus +${bonus} gutschreiben</button>`);
        if (match.length) list += `<p class="subhead step"><b>2. Wurf eintragen</b> in ein passendes Feld: oben bei den ${face}ern, sonst Dreierpasch, Viererpasch oder Chance.</p><div class="choices">${match.map(btn).join('')}</div>`;
        else list += `<p class="subhead step"><b>2. Kein passendes Feld mehr frei.</b> Streiche ein Feld deiner Wahl.</p>`;
        if (zero.length) list += `<p class="subhead">${match.length ? 'Streichen, nur wenn nichts passt' : 'Streichen'}</p><div class="choices">${zero.map(btn).join('')}</div>`;
      } else {
        if (good.length) list += `<p class="subhead">Eintragen</p><div class="choices">${good.map(btn).join('')}</div>`;
        if (zero.length) list += `<p class="subhead">Streichen</p><div class="choices">${zero.map(btn).join('')}</div>`;
      }
    }
    const who = !R && G().players.length > 1 ? `<div class="who">${G().players.filter(p => filled(p.id) < CATS.length).map(p =>
      `<button data-who="${p.id}" aria-pressed="${p.id === pid}">${esc(p.name)}</button>`).join('')}</div>` : '';
    openDialog('roll', 'Was wurde gewürfelt?', `${who}
      <div class="tray">${[0,1,2,3,4].map(i => dice[i]
        ? `<button class="slot full" data-rm="${i}" aria-label="Würfel ${dice[i]} entfernen">${die(dice[i])}</button>`
        : '<span class="slot"></span>').join('')}</div>
      <div class="faces">${[1,2,3,4,5,6].map(n => `<button data-face="${n}" aria-label="${n} gewürfelt" ${dice.length === 5 ? 'disabled' : ''}>${die(n)}</button>`).join('')}</div>
      ${list}`, b => {
        if (b.dataset.face) { dice.push(Number(b.dataset.face)); bonusDone = false; }
        else if (b.dataset.rm) { dice.splice(Number(b.dataset.rm), 1); bonusDone = false; }
        else if (b.dataset.who) { pid = b.dataset.who; bonusDone = false; }
        else if (b.hasAttribute('data-bonus')) { setExtra(pid, (G().extra[pid] || 0) + 1); bonusDone = true; }
        else if (b.hasAttribute('data-unbonus')) { setExtra(pid, Math.max(0, (G().extra[pid] || 0) - 1)); bonusDone = false; }
        else if (b.dataset.c) {
          const owed = cfg().kind5Bonus && !bonusDone && dice.length === 5 && new Set(dice).size === 1 && G().scores[pid].kind5 === 50;
          closeDialog();
          if (owed) { setExtra(pid, (G().extra[pid] || 0) + 1); toast('Bonus +' + cfg().kind5Bonus + ' und Eintrag notiert'); }
          return setScore(pid, b.dataset.c, Number(b.dataset.v));
        }
        else return;
        draw();
      });
    keyHandler = e => {
      if (/^[1-6]$/.test(e.key) && dice.length < 5) dice.push(Number(e.key));
      else if (e.key === 'Backspace') dice.pop();
      else return;
      e.preventDefault(); draw();
    };
    const first = dlg.querySelector('.choice') || dlg.querySelector('.faces button');
    if (first) first.focus({preventScroll:true});
  };
  draw();
}

/* Spieler anlegen oder ändern */
function playersDialog(mode) {
  const edit = mode === 'edit' && !!G();
  let list = G() ? G().players.map(p => ({...p})) : (db.names.length ? db.names.slice(0, 2) : ['', '']).map(name => ({id: uid(), name}));
  let draw_ = false;
  const read = () => dlg.querySelectorAll('.plist input').forEach((inp, i) => list[i].name = inp.value);
  const named = () => list.map((p, i) => ({id: p.id, name: p.name.trim() || 'Spieler ' + (i + 1)}));
  const draw = focusLast => {
    const used = new Set(list.map(p => p.name.trim()));
    const chips = db.names.filter(n => !used.has(n)).slice(0, 8);
    openDialog('players', edit ? 'Mitspieler' : 'Wer würfelt mit?', `
      <ul class="plist">${list.map((p, i) => `<li>
        <input value="${esc(p.name)}" maxlength="14" placeholder="Spieler ${i + 1}" aria-label="Name Spieler ${i + 1}" autocomplete="off" enterkeyhint="done">
        <button class="iconbtn" data-up="${i}" aria-label="Nach oben" ${i ? '' : 'disabled'}>${icon('up')}</button>
        <button class="iconbtn" data-del="${i}" aria-label="Entfernen" ${list.length > 1 ? '' : 'disabled'}>${icon('close')}</button></li>`).join('')}</ul>
      ${chips.length && list.length <= MAX_PLAYERS ? `<div class="chips">${chips.map(n => `<button data-chip="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
      <button class="btn line wide" data-add ${list.length < MAX_PLAYERS ? '' : 'disabled'}>Spieler hinzufügen</button>
      ${edit ? '<button class="btn solid wide" data-apply>Übernehmen</button>'
             : `<div class="pair"><button class="btn line" data-draw aria-pressed="${draw_}">${draw_ ? 'Start wird ausgelost' : 'Start auslosen'}</button><button class="btn solid" data-start>Spiel starten</button></div>`}`,
      b => {
        read();
        if (b.dataset.up) { const i = Number(b.dataset.up); [list[i-1], list[i]] = [list[i], list[i-1]]; draw(); }
        else if (b.dataset.del) { list.splice(Number(b.dataset.del), 1); draw(); }
        else if (b.dataset.chip !== undefined) {
          const empty = list.find(p => !p.name.trim());
          if (empty) empty.name = b.dataset.chip; else if (list.length < MAX_PLAYERS) list.push({id: uid(), name: b.dataset.chip});
          draw();
        }
        else if (b.hasAttribute('data-add')) { list.push({id: uid(), name: ''}); draw(true); }
        else if (b.hasAttribute('data-draw')) { draw_ = !draw_; draw(); }
        else if (b.hasAttribute('data-start')) {
          const players = named(), starter = draw_ ? Math.floor(Math.random() * players.length) : 0;
          closeDialog(); newGame(players, starter);
          if (draw_ && players.length > 1) toast(players[starter].name + ' beginnt');
        }
        else if (b.hasAttribute('data-apply')) apply();
      });
    dlg.querySelector('.plist').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); read(); edit ? apply() : dlg.querySelector('[data-start]').click(); }
    });
    const all = dlg.querySelectorAll('.plist input');
    if (focusLast) all[all.length - 1].focus();
    else if (matchMedia('(pointer: fine)').matches) all[0].select();
    else dlg.focus();
  };
  const apply = () => {
    read();
    const players = named();
    const lost = G().players.filter(p => !players.some(q => q.id === p.id) && filled(p.id));
    const go = () => {
      closeDialog();
      const startId = G().players[G().starter % G().players.length].id;
      fresh = null;
      mutate(g => {
        g.players = players;
        players.forEach(p => g.scores[p.id] = g.scores[p.id] || {});
        Object.keys(g.scores).forEach(id => { if (!players.some(p => p.id === id)) { delete g.scores[id]; delete g.extra[id]; } });
        g.starter = Math.max(0, players.findIndex(p => p.id === startId));
      });
      db.names = [...new Set([...players.map(p => p.name), ...db.names])].slice(0, 16); save();
    };
    lost.length ? confirmDialog('Spieler entfernen?', `Die Punkte von ${lost.map(p => esc(p.name)).join(' und ')} werden gelöscht.`, 'Entfernen', go) : go();
  };
  draw();
}

function startNew() {
  if (R) return confirmDialog('Raum verlassen?', `Du verlässt Raum ${R.code}. Die anderen spielen weiter.`, 'Verlassen', () => { leaveRoom(); newGameSheet(); });
  // der alte Block bleibt, bis wirklich ein neues Spiel gestartet wird
  const running = G() && !isOver() && G().players.some(p => filled(p.id));
  running ? confirmDialog('Neues Spiel?', 'Beim Start wird der angefangene Block verworfen.', 'Weiter', newGameSheet)
          : newGameSheet();
}
function rematch() {
  if (R) return R.host ? roomAgain() : toast('Die Revanche startet der Spielleiter');
  const g = G();
  closeDialog();
  newGame(g.players.map(p => ({id: uid(), name: p.name})), (g.starter + 1) % g.players.length);
  if (G().players.length > 1) toast(G().players[G().starter].name + ' beginnt');
}

function finalDialog() {
  const r = ranking();
  const winners = r.filter(p => p.pos === 1);
  const title = r.length === 1 ? `<span>${esc(r[0].name)}</span>${r[0].total} Punkte`
    : `<span>${winners.map(p => esc(p.name)).join(' und ')}</span>${winners.length > 1 ? 'gewinnen gemeinsam' : 'gewinnt'}`;
  openDialog('final', title, `<ol class="rank">${r.map(p => `<li><span class="pos">${p.pos}.</span><span class="n">${esc(p.name)}</span><span class="t">${p.total}</span></li>`).join('')}</ol>
    ${R && !R.host ? '<p class="typed-note">Der Spielleiter kann eine Revanche starten.</p>' : '<button class="btn solid wide" data-again>Revanche</button>'}
    <div class="pair"><button class="btn line" data-share>Ergebnis teilen</button><button class="btn line" data-close>Block ansehen</button></div>`,
    b => { if (b.hasAttribute('data-again')) rematch(); if (b.hasAttribute('data-share')) share(); });
  const again = dlg.querySelector('[data-again]');
  if (again) again.focus();
}
function checkEnd() {
  if (!isOver()) { announcedEnd = null; return; }
  if (announcedEnd === G().id) return;
  announcedEnd = G().id;
  const id = G().id;
  setTimeout(() => { if (G() && G().id === id && isOver() && !dlg.open) finalDialog(); }, 1100);
}

async function share() {
  if (!G()) return;
  const text = `Würfelblock, ${new Date().toLocaleDateString('de-DE')}\n` + ranking().map(p => `${p.pos}. ${p.name}: ${p.total}`).join('\n');
  try {
    if (navigator.share) await navigator.share({text});
    else { await navigator.clipboard.writeText(text); toast('Ergebnis kopiert'); }
  } catch (e) { if (e.name !== 'AbortError') toast('Teilen ging nicht'); }
}

const TOP = 10;
let topWorst = false;   // Auswahl unter der Bestenliste: beste oder schlechteste Ergebnisse
/* Die zehn besten oder schlechtesten Einzelergebnisse. Gleiche Punktzahl teilt sich den Platz, das ältere steht oben. */
function topList() {
  const all = db.history.flatMap(h => h.players.map(p => ({name: p.name, total: p.total, date: h.date})));
  if (!all.length) return '';
  all.sort((a, b) => (topWorst ? a.total - b.total : b.total - a.total) || a.date - b.date);
  let pos = 0;
  const rows = all.slice(0, TOP).map((r, i, list) => {
    if (!i || r.total !== list[i - 1].total) pos = i + 1;
    const day = new Date(r.date).toLocaleDateString('de-DE', {day: '2-digit', month: '2-digit', year: 'numeric'});
    return `<tr><td>${pos}.</td><td>${esc(r.name)}</td><td>${r.total}</td><td>${day}</td></tr>`;
  }).join('');
  const tab = (worst, label) => `<button data-top="${worst ? 'worst' : 'best'}" aria-pressed="${topWorst === worst}">${label}</button>`;
  return `<div class="tophead"><h3>Top ${TOP}</h3><span class="seg">${tab(false, 'Beste')}${tab(true, 'Schlechteste')}</span></div>
    <table class="stats toplist"><thead><tr><th>Platz</th><th>Name</th><th>Punkte</th><th>Datum</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function statsDialog(synced) {
  const by = new Map();
  db.history.forEach(h => {
    const top = Math.max(...h.players.map(p => p.total));
    h.players.forEach(p => {
      const s = by.get(p.name) || {games:0, wins:0, best:0, sum:0, kind5:0};
      s.games++; s.sum += p.total; s.kind5 += p.kind5; s.best = Math.max(s.best, p.total);
      if (h.players.length > 1 && p.total === top) s.wins++;
      by.set(p.name, s);
    });
  });
  const rows = [...by].sort((a, b) => b[1].best - a[1].best);
  const waiting = Object.keys(db.queue).length;
  const wait = waiting ? ` ${waiting === 1 ? 'Ein Spiel wartet' : waiting + ' Spiele warten'} auf die Übertragung.` : '';
  const status = {
    unknown: 'Wird geladen …',
    ok: 'Gespeichert auf dem Server.' + wait,
    offline: 'Server nicht erreichbar, du siehst den letzten Stand dieses Geräts.' + wait,
    nophp: 'api.php antwortet nicht. Läuft PHP auf dem Webspace?' + wait,
    file: 'Als lokale Datei geöffnet: nur auf diesem Gerät gespeichert.',
    error: esc(server.error || 'Serverfehler.') + wait,
    code: esc(server.error),
  }[server.state];
  const table = rows.length
    ? `<table class="stats"><thead><tr><th>Name</th><th>Rekord</th><th>Schnitt</th><th>Siege</th><th>Spiele</th><th>5er</th></tr></thead><tbody>${rows.map(([n, s]) =>
        `<tr><td>${esc(n)}</td><td>${s.best}</td><td>${Math.round(s.sum / s.games)}</td><td>${s.wins}</td><td>${s.games}</td><td>${s.kind5}</td></tr>`).join('')}</tbody></table>`
    : '<p>Noch leer. Jedes zu Ende gespielte Spiel landet hier.</p>';
  const codeForm = server.state === 'code'
    ? `<ul class="plist"><li><input id="code" type="password" placeholder="Familien-Code" aria-label="Familien-Code" autocomplete="current-password" enterkeyhint="done"></li></ul>
       <button class="btn solid wide" data-code>Code speichern</button>` : '';
  const wipeBtn = server.state === 'ok' && server.canWipe && rows.length
    ? '<button class="btn quiet wide" data-wipe>Bestenliste löschen</button>' : '';
  const y = dlg.scrollTop, typed = dlg.querySelector('#code')?.value;
  openDialog('stats', 'Bestenliste', `${table}${topList()}<p class="typed-note" role="status">${status}</p>${codeForm}${wipeBtn}`, b => {
    if (b.dataset.top) {
      topWorst = b.dataset.top === 'worst';
      statsDialog(true);
      dlg.querySelector(`[data-top=${b.dataset.top}]`).focus({preventScroll: true});
    }
    if (b.hasAttribute('data-code')) enterCode();
    if (b.hasAttribute('data-wipe')) confirmDialog('Bestenliste löschen?', 'Alle gespeicherten Ergebnisse werden für alle Geräte vom Server entfernt.', 'Löschen', wipe);
  });
  const input = dlg.querySelector('#code');
  if (input) {
    input.value = typed || '';
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); enterCode(); } });
  }
  dlg.scrollTop = y;
  if (!synced) sync();
}
function enterCode() {
  db.code = dlg.querySelector('#code').value.trim();
  server.state = 'unknown'; save();
  statsDialog(true);
  sync();
}
async function wipe() {
  try {
    await api({action:'wipe'});
    db.history = []; db.queue = {}; save();
    toast('Bestenliste gelöscht');
    sync();
  } catch (e) { toast('Löschen hat nicht geklappt'); }
}

function menuDialog() {
  const s = db.settings;
  // Ein fertiges Spiel behält seine Regeln, sonst würde sich sein Ergebnis in der Bestenliste ändern
  const live = !R && !!G() && !isOver();
  const ruleSet = live ? G().rules : s;
  const seg = (key, opts) => `<span class="seg">${opts.map(([v, l]) => `<button data-set="${key}" data-val='${JSON.stringify(v)}' aria-pressed="${(RULES.includes(key) ? ruleSet : s)[key] === v}">${l}</button>`).join('')}</span>`;
  const onoff = key => seg(key, [[false, 'Aus'], [true, 'An']]);
  const bonus = (R ? R.settings : ruleSet).kind5Bonus;
  openDialog('settings', 'Menü', `<div class="menu">
    <button data-go="new">Neues Spiel</button>
    ${G() && !R ? '<button data-go="players">Mitspieler ändern</button>' : ''}
    ${G() ? '<button data-go="share">Zwischenstand teilen</button>' : ''}
    ${G() && isOver() && (!R || R.host) ? '<button data-go="again">Revanche</button>' : ''}
    ${R ? '<button data-go="leave">Raum verlassen</button>' : ''}
    <button data-go="stats">Bestenliste</button>
    ${document.documentElement.requestFullscreen ? '<button data-go="full">Vollbild an/aus</button>' : ''}
    <div class="set">Aussehen ${seg('theme', [['auto','Auto'],['light','Hell'],['dark','Dunkel']])}</div>
    ${R ? '' : `<div class="set">Bonus für weitere Fünferpasche ${seg('kind5Bonus', [[0,'Aus'],[50,'50'],[100,'100']])}</div>`}
    ${bonus ? `<p class="rulenote">Weiterer Fünferpasch: +${bonus} Bonus, und den Wurf zusätzlich in ein passendes Feld eintragen (oben bei der Augenzahl, sonst Dreierpasch, Viererpasch oder Chance). Ist nichts frei, ein Feld streichen.</p>` : ''}
    ${R ? '' : `<div class="set">Fünferpasch zählt als Full House ${onoff('kind5Full')}</div>`}
    ${!R && G() && !live ? '<p class="rulenote">Dieses Spiel ist fertig. Geänderte Regeln gelten ab dem nächsten.</p>' : ''}
    ${'wakeLock' in navigator ? `<div class="set">Bildschirm anlassen ${onoff('wake')}</div>` : ''}
  </div>${legalDocs().length ? `<p class="menulegal">${legalDocs().map(([k, l]) => `<button data-go="${k}">${l}</button>`).join('')}</p>` : ''}`, b => {
    if (b.dataset.set) {
      const key = b.dataset.set, val = JSON.parse(b.dataset.val);
      s[key] = val;
      if (live && RULES.includes(key)) G().rules[key] = val;
      save(); applyTheme(); wake(); render();
      const y = dlg.scrollTop; menuDialog(); dlg.scrollTop = y;
      return;
    }
    const go = b.dataset.go;
    if (!go) return;
    closeDialog();
    if (go === 'new') startNew();
    if (go === 'leave') confirmDialog('Raum verlassen?', `Du verlässt Raum ${R.code}. Wenn du zurück willst, tippst du im Raum auf deinen Namen.`, 'Verlassen', () => { leaveRoom(); if (!G()) newGameSheet(); });
    if (go === 'players') playersDialog('edit');
    if (go === 'share') share();
    if (go === 'again') rematch();
    if (go === 'stats') statsDialog();
    if (LEGAL[go]) legalDialog(go);
    if (go === 'full') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
  });
}

/* ---------- Mehrspieler: Räume auf dem Server ---------- */
// Jeder spielt am eigenen Handy. Der Server hält den Block des Raums, die Geräte fragen alle 2 Sekunden nach.
const POLL_MS = 2000;
const poll = {timer: null, busy: false, writes: 0, seq: 0};
let liveMsg = '', liveTimer = null, seenN = 0, lobbySig = '';
const mayEdit = pid => !!R && (R.host || pid === R.me);
const nameOf = pid => (R.players.find(p => p.id === pid) || {name: '?'}).name;
const inviteLink = code => new URL('?raum=' + code, new URL('./', location.href)).href;
const joinNames = list => list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' und ' + list[list.length - 1];

function startUp() {
  const asked = (new URLSearchParams(location.search).get('raum') || '').trim().toUpperCase();
  if (asked) history.replaceState(null, '', location.pathname + location.hash);
  if (asked && !(db.room && db.room.code === asked)) {
    if (db.room) { db.room = null; save(); }
    joinDialog(asked);
  } else if (db.room && db.room.snap) {
    applyRoomState(db.room.snap, true);    // zuletzt bekannter Stand, bis die erste Antwort da ist
    schedule(0);
  } else {
    if (db.room) { db.room = null; save(); }
    if (!G()) playersDialog('new');
  }
}

/* --- Zustand vom Server übernehmen --- */
function applyRoomState(s, stale) {
  const old = R;
  const players = s.players.map(p => ({id: p.id, name: p.name, online: p.online}));
  const sig = JSON.stringify([s.status, s.round, s.starter, s.players, s.scores, s.extra]);
  R = {code: s.code, token: db.room.token, me: s.you, host: s.host, status: s.status, round: s.round, starter: s.starter,
    settings: s.settings, players, rev: s.rev, last: s.last, conn: stale ? 'wait' : 'ok', game: null, sig};
  if (s.status !== 'lobby') R.game = {id: 'r' + s.code.toLowerCase() + s.round, starter: s.starter,
    players: players.map(p => ({id: p.id, name: p.name})), scores: s.scores, extra: s.extra};
  if (!stale) { db.room.snap = s; save(); }
  if (old && !stale && old.sig === sig) { roomEvents(old); liveStrip(); return; }   // nur Zähler und letzte Meldung neu
  roomChanged(old);
}

function roomChanged(old) {
  document.body.classList.toggle('room', true);
  const was = old ? old.status : null;
  if (!poll.writes) fresh = null;
  if (old && old.round !== R.round && dlg.open && dlg.querySelector('.dlg.final')) closeDialog();
  if ((old && old.round !== R.round) || (was === 'lobby' && R.status !== 'lobby')) {
    if (dlg.open && dlg.querySelector('.dlg.lobby')) dlg.close();
    undoStack = []; announcedEnd = null; fresh = null; liveMsg = '';
    if (R.game) toast(R.players[R.starter % R.players.length].name + ' beginnt');
  }
  if (!old && R.status === 'done') announcedEnd = R.game.id;
  render();
  if (R.status === 'lobby') lobbyView(); else checkEnd();
  roomEvents(old);
  if (R.status === 'done' && was !== 'done') sync();    // Bestenliste neu laden: der Server hat das Ergebnis eingetragen
}

function presence(online) {
  let changed = false;
  R.players.forEach(p => { const o = !!online[p.id]; if (p.online !== o) { p.online = o; changed = true; } });
  if (changed) { render(); lobbyView(); }
  liveStrip();
}

/* --- Meldungen über die anderen --- */
function roomEvents(old) {
  const l = R.last;
  if (!l) return;
  if (!old) { seenN = l.n; return; }
  if (l.n <= seenN) return;
  seenN = l.n;
  if (l.by === R.me || !CAT[l.cid]) return;
  const cat = CAT[l.cid].name;
  const what = l.value === null ? 'geleert' : l.value === 0 ? 'gestrichen' : l.value;
  const text = l.by !== l.pid
    ? `${nameOf(l.by)} hat bei ${l.pid === R.me ? 'dir' : nameOf(l.pid)} ${cat} geändert: ${what}`
    : l.value === null || l.value === 0 ? `${nameOf(l.by)} hat ${cat} ${what}` : `${nameOf(l.by)} hat ${cat} eingetragen: ${l.value}`;
  liveMsg = text;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { liveMsg = ''; liveStrip(); }, 6000);
  liveStrip();
  if (compact.matches) toast(text);
}
function liveStrip() {
  const el = $('#live');
  if (!el) return;
  el.hidden = !R;
  if (!R) return;
  el.classList.toggle('warn', R.conn !== 'ok');
  el.textContent = R.conn === 'lost' ? 'Keine Verbindung, ich versuche es weiter'
    : R.conn === 'wait' ? 'Verbinde …'
    : liveMsg || (R.status === 'lobby' ? `Raum ${R.code}` : `Raum ${R.code} · ${R.players.filter(p => p.online).length} von ${R.players.length} online`);
}

/* --- Nachfragen und Schreiben --- */
function schedule(ms) { clearTimeout(poll.timer); poll.timer = setTimeout(tick, ms); }
function pollSoon() { if (!poll.busy) schedule(0); }
async function tick() {
  poll.timer = null;
  if (!R || poll.busy || document.visibilityState !== 'visible') return;   // beim Zurückkehren startet pollSoon neu
  if (poll.writes) return schedule(300);
  await pollOnce();
  if (R) schedule(R.status === 'done' ? 5000 : POLL_MS);
}
async function pollOnce() {
  poll.busy = true;
  const seq = poll.seq, r = R;
  try {
    const s = await api({action: 'room_state', code: r.code, token: r.token, rev: r.rev});
    if (!R || R.code !== r.code || seq !== poll.seq || poll.writes) return;   // zwischendurch selbst geschrieben: nächste Runde
    if (s.same) presence(s.online); else applyRoomState(s);
    if (R.conn !== 'ok') { R.conn = 'ok'; liveStrip(); }
  } catch (e) {
    if (e.status === 403) roomGone('Dein Platz wurde von einem anderen Gerät übernommen.');
    else if (e.status === 404) roomGone('Der Raum wurde geschlossen.');
    else if (R) { R.conn = 'lost'; liveStrip(); }
  } finally { poll.busy = false; }
}
window.addEventListener('online', () => { if (R) pollSoon(); });

/* Ergebnis: ok, und bei einem Fehler retry, wenn ein neuer Versuch sinnvoll ist (kein Netz, Serverfehler) */
async function roomWrite(body) {
  if (!R) return {ok: false, retry: false};
  poll.writes++; poll.seq++;
  try {
    const s = await api({...body, code: R.code, token: R.token});
    if (R && s.status) applyRoomState(s);
    return {ok: true};
  } catch (e) {
    if (e.status === 403) roomGone('Dein Platz wurde von einem anderen Gerät übernommen.');
    else if (e.status === 404) roomGone('Der Raum wurde geschlossen.');
    else if (R) {
      toast(e.state === 'offline' ? 'Keine Verbindung, das wurde nicht gespeichert' : (e.error || 'Das hat nicht geklappt'));
      R.rev = 0; R.sig = '';     // beim nächsten Mal den echten Stand holen und neu zeichnen
      setTimeout(pollSoon, 100);
    }
    return {ok: false, retry: !(e.status >= 400 && e.status < 500)};
  } finally { poll.writes--; poll.seq++; }
}

function applyLocal(pid, cid, value) {
  const g = G();
  if (value === null) delete g.scores[pid][cid]; else g.scores[pid][cid] = value;
  if (cid === 'kind5' && value !== 50) g.extra[pid] = 0;
}
function roomSet(pid, cid, value) {
  if (!mayEdit(pid)) return toast('Das ist die Spalte von ' + playerName(pid));
  const g = G();
  undoStack.push({pid, cid, prev: g.scores[pid][cid], prevExtra: g.extra[pid] || 0});
  if (undoStack.length > 40) undoStack.shift();
  fresh = value === null ? null : pid + ':' + cid;
  applyLocal(pid, cid, value);
  render(); checkEnd();
  if (navigator.vibrate) navigator.vibrate(12);
  return roomWrite({action: 'room_set', player: pid, cat: cid, value});
}
function roomExtra(pid, n) {
  if (!mayEdit(pid)) return toast('Das ist die Spalte von ' + playerName(pid));
  n = Math.max(0, Math.min(12, n));
  const g = G();
  undoStack.push({pid, extraOnly: true, prevExtra: g.extra[pid] || 0});
  g.extra[pid] = n;
  render();
  return roomWrite({action: 'room_extra', player: pid, n});
}
async function roomUndo() {
  const u = undoStack.pop();
  if (!u || !R || !R.game) return;
  const round = R.round, g = G();
  const before = {value: u.cid ? g.scores[u.pid][u.cid] : undefined, extra: g.extra[u.pid] || 0};
  // Nicht gespeichert: Anzeige zurückdrehen und den Schritt für einen neuen Versuch behalten. Die Fehlermeldung zeigt roomWrite.
  const failed = (res, extra, step) => {
    if (!R || !R.game || R.round !== round) return;
    if (step.cid) applyLocal(u.pid, u.cid, before.value === undefined ? null : before.value);
    G().extra[u.pid] = extra;
    if (res.retry) undoStack.push(step);
    render();
  };
  const setExtraTo = n => { G().extra[u.pid] = n; render(); return roomWrite({action: 'room_extra', player: u.pid, n}); };

  if (u.extraOnly) {
    const res = await setExtraTo(u.prevExtra);
    if (!res.ok) return failed(res, before.extra, u);
  } else {
    const prev = u.prev === undefined ? null : u.prev;
    fresh = null; applyLocal(u.pid, u.cid, prev); render();
    const res = await roomWrite({action: 'room_set', player: u.pid, cat: u.cid, value: prev});
    if (!res.ok) return failed(res, before.extra, u);
    if (R && R.game && u.cid === 'kind5' && prev === 50 && u.prevExtra) {
      const res2 = await setExtraTo(u.prevExtra);
      if (!res2.ok) return failed(res2, 0, {pid: u.pid, extraOnly: true, prevExtra: u.prevExtra});
    }
  }
  if (!R) return;
  if (R.game && !isOver()) announcedEnd = null;
  toast('Zurückgenommen');
}
function roomAgain() { closeDialog(); return roomWrite({action: 'room_again'}); }

/* --- Raum verlassen --- */
function dropRoom() {
  clearTimeout(poll.timer);
  R = null; db.room = null; undoStack = []; fresh = null; liveMsg = ''; lobbySig = '';
  announcedEnd = db.game && isOver() ? db.game.id : null;
  save();
  document.body.classList.remove('room');
  if (dlg.open && dlg.querySelector('.dlg.sticky')) dlg.close();
  render();
}
function roomGone(msg) { dropRoom(); toast(msg); }
function leaveRoom() {
  const r = R;
  if (r && r.status === 'lobby') api({action: 'room_remove', code: r.code, token: r.token, player: r.me}).catch(() => {});
  dropRoom();
}

/* --- Warteraum --- */
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* kein HTTPS oder abgelehnt */ }
  try {
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-9999px';
    (dlg.open ? dlg : document.body).appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  } catch (e) { return false; }
}
async function shareLink(link) {
  try {
    if (navigator.share) await navigator.share({title: 'Würfelblock', text: `Würfle mit mir, Raum ${R.code}:`, url: link});
    else toast(await copyText(link) ? 'Link kopiert' : 'Kopieren ging nicht');
  } catch (e) { if (e.name !== 'AbortError') toast('Teilen ging nicht'); }
}
function lobbyView(force) {
  if (!R || R.status !== 'lobby') return;
  const open = dlg.open && dlg.querySelector('.dlg.lobby');
  if (dlg.open && !open) return;
  const sig = JSON.stringify([R.players.map(p => [p.id, p.name, p.online]), R.host]);
  if (open && sig === lobbySig && !force) return;
  lobbySig = sig;
  const y = dlg.scrollTop, link = inviteLink(R.code), n = R.players.length;
  const seats = R.players.map((p, i) => `<li><span class="n">${esc(p.name)}</span><small>${p.id === R.me ? (i === 0 ? 'du, Spielleiter' : 'du') : i === 0 ? 'Spielleiter' : ''}</small>
    <span class="st${p.online ? ' on' : ''}">${p.online ? 'online' : 'offline'}</span>
    ${R.host && p.id !== R.me ? `<button class="iconbtn" data-kick="${p.id}" aria-label="${esc(p.name)} entfernen">${icon('close')}</button>` : ''}</li>`).join('');
  const invite = R.host
    ? `<p class="lead">Alle scannen den Code oder öffnen den Link und tragen ihren Namen ein.</p>
       <div class="invite"><div class="qr">${typeof QR !== 'undefined' ? QR.svg(link, 'QR-Code zum Beitreten') : ''}</div>
       <div class="codebox"><small>Raumcode</small><b class="code">${R.code}</b>
       <button class="btn line" data-copy>Link kopieren</button><button class="btn line" data-share>Teilen</button></div></div>`
    : `<p class="lead">${esc(R.players[0].name)} startet das Spiel, sobald alle da sind. Raumcode: <b class="codeline">${R.code}</b></p>`;
  openDialog('lobby', R.host ? 'Mitspieler einladen' : 'Du bist dabei', `${invite}
    <h3 class="sub">Am Tisch (${n})</h3><ul class="seats">${seats}</ul>
    <p class="more">${n < MAX_PLAYERS ? 'Weitere Mitspieler können noch beitreten' : `Der Raum ist voll, alle ${MAX_PLAYERS} Plätze sind besetzt`}</p>
    ${R.host ? `<button class="btn solid wide" data-start ${n < 2 ? 'disabled' : ''}>${n < 2 ? 'Warte auf Mitspieler' : `Spiel mit ${n} Spielern starten`}</button>
      ${n < MAX_PLAYERS ? '<p class="typed-note">Wer später kommt, kann bis zum ersten Eintrag noch einsteigen.</p>' : ''}` : ''}
    <button class="btn quiet wide" data-leave>${R.host ? 'Raum schließen' : 'Raum verlassen'}</button>`, async b => {
      if (b.hasAttribute('data-copy')) toast(await copyText(link) ? 'Link kopiert' : 'Kopieren ging nicht');
      else if (b.hasAttribute('data-share')) shareLink(link);
      else if (b.hasAttribute('data-start')) roomWrite({action: 'room_start'});
      else if (b.dataset.kick) roomWrite({action: 'room_remove', player: b.dataset.kick});
      else if (b.hasAttribute('data-leave')) leaveRoom();
    }, true);
  dlg.scrollTop = y;
}

/* --- Neues Spiel: ein Gerät oder jeder am eigenen Handy --- */
function newGameSheet() {
  const online = /^https?:$/.test(location.protocol) && server.state !== 'nophp';
  if (!online) return playersDialog('new');
  let mode = 'local';
  const draw = () => openDialog('newgame', 'Neues Spiel', `<div class="modes">
      <button class="mode" data-m="local" aria-pressed="${mode === 'local'}"><span class="mico">${icon('phone')}</span>
        <span class="mtxt"><b>Ein Gerät für alle</b><small>Das Handy geht rundherum. Läuft auch ohne Netz.</small></span><i class="radio"></i></button>
      <button class="mode" data-m="room" aria-pressed="${mode === 'room'}"><span class="mico">${icon('phones')}</span>
        <span class="mtxt"><b>Jeder am eigenen Handy</b><small>Du legst einen Raum an, die anderen kommen per Link oder QR-Code dazu. Braucht Netz.</small></span><i class="radio"></i></button>
    </div>
    <button class="btn solid wide" data-next>Weiter</button>
    <button class="btn line wide" data-code>Ich habe einen Raumcode</button>`, b => {
      if (b.dataset.m) { mode = b.dataset.m; const y = dlg.scrollTop; draw(); dlg.scrollTop = y; }
      else if (b.hasAttribute('data-next')) { closeDialog(); mode === 'room' ? hostDialog() : playersDialog('new'); }
      else if (b.hasAttribute('data-code')) codeEntryDialog();
    });
  draw();
  dlg.querySelector('[aria-pressed="true"]').focus({preventScroll: true});
}
function codeDialog(then) {
  const go = () => { db.code = dlg.querySelector('#code').value.trim(); save(); closeDialog(); then(); };
  openDialog('players', 'Familien-Code', `<p class="lead">Dieser Webspace ist mit einem Code geschützt.</p>
    <ul class="plist"><li><input id="code" type="password" placeholder="Familien-Code" aria-label="Familien-Code" autocomplete="current-password" enterkeyhint="done"></li></ul>
    <button class="btn solid wide" data-code>Weiter</button>`, b => { if (b.hasAttribute('data-code')) go(); });
  dlg.querySelector('#code').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
}
function codeEntryDialog() {
  const go = () => {
    const code = dlg.querySelector('#rc').value.trim().toUpperCase();
    if (code.length !== 4) return toast('Der Raumcode hat 4 Zeichen');
    closeDialog(); joinDialog(code);
  };
  openDialog('players', 'Raumcode eingeben', `<ul class="plist"><li><input id="rc" class="codein" maxlength="4" placeholder="WX4K" aria-label="Raumcode" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go"></li></ul>
    <button class="btn solid wide" data-go>Weiter</button>`, b => { if (b.hasAttribute('data-go')) go(); });
  const input = dlg.querySelector('#rc');
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  if (matchMedia('(pointer: fine)').matches) input.focus();
}

/* --- Raum anlegen und beitreten --- */
async function enterRoom(body) {
  try {
    const s = await api(body);
    db.room = {code: s.code, token: s.token, me: s.you};
    if (body.name) db.names = [...new Set([body.name, ...db.names])].slice(0, 16);
    closeDialog();
    undoStack = []; fresh = null; announcedEnd = null; seenN = 0;
    applyRoomState(s);
    schedule(POLL_MS);
  } catch (e) {
    if (e.state === 'code') return codeDialog(() => enterRoom(body));
    toast(e.state === 'offline' ? 'Keine Verbindung zum Server' : e.state === 'nophp' ? 'Der Server kennt keine Räume (api.php prüfen)' : (e.error || 'Das hat nicht geklappt'));
  }
}
function hostDialog() {
  const s = db.settings;
  const rule = (label, key, opts) => `<div class="set">${label} <span class="seg">${opts.map(([v, l]) => `<button data-rule="${key}" data-val='${JSON.stringify(v)}' aria-pressed="${s[key] === v}">${l}</button>`).join('')}</span></div>`;
  const rules = `<div class="roomrules">${rule('Bonus für weitere Fünferpasche', 'kind5Bonus', [[0, 'Aus'], [50, '50'], [100, '100']])}
    ${rule('Fünferpasch zählt als Full House', 'kind5Full', [[false, 'Aus'], [true, 'An']])}</div>
    <p class="typed-note">Die Regeln gelten für alle im Raum und lassen sich später nicht mehr ändern.</p>`;
  const chips = db.names.slice(0, 6);
  const create = () => {
    const name = dlg.querySelector('#hn').value.trim();
    if (!name) return toast('Bitte gib deinen Namen ein');
    enterRoom({action: 'room_create', name, bonus: s.kind5Bonus, kfull: s.kind5Full});
  };
  openDialog('players', 'Raum anlegen', `<p class="lead">Du bist Spielleiter. Die anderen kommen per Link oder QR-Code dazu.</p>
    <ul class="plist"><li><input id="hn" value="${esc(db.names[0] || '')}" maxlength="14" placeholder="Dein Name" aria-label="Dein Name" autocomplete="off" enterkeyhint="go"></li></ul>
    ${chips.length > 1 ? `<div class="chips">${chips.map(n => `<button data-chip="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
    ${rules}
    <button class="btn solid wide" data-create>Raum anlegen</button>`, b => {
      if (b.dataset.rule) {
        s[b.dataset.rule] = JSON.parse(b.dataset.val);   // gilt für den neuen Raum, nicht für das Spiel auf diesem Gerät
        save();
        b.parentNode.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      }
      else if (b.dataset.chip !== undefined) dlg.querySelector('#hn').value = b.dataset.chip;
      else if (b.hasAttribute('data-create')) create();
    });
  const input = dlg.querySelector('#hn');
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); create(); } });
  if (matchMedia('(pointer: fine)').matches) input.select();
}
async function joinDialog(code) {
  code = String(code).trim().toUpperCase();
  let info;
  try { info = await api({action: 'room_peek', code}); }
  catch (e) {
    if (e.state === 'code') return codeDialog(() => joinDialog(code));
    toast(e.status === 404 ? 'Diesen Raum gibt es nicht (mehr)' : e.state === 'offline' ? 'Ohne Netz geht der Beitritt nicht' : (e.error || 'Beitritt ging nicht'));
    if (!G()) playersDialog('new');
    return;
  }
  const here = info.players.filter(p => p.online).map(p => esc(p.name)), away = info.players.filter(p => !p.online).map(p => esc(p.name));
  const who = [here.length ? `${joinNames(here)} ${here.length > 1 ? 'sind' : 'ist'} schon da.` : '',
    away.length ? `${joinNames(away)} ${away.length > 1 ? 'sind' : 'ist'} gerade nicht verbunden.` : ''].filter(Boolean).join(' ');
  const claimable = info.players.filter(p => p.claimable);
  const blocked = {
    done: 'Dieses Spiel ist schon zu Ende.',
    full: `Der Raum ist voll, alle ${MAX_PLAYERS} Plätze sind besetzt.`,
  }[info.block] || 'Das Spiel läuft schon, ein Beitritt ist nicht mehr möglich.';
  const join = () => {
    const name = dlg.querySelector('#jn').value.trim();
    if (!name) return toast('Bitte gib deinen Namen ein');
    enterRoom({action: 'room_join', code, name});
  };
  openDialog('join', `${esc(info.host)} lädt dich zum Würfeln ein`, `<p class="lead">Raum ${esc(info.code)}. ${who}</p>
    ${info.canJoin ? `<label class="field"><span>Dein Name</span><input id="jn" value="${esc(db.names[0] || '')}" maxlength="14" autocomplete="off" enterkeyhint="go"></label>
      <button class="btn solid wide" data-join>Mitspielen</button>`
      : `<p class="lead"><b>${blocked}</b></p>`}
    ${claimable.length ? `<hr><p class="lead">Du warst schon dabei und hast die Seite neu geöffnet? Tippe auf deinen Namen.</p>
      <div class="chips">${claimable.map(p => `<button data-claim="${p.id}">${esc(p.name)}</button>`).join('')}</div>` : ''}
    <p class="note">Du trägst nur in deiner eigenen Spalte ein. Die Punkte der anderen siehst du sofort.</p>`, b => {
      if (b.hasAttribute('data-join')) join();
      else if (b.dataset.claim) enterRoom({action: 'room_join', code, claim: b.dataset.claim});
    });
  const input = dlg.querySelector('#jn');
  if (input) {
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); join(); } });
    if (matchMedia('(pointer: fine)').matches) input.select();
  }
}

/* ---------- Impressum und Datenschutz ---------- */
// Erscheint nur, wenn auf dem Server impressum.txt oder datenschutz.txt ausgefüllt ist
const LEGAL = {impressum: 'Impressum', datenschutz: 'Datenschutz'};
const legalDocs = () => Object.entries(LEGAL).filter(([k]) => db.legal[k]);
function legalLinks() {
  const html = legalDocs().map(([k, l]) => `<button data-act="legal" data-doc="${k}">${l}</button>`).join('');
  document.querySelectorAll('.legal').forEach(el => { el.innerHTML = html; el.hidden = !html; });
}
function legalDialog(doc) { openDialog('legaldoc', LEGAL[doc], `<div class="legaltext">${esc(db.legal[doc])}</div>`); }
async function loadLegal() {
  if (!/^https?:$/.test(location.protocol)) return;
  try {
    const data = await (await fetch('api.php?info=1', {cache: 'no-store'})).json();
    if (data.legal) { db.legal = data.legal; save(); legalLinks(); }
  } catch (e) { /* offline: der zuletzt geladene Stand bleibt */ }
}

/* ---------- Drumherum ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, 2200);
}
const dark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = db.settings.theme;
  const isDark = t === 'dark' || (t === 'auto' && dark.matches);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  $('meta[name="theme-color"]').content = isDark ? '#0d2428' : '#1d4a51';
}
dark.addEventListener('change', applyTheme);

let lock = null;
async function wake() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (db.settings.wake && document.visibilityState === 'visible') {
      if (!lock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => lock = null); }
    } else if (lock) await lock.release();
  } catch (e) { /* z. B. Energiesparmodus */ }
}
document.addEventListener('visibilitychange', () => { wake(); if (R && document.visibilityState === 'visible') pollSoon(); });
document.addEventListener('pointerdown', wake, {once:true});

const actions = {
  cell: b => R && !mayEdit(b.dataset.p) ? toast('Das ist die Spalte von ' + playerName(b.dataset.p)) : cellDialog(b.dataset.p, b.dataset.c),
  extra: b => extraDialog(b.dataset.p),
  players: () => R || playersDialog('edit'),
  menu: menuDialog, undo, dice: diceDialog, rank: () => isOver() ? finalDialog() : rankDialog(),
  legal: b => legalDialog(b.dataset.doc),
  again: rematch, stats: () => statsDialog(), new: startNew,
};
function rankDialog() {
  if (!G()) return;
  openDialog('final', 'Zwischenstand', `<ol class="rank">${ranking().map(p =>
    `<li><span class="pos">${p.pos}.</span><span class="n">${esc(p.name)}</span><small>${p.open} offen</small><span class="t">${p.total}</span></li>`).join('')}</ol>`);
}
$('#app').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (b) actions[b.dataset.act](b);
});

/* Tastatur: Pfeile bewegen, W öffnet die Würfel, Strg/⌘+Z nimmt zurück */
document.addEventListener('keydown', e => {
  if (dlg.open) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return undo(); }
  if (e.ctrlKey || e.metaKey || e.altKey || !G()) return;
  if (e.key.toLowerCase() === 'w') { e.preventDefault(); return diceDialog(); }
  const move = {ArrowUp:[-1,0], ArrowDown:[1,0], ArrowLeft:[0,-1], ArrowRight:[0,1]}[e.key];
  const el = document.activeElement, inCell = el && el.dataset.act === 'cell';
  if (inCell && (e.key === 'Delete' || e.key === 'Backspace')) {
    e.preventDefault();
    if (G().scores[el.dataset.p][el.dataset.c] !== undefined) setScore(el.dataset.p, el.dataset.c, null);
    return;
  }
  if (inCell && /^\d$/.test(e.key)) {
    e.preventDefault(); cellDialog(el.dataset.p, el.dataset.c);
    dlg.dispatchEvent(new KeyboardEvent('keydown', {key: e.key}));
    return;
  }
  if (!move) return;
  e.preventDefault();
  let p = 0, c = 0;
  const ps = G().players;
  if (inCell) {
    p = Math.min(ps.length - 1, Math.max(0, ps.findIndex(x => x.id === el.dataset.p) + move[1]));
    c = Math.min(CATS.length - 1, Math.max(0, CATS.findIndex(x => x.id === el.dataset.c) + move[0]));
  } else {
    const cur = currentPlayer();
    p = cur ? ps.indexOf(cur) : 0;
  }
  const next = $(`.sheet [data-p="${ps[p].id}"][data-c="${CATS[c].id}"]`);
  next.focus(); next.scrollIntoView({block:'nearest', inline:'nearest'});
});

window.addEventListener('resize', () => { render(); });
window.addEventListener('storage', e => { if (e.key === KEY && e.newValue) { db = parseDb(e.newValue); undoStack = []; applyTheme(); render(); } });

document.querySelectorAll('[data-icon]').forEach(el => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)));
applyTheme();
fresh = null;
render();
if (G() && isOver()) announcedEnd = G().id;
legalLinks();
startUp();
wake();
sync();
loadLegal();

if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol))
  navigator.serviceWorker.register('sw.js').catch(() => {});
})();
