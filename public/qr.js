/*
 * QR-Code für den Einladungslink: Byte-Modus, Fehlerkorrektur L, Version 1 bis 10 (bis 271 Zeichen).
 *
 * Wesentliche Teile (Funktionsmuster, Format- und Versionsbits, Zickzack-Anordnung) beruhen auf der
 * "QR Code generator library", gekürzt und angepasst für den Würfelblock:
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */
const QR = (() => {
  'use strict';
  // je Version: [Datenwörter, Korrekturwörter je Block, Blöcke Gruppe 1, Wörter je Block, Blöcke Gruppe 2, Wörter je Block]
  const SPEC = [null, [19,7,1,19,0,0], [34,10,1,34,0,0], [55,15,1,55,0,0], [80,20,1,80,0,0], [108,26,1,108,0,0],
    [136,18,2,68,0,0], [156,20,2,78,0,0], [194,24,2,97,0,0], [232,30,2,116,0,0], [274,18,2,68,2,69]];
  const ALIGN = [null, [], [6,18], [6,22], [6,26], [6,30], [6,34], [6,22,38], [6,24,42], [6,26,46], [6,28,50]];

  // Rechnen im Körper GF(256) mit dem Polynom x^8+x^4+x^3+x^2+1
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;

  function generator(n) {
    let g = [1];
    for (let i = 0; i < n; i++) {
      const next = new Array(g.length + 1).fill(0);
      g.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); });
      g = next;
    }
    return g;
  }
  function remainder(data, n) {
    const g = generator(n), r = new Array(n).fill(0);
    for (const d of data) {
      const f = d ^ r.shift();
      r.push(0);
      if (f) for (let i = 0; i < n; i++) r[i] ^= mul(g[i + 1], f);
    }
    return r;
  }

  function codewords(bytes, version) {
    const [dataCw, ecLen, n1, len1, n2, len2] = SPEC[version];
    const bits = [];
    const put = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
    put(4, 4);                                   // Byte-Modus
    put(bytes.length, version < 10 ? 8 : 16);
    bytes.forEach(b => put(b, 8));
    put(0, Math.min(4, dataCw * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let pad = 0xec; data.length < dataCw; pad ^= 0xec ^ 0x11) data.push(pad);

    const blocks = [];
    let at = 0;
    for (let b = 0; b < n1 + n2; b++) {
      const size = b < n1 ? len1 : len2;
      const part = data.slice(at, at + size);
      at += size;
      blocks.push({part, ec: remainder(part, ecLen)});
    }
    const out = [];
    for (let i = 0; i < Math.max(len1, len2); i++) blocks.forEach(b => { if (i < b.part.length) out.push(b.part[i]); });
    for (let i = 0; i < ecLen; i++) blocks.forEach(b => out.push(b.ec[i]));
    return out;
  }

  function matrix(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    let version = 1;
    while (version <= 10 && bytes.length > SPEC[version][0] - (version < 10 ? 2 : 3)) version++;
    if (version > 10) return null;
    const size = 17 + 4 * version;
    const m = Array.from({length: size}, () => new Array(size).fill(0));
    const fn = Array.from({length: size}, () => new Array(size).fill(false));
    const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = dark ? 1 : 0; fn[y][x] = true; } };
    const bit = (v, i) => (v >>> i) & 1;

    function formatBits(mask) {
      const data = (1 << 3) | mask;                // Fehlerkorrektur L = 01
      let rem = data << 10;
      for (let i = 14; i >= 10; i--) if (bit(rem, i)) rem ^= 0x537 << (i - 10);
      const bits = ((data << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) set(8, i, bit(bits, i));
      set(8, 7, bit(bits, 6)); set(8, 8, bit(bits, 7)); set(7, 8, bit(bits, 8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(bits, i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(bits, i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(bits, i));
      set(8, size - 8, 1);                         // das feste dunkle Feld
    }

    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]])
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    const pos = ALIGN[version];
    pos.forEach((py, i) => pos.forEach((px, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(px + dx, py + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }));
    formatBits(0);
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const a = size - 11 + i % 3, b = Math.floor(i / 3);
        set(a, b, bit(bits, i)); set(b, a, bit(bits, i));
      }
    }

    // Daten im Zickzack von rechts unten einsetzen
    const stream = codewords(bytes, version);
    const bits = [];
    stream.forEach(c => { for (let i = 7; i >= 0; i--) bits.push((c >>> i) & 1); });
    let n = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
        const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
        if (!fn[y][x] && n < bits.length) m[y][x] = bits[n++];
      }
    }

    // Maske wählen: die mit den wenigsten Strafpunkten
    const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
      (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
    const masked = k => m.map((row, y) => row.map((v, x) => fn[y][x] ? v : v ^ (MASKS[k](x, y) ? 1 : 0)));
    const penalty = g => {
      let p = 0;
      const lines = [...g, ...g[0].map((_, x) => g.map(row => row[x]))];
      lines.forEach(line => {
        let run = 1;
        for (let i = 1; i <= size; i++) {
          if (i < size && line[i] === line[i - 1]) run++;
          else { if (run >= 5) p += run - 2; run = 1; }
        }
        const s = line.join('');
        for (const pat of ['10111010000', '00001011101']) for (let i = s.indexOf(pat); i >= 0; i = s.indexOf(pat, i + 1)) p += 40;
      });
      for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++)
        if (g[y][x] === g[y][x + 1] && g[y][x] === g[y + 1][x] && g[y][x] === g[y + 1][x + 1]) p += 3;
      const dark = g.reduce((a, row) => a + row.reduce((b, v) => b + v, 0), 0);
      return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
    };
    let best = 0, bestScore = Infinity, result = null;
    for (let k = 0; k < 8; k++) {
      const g = masked(k), s = penalty(g);
      if (s < bestScore) { best = k; bestScore = s; result = g; }
    }
    m.forEach((row, y) => row.forEach((_, x) => { m[y][x] = result[y][x]; }));
    formatBits(best);
    return m;
  }

  /** SVG mit weißem Rand (4 Felder), immer schwarz auf weiß, damit Handys es auch im dunklen Modus lesen */
  function svg(text, label) {
    const m = matrix(text);
    if (!m) return '';
    const edge = 4, n = m.length + 2 * edge;
    let d = '';
    m.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (!row[x]) continue;
        let w = 1;
        while (x + w < row.length && row[x + w]) w++;
        d += `M${x + edge} ${y + edge}h${w}v1h-${w}z`;
        x += w - 1;
      }
    });
    return `<svg viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" role="img" aria-label="${label || 'QR-Code'}"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  return {matrix, svg};
})();
if (typeof module !== 'undefined') module.exports = QR;
