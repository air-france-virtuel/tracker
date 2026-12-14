'use strict';
// Synchro avec BeyondATC : le tracker lit le journal de BeyondATC (Player.log) pendant le vol.
// Quand le contrôle donne le roulage (« taxi to holding point R1, runway 26R, via G4, G, GE6, E, RP11, R »
// ou « taxi to Stand 30 via M, F, A2, cross runway 16R »), Max trace ce chemin sur la carte de roulage.
// Le fichier est seulement lu, jamais modifié.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

const LOG = path.join(os.homedir(), 'AppData', 'LocalLow', 'Skirmish Mode Games, Inc', 'BeyondATC', 'Player.log');

// Une ligne « [Instruction] … » du contrôleur → instruction de roulage, sinon null.
// On ne garde que la phrase du contrôleur (« LFV 2211, taxi to … »), pas le collationnement du pilote (« Taxi to …, LFV 2211. »).
function parseLine(line) {
  const m = /^\[Instruction\]\s*(.+?),\s*taxi to\s+(.+?)\.?\s*$/i.exec(String(line || '').trim());
  if (!m) return null;
  const callsign = m[1].trim();
  if (/\b(taxi|runway|via)\b/i.test(callsign)) return null; // collationnement
  let rest = m[2];
  const out = { callsign, kind: 'dep', rwy: '', holding: '', stand: '', gate: false, via: [], crossings: [], holdShort: [] };
  // arrivée : « Stand 30 », « gate K45 », « gate K 45 », « parking stand F23 », « parking position 12 »,
  // « terminal 2, gate F23 », ou sans numéro : « your gate », « the gate », « the ramp », « the apron », « parking »
  const st = /^(?:(?:the\s+)?terminal\s+\w+\s*,?\s*)?(?:parking\s+)?(stand|gate|position|parking)\s+([A-Z]{0,2}\s?\d{1,3}[A-Z]?|[A-Z]\d*)\b\s*(?:,\s*)?(?:via\s+)?(.*)$/i.exec(rest);
  const noNum = !st && /^(?:(?:your|the)\s+)?(?:gate|stand|parking|ramp|apron)\b\s*(?:,\s*)?(?:via\s+)?(.*)$/i.exec(rest);
  if (st) {
    out.kind = 'arr'; out.stand = st[2].toUpperCase().replace(/\s+/g, ''); out.gate = /gate/i.test(st[1]); rest = st[3];
  } else if (noNum) {
    out.kind = 'arr'; out.gate = /gate/i.test(rest); rest = noNum[1];
  } else {
    rest = rest.replace(/^holding point\s+(?=runway\b)/i, ''); // « holding point runway 26R » (ATC Les Ailes Tricolores)
    const hp = /^holding point\s+([A-Z0-9]+)\s*,\s*/i.exec(rest);
    if (hp) { out.holding = hp[1].toUpperCase(); rest = rest.slice(hp[0].length); }
    const rw = /^runway\s+(\d{1,2}[LRC]?)\s*,?\s*(?:via\s+)?/i.exec(rest);
    if (!rw) return null; // « taxi to … » sans piste ni parking : pas une instruction de roulage complète
    out.rwy = rw[1].toUpperCase(); if (/^\d[LRC]?$/.test(out.rwy)) out.rwy = '0' + out.rwy;
    rest = rest.slice(rw[0].length);
  }
  for (const part of rest.split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean)) {
    let r;
    if ((r = /^cross(?:ing)?\s+runway\s+(\S+)/i.exec(part))) out.crossings.push(r[1].toUpperCase());
    else if ((r = /^hold short(?: of)?(?: runway)?\s+(\S+)/i.exec(part))) out.holdShort.push(r[1].toUpperCase());
    else if (/^[A-Z]{1,3}\d{0,3}$/i.test(part) || /^[A-Z]{2,12}[ -]+\d{1,3}[A-Z]?$/i.test(part)) {
      out.via.push(part.toUpperCase().replace(/\s+/g, ' '));
    }
    // le reste (« expect … », phrases libres) est ignoré
  }
  if (!out.via.length && !out.stand && out.kind !== 'arr' && !out.rwy) return null;
  return out;
}

// Demande de repoussage du pilote (« LFV 2211, Gate U16, request pushback and engine start. ») ou accord du sol
// (« …, pushback and engine start approved. Face north. ») → { gate, approved }, sinon null
function parsePush(line) {
  const m = /^\[Instruction\]\s*(.+)$/.exec(String(line || '').trim());
  if (!m) return null;
  const t = m[1];
  const req = /\brequest push(?:back)?\b/i.test(t), ok = /\bpush(?:back)?(?: and (?:engine )?start)? approved\b/i.test(t);
  if (!req && !ok) return null;
  const g = /\b(?:gate|stand)\s+([A-Z0-9]+)/i.exec(t);
  return { gate: g ? g[1].toUpperCase() : '', approved: ok };
}

