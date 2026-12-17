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
  {id:'kniffel',name:'Fünferpasch',  ico:'50', type:'fixed', pts:50, hint:'50'},
  {id:'chance',name:'Chance',        ico:'Σ',  type:'sum',   hint:'alle Augen'},
];
const CATS = [...UPPER, ...LOWER];
const CAT = Object.fromEntries(CATS.map(c => [c.id, c]));
const BONUS_AT = 63, BONUS = 35, MAX_PLAYERS = 8;

function totals(g, pid, bonusKniffel) {
  const s = g.scores[pid] || {};
  const add = list => list.reduce((a, c) => a + (s[c.id] || 0), 0);
  const upper = add(UPPER), lower = add(LOWER);
  const bonus = upper >= BONUS_AT ? BONUS : 0;
  const extra = (g.extra[pid] || 0) * bonusKniffel;
  const upperDone = UPPER.every(c => s[c.id] !== undefined);
  const par = UPPER.reduce((a, c) => a + (s[c.id] === undefined ? 0 : s[c.id] - 3 * c.face), 0);
  const reachable = upper + UPPER.reduce((a, c) => a + (s[c.id] === undefined ? 5 * c.face : 0), 0) >= BONUS_AT;
  return {upper, bonus, lower, extra, upperDone, par, reachable, total: upper + bonus + lower + extra};
}

/* Punkte, die ein Wurf in einem Feld bringt */
function scoreRoll(dice, cat, kniffelAsFull) {
  const count = [0,0,0,0,0,0,0];
  dice.forEach(d => count[d]++);
  const sum = dice.reduce((a, b) => a + b, 0);
  const most = Math.max(...count);
  const run = n => { let r = 0; for (let f = 1; f <= 6; f++) { r = count[f] ? r + 1 : 0; if (r >= n) return true; } return false; };
  switch (cat.id) {
    case 'kind3': return most >= 3 ? sum : 0;
    case 'kind4': return most >= 4 ? sum : 0;
    case 'full': return (count.includes(3) && count.includes(2)) || (kniffelAsFull && most === 5) ? 25 : 0;
    case 'small': return run(4) ? 30 : 0;
    case 'large': return run(5) ? 40 : 0;
    case 'kniffel': return most === 5 ? 50 : 0;
    case 'chance': return sum;
    default: return count[cat.face] * cat.face;
  }
}

/* ---------- Speicher ---------- */
const KEY = 'kniffelblock.v1';
// history ist der lokale Zwischenstand der Server-Bestenliste, queue wartet noch auf die Übertragung
const defaults = () => ({game:null, settings:{theme:'auto', bonusKniffel:0, kniffelFull:false, wake:true}, history:[], names:[], queue:null, sent:null, code:''});
let db = defaults();
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  if (saved && typeof saved === 'object') db = {...db, ...saved, settings:{...db.settings, ...saved.settings}};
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
  const headers = db.code ? {'X-Code': encodeURIComponent(db.code)} : {};
  if (body) headers['Content-Type'] = 'application/json';
  let res, data;
  try {
    res = await fetch('api.php', {method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
      cache:'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined});
  } catch (e) { throw {state:'offline'}; }
  try { data = await res.json(); } catch (e) { throw {state:'nophp'}; }
  if (res.ok && data.ok) return data;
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
        catch (e) { if (e.status !== 400) throw e; }   // kaputten Eintrag verwerfen, sonst blockiert er alles
        if (JSON.stringify(db.queue[id]) === sent) delete db.queue[id];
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
};
const icon = n => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;

/* ---------- Spielzustand ---------- */
let undoStack = [];
let fresh = null;              // zuletzt geschriebenes Feld (für die Schreib-Animation)
let announcedEnd = null;
const G = () => db.game;
const T = pid => totals(G(), pid, db.settings.bonusKniffel);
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
  if (!undoStack.length) return;
  db.game = JSON.parse(undoStack.pop());
  fresh = null;
  if (!isOver()) announcedEnd = null;
  syncHistory(); save(); render(); toast('Zurückgenommen');
}
function setScore(pid, cid, value) {
  fresh = value === null ? null : pid + ':' + cid;
  mutate(g => {
    if (value === null) delete g.scores[pid][cid];
    else g.scores[pid][cid] = value;
    if (cid === 'kniffel' && value !== 50) g.extra[pid] = 0;
  });
  if (navigator.vibrate) navigator.vibrate(12);
}
function syncHistory() {
  if (!G()) return;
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
      kniffel: (G().scores[p.id].kniffel === 50 ? 1 : 0) + (G().extra[p.id] || 0)}))};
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
function newGame(players, starter) {
  db.game = {id: uid(), starter, players, extra:{}, scores: Object.fromEntries(players.map(p => [p.id, {}]))};
  undoStack = []; fresh = null; announcedEnd = null;
  db.names = [...new Set([...players.map(p => p.name), ...db.names])].slice(0, 16);
  save(); render();
}