// Code transpondeur donné par le contrôle (« …, squawk 4521. », « squawk four five two one »), ou collationné → « 4521 », sinon null.
// On ignore « squawk ident », « squawk VFR » et les codes d'urgence (7500, 7600, 7700).
const DIG = { zero: '0', one: '1', two: '2', three: '3', tree: '3', four: '4', fower: '4', five: '5', fife: '5', six: '6', seven: '7' };
function parseSquawk(line) {
  const m = /^\[Instruction\]\s*(.+)$/.exec(String(line || '').trim());
  if (!m) return null;
  const sq = /\bsquawk(?:ing)?\s+((?:[0-7]\s*){4}|(?:(?:zero|one|two|three|tree|four|fower|five|fife|six|seven)[\s-]*){4})(?![\d\w])/i.exec(m[1]);
  if (!sq) return null;
  const code = /\d/.test(sq[1]) ? sq[1].replace(/\s/g, '') : sq[1].toLowerCase().split(/[\s-]+/).filter(Boolean).map((w) => DIG[w]).join('');
  if (!/^[0-7]{4}$/.test(code) || /^(7500|7600|7700)$/.test(code)) return null;
  return code;
}

// Clairance de départ du contrôle (« LFV 2211, cleared to GCTS via NIRE1B departure, … ») → SID, sinon null.
// Le collationnement (« Cleared to GCTS via NIRE1B, … ») compte aussi : c'est la même SID.
function parseClearance(line) {
  const m = /^\[Instruction\]\s*(.+)$/.exec(String(line || '').trim());
  if (!m || !/\bcleared to\b/i.test(m[1])) return null;
  const v = /\bvia\s+(?:the\s+)?([A-Z]{2,5}\s?\d[A-Z]?)\b(?:\s+(?:departure|dep)\b)?/i.exec(m[1]);
  if (!v || /^(radar|vectors?|flight)/i.test(v[1])) return null;
  return { sid: v[1].replace(/\s/g, '').toUpperCase() };
}

// Dernière instruction de roulage d'un texte (journal entier ou morceau)
function lastTaxi(text) {
  let last = null;
  for (const l of String(text || '').split(/\r?\n/)) { const t = parseLine(l); if (t) last = t; }
  return last;
}

class BeyondAtc extends EventEmitter {
  constructor(file) { super(); this.file = file || LOG; this.pos = 0; this.timer = null; this.rest = ''; this.last = null; }
  exists() { try { return fs.statSync(this.file).isFile(); } catch (e) { return false; } }
  start() {
    if (this.timer) return;
    // au démarrage : on mémorise la dernière instruction déjà donnée (sans l'annoncer) et on lit la suite
    try { const st = fs.statSync(this.file); this.pos = st.size; this.last = lastTaxi(this.readRange(Math.max(0, st.size - 400000), st.size)); } catch (e) { this.pos = 0; }
    this.timer = setInterval(() => this.poll(), 1500);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  readRange(a, b) {
    if (b <= a) return '';
    const fd = fs.openSync(this.file, 'r');
    try { const buf = Buffer.alloc(b - a); fs.readSync(fd, buf, 0, b - a, a); return buf.toString('utf8'); } finally { fs.closeSync(fd); }
  }
  poll() {
    let st; try { st = fs.statSync(this.file); } catch (e) { return; }
    if (st.size < this.pos) { this.pos = 0; this.rest = ''; } // BeyondATC relancé : nouveau journal
    if (st.size === this.pos) return;
    let chunk = '';
    try { chunk = this.readRange(this.pos, Math.min(st.size, this.pos + 2000000)); } catch (e) { return; }
    this.pos += Buffer.byteLength(chunk, 'utf8');
    const lines = (this.rest + chunk).split(/\r?\n/);
    this.rest = lines.pop();
    for (const l of lines) {
      if (/^\[Instruction\]/.test(l)) { this.emit('line', l.trim()); const pu = parsePush(l); if (pu) this.emit('push', pu); const sq = parseSquawk(l); if (sq) this.emit('squawk', sq); const cl = parseClearance(l); if (cl) this.emit('clearance', cl); }
      const t = parseLine(l);
      if (t) { t.at = Date.now(); this.last = t; this.emit('taxi', t); }
    }
  }
}

// ATC Les Ailes Tricolores : il écrit ses roulages dans ce fichier, au même format que BeyondATC
const LAT_ATC_LOG = path.join(os.homedir(), 'AppData', 'Local', 'LesAilesTricolores', 'atc-instructions.log');
module.exports = { BeyondAtc, parseLine, parsePush, parseSquawk, parseClearance, lastTaxi, LOG, LAT_ATC_LOG };