/* ---------- Block zeichnen ---------- */
const compact = matchMedia('(orientation: landscape) and (max-height: 520px)');
const STRIKE = '<path d="M4 27 C 18 24, 34 16, 56 5"/>';
function cellHTML(p, c, now) {
  const v = G().scores[p.id][c.id];
  const isFresh = fresh === p.id + ':' + c.id;
  let inner = '', say = 'leer';
  if (v === 0) { inner = `<svg class="strike${isFresh ? ' fresh' : ''}" viewBox="0 0 60 32" aria-hidden="true">${STRIKE}</svg>`; say = 'gestrichen'; }
  else if (v !== undefined) { inner = `<span class="v${isFresh ? ' fresh' : ''}">${v}</span>`; say = v + ' Punkte'; }
  return `<td class="${now ? 'now' : ''}"><button class="cell" data-act="cell" data-p="${p.id}" data-c="${c.id}" aria-label="${esc(p.name)}, ${c.name}: ${say}">${inner}</button></td>`;
}

function render() {
  const g = G();
  document.body.classList.toggle('empty', !g);
  $('#undo').disabled = $('#undo2').disabled = !undoStack.length;
  if (!g) { $('#block').innerHTML = $('#block2').innerHTML = ''; $('#turn').textContent = ''; return; }

  const over = isOver(), cur = over ? null : currentPlayer();
  const now = p => !!cur && p.id === cur.id && g.players.length > 1;
  const tot = Object.fromEntries(g.players.map(p => [p.id, T(p.id)]));
  const best = Math.max(...g.players.map(p => tot[p.id].total));
  const sheet = $('.sheet'), scroll = [sheet.scrollLeft, sheet.scrollTop];
  const focused = document.activeElement && document.activeElement.dataset.act === 'cell'
    ? `[data-p="${document.activeElement.dataset.p}"][data-c="${document.activeElement.dataset.c}"]` : null;
  const split = compact.matches && g.players.length <= 4;
  sheet.classList.toggle('split', split);

  const row = (label, cells, cls = '') => `<tr class="${cls}"><th scope="row">${label}</th>${cells}</tr>`;
  const lab = (ico, name, hint = '') => `<span class="lbl"><span class="ico">${ico}</span>${name}${hint ? `<span class="hint">${hint}</span>` : ''}</span>`;
  const sums = fn => g.players.map(p => `<td class="${now(p) ? 'now' : ''}">${fn(tot[p.id], p)}</td>`).join('');
  const num = v => `<div class="calc">${v}</div>`;
  const catRow = (c, ico) => row(lab(ico, c.name, c.hint), g.players.map(p => cellHTML(p, c, now(p))).join(''));

  const upper = UPPER.map(c => catRow(c, miniDie(c.face))).join('')
    + row(lab('', 'Summe oben'), sums(t => num(t.upper)), 'sum')
    + row(lab('', 'Bonus', 'ab 63: +35'), sums(t => {
      if (t.bonus) return num('+35');
      if (t.upperDone || !t.reachable) return `<div class="calc need">kein Bonus</div>`;
      const d = t.par > 0 ? '+' + t.par : t.par < 0 ? '−' + -t.par : '';
      return `<div class="calc need" title="Es fehlen ${BONUS_AT - t.upper} Punkte">noch ${BONUS_AT - t.upper}${d ? `<i class="${t.par < 0 ? 'behind' : ''}">${d}</i>` : ''}</div>`;
    }), 'sum split');
  let lower = LOWER.map(c => catRow(c, c.ico)).join('');
  if (db.settings.bonusKniffel) {
    lower += row(lab('+', '5er-Bonus', 'je ' + db.settings.bonusKniffel), g.players.map(p =>
      `<td class="${now(p) ? 'now' : ''}"><button class="cell" data-act="extra" data-p="${p.id}" aria-label="${esc(p.name)}, Bonus-Fünferpasch">${tot[p.id].extra || ''}</button></td>`).join(''));
  }
  const lowerSum = row(lab('', 'Summe unten'), sums(t => num(t.lower + t.extra)), 'sum');

  const RING = '<svg class="ring" viewBox="0 0 90 44" preserveAspectRatio="none" aria-hidden="true"><path d="M52 4C20 0 4 12 5 23s20 18 43 17 38-9 37-20S68 3 38 6"/></svg>';
  const foot = row(lab('', 'Endsumme'), sums(t => `<div class="calc">${t.total}${over && t.total === best ? RING : ''}</div>`));

  const cols = `<colgroup><col class="lab">${g.players.map(() => '<col class="ply">').join('')}</colgroup>`;
  const head = corner => `<thead><tr><th class="corner" scope="col">${corner}</th>${g.players.map(p =>
    `<th scope="col" class="${now(p) ? 'now' : ''}"><button class="name" data-act="players">${esc(p.name)}</button></th>`).join('')}</tr></thead>`;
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
  const extra = db.settings.bonusKniffel ? 1 : 0;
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
function openDialog(kind, title, html, onClick) {
  keyHandler = null;
  dlg.innerHTML = `<div class="dlg ${kind}"><div class="dlg-head"><h2>${title}</h2><button class="iconbtn" data-close aria-label="Schließen">${icon('close')}</button></div>${html}</div>`;
  dlg.onclick = e => {
    if (e.target === dlg || e.target.closest('[data-close]')) return closeDialog();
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

function confirmDialog(title, text, yes, fn) {
  openDialog('confirm', title, `<p>${text}</p><div class="pair"><button class="btn line" data-close>Abbrechen</button><button class="btn solid" data-yes>${yes}</button></div>`,
    b => { if (b.hasAttribute('data-yes')) { closeDialog(); fn(); } });
}

/* Ein Feld ausfüllen */
function cellDialog(pid, cid) {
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
  const has = G().scores[pid].kniffel === 50, n = G().extra[pid] || 0;
  openDialog('entry', `<span>${esc(playerName(pid))}</span>Bonus-Fünferpasch`,
    has ? `<p>Bisher ${n}. Jeder weitere Fünferpasch zählt ${db.settings.bonusKniffel} Punkte extra.</p>
           <div class="pair"><button class="btn line" data-d="-1" ${n ? '' : 'disabled'}>Einen entfernen</button><button class="btn solid" data-d="1">Einen dazu</button></div>`
        : '<p>Den Bonus gibt es erst, wenn im Feld Fünferpasch 50 Punkte stehen.</p>',
    b => { if (b.dataset.d) { closeDialog(); mutate(g => g.extra[pid] = Math.max(0, n + Number(b.dataset.d))); } });
}

/* Würfel antippen, Feld aussuchen */
function diceDialog() {
  if (!G()) return;
  if (isOver()) return toast('Alle Felder sind voll');
  let pid = currentPlayer().id, dice = [];
  const draw = () => {
    const open = CATS.filter(c => G().scores[pid][c.id] === undefined);
    let list = '<p class="subhead">Tippe alle fünf Würfel an, dann siehst du, was sie in jedem freien Feld bringen.</p>';
    if (dice.length === 5) {
      const scored = open.map(c => ({c, v: scoreRoll(dice, c, db.settings.kniffelFull)}));
      const btn = ({c, v}) => `<button class="choice${v ? '' : ' zero'}" data-c="${c.id}" data-v="${v}">${c.name}<b>${v || '—'}</b></button>`;
      const good = scored.filter(x => x.v).sort((a, b) => b.v - a.v), zero = scored.filter(x => !x.v);
      list = '';
      if (db.settings.bonusKniffel && new Set(dice).size === 1 && G().scores[pid].kniffel === 50)
        list += `<button class="btn solid wide" data-bonus>Bonus-Fünferpasch +${db.settings.bonusKniffel} gutschreiben</button>`;
      if (good.length) list += `<p class="subhead">Eintragen</p><div class="choices">${good.map(btn).join('')}</div>`;
      if (zero.length) list += `<p class="subhead">Streichen</p><div class="choices">${zero.map(btn).join('')}</div>`;
    }
    const who = G().players.length > 1 ? `<div class="who">${G().players.filter(p => filled(p.id) < CATS.length).map(p =>
      `<button data-who="${p.id}" aria-pressed="${p.id === pid}">${esc(p.name)}</button>`).join('')}</div>` : '';
    openDialog('roll', 'Was wurde gewürfelt?', `${who}
      <div class="tray">${[0,1,2,3,4].map(i => dice[i]
        ? `<button class="slot full" data-rm="${i}" aria-label="Würfel ${dice[i]} entfernen">${die(dice[i])}</button>`
        : '<span class="slot"></span>').join('')}</div>
      <div class="faces">${[1,2,3,4,5,6].map(n => `<button data-face="${n}" aria-label="${n} gewürfelt" ${dice.length === 5 ? 'disabled' : ''}>${die(n)}</button>`).join('')}</div>
      ${list}`, b => {
        if (b.dataset.face) dice.push(Number(b.dataset.face));
        else if (b.dataset.rm) dice.splice(Number(b.dataset.rm), 1);
        else if (b.dataset.who) pid = b.dataset.who;
        else if (b.hasAttribute('data-bonus')) { mutate(g => g.extra[pid] = (g.extra[pid] || 0) + 1); toast('Bonus notiert. Jetzt noch ein Feld wählen.'); dice = []; }
        else if (b.dataset.c) { closeDialog(); return setScore(pid, b.dataset.c, Number(b.dataset.v)); }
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
  // der alte Block bleibt, bis wirklich ein neues Spiel gestartet wird
  const running = G() && !isOver() && G().players.some(p => filled(p.id));
  running ? confirmDialog('Neues Spiel?', 'Beim Start wird der angefangene Block verworfen.', 'Weiter', () => playersDialog('new'))
          : playersDialog('new');
}
function rematch() {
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
    <button class="btn solid wide" data-again>Revanche</button>
    <div class="pair"><button class="btn line" data-share>Ergebnis teilen</button><button class="btn line" data-close>Block ansehen</button></div>`,
    b => { if (b.hasAttribute('data-again')) rematch(); if (b.hasAttribute('data-share')) share(); });
  dlg.querySelector('[data-again]').focus();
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

function statsDialog(synced) {
  const by = new Map();
  db.history.forEach(h => {
    const top = Math.max(...h.players.map(p => p.total));
    h.players.forEach(p => {
      const s = by.get(p.name) || {games:0, wins:0, best:0, sum:0, kniffel:0};
      s.games++; s.sum += p.total; s.kniffel += p.kniffel; s.best = Math.max(s.best, p.total);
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
        `<tr><td>${esc(n)}</td><td>${s.best}</td><td>${Math.round(s.sum / s.games)}</td><td>${s.wins}</td><td>${s.games}</td><td>${s.kniffel}</td></tr>`).join('')}</tbody></table>`
    : '<p>Noch leer. Jedes zu Ende gespielte Spiel landet hier.</p>';
  const codeForm = server.state === 'code'
    ? `<ul class="plist"><li><input id="code" type="password" placeholder="Familien-Code" aria-label="Familien-Code" autocomplete="current-password" enterkeyhint="done"></li></ul>
       <button class="btn solid wide" data-code>Code speichern</button>` : '';
  const wipeBtn = server.state === 'ok' && server.canWipe && rows.length
    ? '<button class="btn quiet wide" data-wipe>Bestenliste löschen</button>' : '';
  const y = dlg.scrollTop, typed = dlg.querySelector('#code')?.value;
  openDialog('stats', 'Bestenliste', `${table}<p class="typed-note" role="status">${status}</p>${codeForm}${wipeBtn}`, b => {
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
  const seg = (key, opts) => `<span class="seg">${opts.map(([v, l]) => `<button data-set="${key}" data-val='${JSON.stringify(v)}' aria-pressed="${s[key] === v}">${l}</button>`).join('')}</span>`;
  const onoff = key => seg(key, [[false, 'Aus'], [true, 'An']]);
  openDialog('settings', 'Menü', `<div class="menu">
    <button data-go="new">Neues Spiel</button>
    ${G() ? '<button data-go="players">Mitspieler ändern</button><button data-go="share">Zwischenstand teilen</button>' : ''}
    ${G() && isOver() ? '<button data-go="again">Revanche</button>' : ''}
    <button data-go="stats">Bestenliste</button>
    ${document.documentElement.requestFullscreen ? '<button data-go="full">Vollbild an/aus</button>' : ''}
    <div class="set">Aussehen ${seg('theme', [['auto','Auto'],['light','Hell'],['dark','Dunkel']])}</div>
    <div class="set">Bonus je weiterem Fünferpasch ${seg('bonusKniffel', [[0,'Aus'],[50,'50'],[100,'100']])}</div>
    <div class="set">Fünferpasch zählt als Full House ${onoff('kniffelFull')}</div>
    ${'wakeLock' in navigator ? `<div class="set">Bildschirm anlassen ${onoff('wake')}</div>` : ''}
  </div>`, b => {
    if (b.dataset.set) {
      s[b.dataset.set] = JSON.parse(b.dataset.val);
      syncHistory(); save(); applyTheme(); wake(); render();
      const y = dlg.scrollTop; menuDialog(); dlg.scrollTop = y;
      return;
    }
    const go = b.dataset.go;
    if (!go) return;
    closeDialog();
    if (go === 'new') startNew();
    if (go === 'players') playersDialog('edit');
    if (go === 'share') share();
    if (go === 'again') rematch();
    if (go === 'stats') statsDialog();
    if (go === 'full') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
  });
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
document.addEventListener('visibilitychange', wake);
document.addEventListener('pointerdown', wake, {once:true});

const actions = {
  cell: b => cellDialog(b.dataset.p, b.dataset.c),
  extra: b => extraDialog(b.dataset.p),
  players: () => playersDialog('edit'),
  menu: menuDialog, undo, dice: diceDialog, rank: () => isOver() ? finalDialog() : rankDialog(),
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
window.addEventListener('storage', e => { if (e.key === KEY && e.newValue) { db = JSON.parse(e.newValue); undoStack = []; applyTheme(); render(); } });

document.querySelectorAll('[data-icon]').forEach(el => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)));
applyTheme();
fresh = null;
render();
if (G() && isOver()) announcedEnd = G().id;
if (!G()) playersDialog('new');
wake();
sync();

if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol))
  navigator.serviceWorker.register('sw.js').catch(() => {});
})();
