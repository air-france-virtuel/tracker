'use strict';
// MCDU du Fenix A320 : Max entre la météo d'arrivée (QNH, température, vent magnétique) dans la page PERF APPR,
// seulement après l'accord du pilote. Le Fenix a un service local (127.0.0.1:8083, GraphQL) qui donne l'écran
// des MCDU et permet d'appuyer sur leurs touches (comme MSFS Blind Assist).
// Sécurités : rien si le scratchpad n'est pas vide (le pilote tape) ; chaque étape est vérifiée sur l'écran ;
// la ligne est trouvée par son titre (« QNH », « TEMP », « WIND ») et non par sa position ; au moindre doute, Max s'arrête.

const HTTP_URL = 'http://127.0.0.1:8083/graphql';
const WS_URL = 'ws://127.0.0.1:8083/graphql';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Écran XML du Fenix → { title, lines[12], scratchpad }. Les minuscules sont des codes de couleur / taille.
function decode(s) {
  return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/[acgmwysl]/g, '').replace(/#/g, '□');
}
function parseScreen(xml) {
  const x = String(xml || '');
  const tag = (t) => { const m = new RegExp('<' + t + '>([\\s\\S]*?)</' + t + '>').exec(x); return m ? decode(m[1]) : ''; };
  const lines = [...x.matchAll(/<line>([\s\S]*?)<\/line>/g)].map((m) => decode(m[1]));
  while (lines.length < 12) lines.push('');
  return { title: tag('title').trim(), lines: lines.slice(0, 12), scratchpad: tag('scratchpad').trim() };
}
// Ligne (1 à 6) dont le titre de gauche correspond (sur un écran de 24 caractères)
function rowOf(scr, re) {
  for (let i = 0; i < 6; i++) if (re.test((scr.lines[i * 2] || '').slice(0, 13))) return i + 1;
  return 0;
}
const KEY = (c) => (/[A-Z0-9]/.test(c) ? c : { '.': 'DOT', '/': 'SLASH', '-': 'MINUS', ' ': 'SPACE' }[c] || null);

// Valeurs à entrer : { qnh: 1018, temp: 18, wind: '050/12' } (vent magnétique)
function apprValues(wx, magVar) {
  const v = {};
  if (wx.qnh >= 900 && wx.qnh <= 1100) v.qnh = String(Math.round(wx.qnh));
  if (wx.temp != null && wx.temp > -60 && wx.temp < 60) v.temp = String(Math.round(wx.temp));
  if (wx.windDir != null && wx.windKt != null) {
    const mag = ((Math.round(wx.windDir - (magVar || 0)) % 360) + 360) % 360 || 360;
    v.wind = String(mag).padStart(3, '0') + '/' + String(Math.round(wx.windKt)).padStart(2, '0');
  }
  return v;
}

class FenixMcdu {
  constructor(opts) {
    this.o = Object.assign({ side: 1, http: (u, init) => fetch(u, init), WebSocket: globalThis.WebSocket, keyMs: 60, waitMs: 2500 }, opts || {});
    this.screen = null; this.waiters = [];
  }
  open() {
    return new Promise((resolve, reject) => {
      const WS = this.o.WebSocket; if (!WS) return reject(new Error('WebSocket indisponible'));
      let ws; try { ws = new WS(WS_URL, 'graphql-transport-ws'); } catch (e) { return reject(e); }
      this.ws = ws;
      const t = setTimeout(() => { try { ws.close(); } catch (e) { /* rien */ } reject(new Error('Service du Fenix injoignable')); }, 4000);
      ws.onopen = () => ws.send(JSON.stringify({ type: 'connection_init' }));
      ws.onerror = () => { clearTimeout(t); reject(new Error('Service du Fenix injoignable')); };
      ws.onmessage = (ev) => {
        let m; try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch (e) { return; }
        if (m.type === 'connection_ack') {
          ws.send(JSON.stringify({ id: '1', type: 'subscribe', payload: { query: 'subscription ($names: [String!]!) { dataRefs(names: $names) { name value } }', variables: { names: ['aircraft.mcdu' + this.o.side + '.display'] } } }));
        } else if (m.type === 'next') {
          const d = m.payload && m.payload.data && m.payload.data.dataRefs;
          if (d && d.value) {
            this.screen = parseScreen(d.value); this.screenAt = Date.now();
            this.waiters.splice(0).forEach((w) => w());
            clearTimeout(t); resolve(this.screen);
          }
        }
      };
    });
  }
  close() { try { this.ws && this.ws.close(); } catch (e) { /* rien */ } this.ws = null; }
  // attend un écran qui vérifie « ok » (relu à chaque mise à jour)
  async until(ok, ms) {
    const end = Date.now() + (ms || this.o.waitMs);
    while (Date.now() < end) {
      if (this.screen && ok(this.screen)) return true;
      await new Promise((r) => { this.waiters.push(r); setTimeout(r, 150); });
    }
    return !!(this.screen && ok(this.screen));
  }
  async write(name, value) {
    const body = JSON.stringify({ query: 'mutation ($keyName: String!, $value: Int!) { dataRef { writeInt(name: $keyName, value: $value) __typename } }', variables: { keyName: name, value } });
    const r = await this.o.http(HTTP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (r && r.ok === false) throw new Error('HTTP ' + r.status);
  }
  async press(key) {
    const name = 'system.switches.S_CDU' + this.o.side + '_KEY_' + key;
    await this.write(name, 1); await sleep(this.o.keyMs); await this.write(name, 0); await sleep(this.o.keyMs);
  }
  async type(text) { for (const c of String(text)) { const k = KEY(c); if (k) await this.press(k); } }

  // Page PERF APPR, puis QNH, TEMP, vent. Renvoie { ok, done:[…], failed:[…], reason }
  async enterAppr(v) {
    const done = [], failed = [];
    try {
      await this.open();
      if (this.screen.scratchpad) return { ok: false, done, failed, reason: 'le MCDU est en cours d’utilisation (scratchpad pas vide)' };
      await this.press('PERF');
      await this.until((s) => /CRZ|DES|APPR|CLB|TAKE|GO AROUND|DONE/.test(s.title), 2500);
      for (let i = 0; i < 5 && !/APPR/.test(this.screen.title); i++) {
        const before = this.screen.title;
        if (!/NEXT/.test(this.screen.lines[10] + this.screen.lines[11])) break; // pas de « NEXT PHASE » : on ne cherche pas plus loin
        await this.press('LSK6R');
        await this.until((s) => s.title !== before, 2500);
      }
      if (!/APPR/.test(this.screen.title)) return { ok: false, done, failed, reason: 'je ne trouve pas la page PERF APPR' };
      const items = [['QNH', /QNH/, v.qnh], ['température', /TEMP/, v.temp], ['vent', /WIND/, v.wind]];
      for (const [label, re, val] of items) {
        if (!val) continue;
        const row = rowOf(this.screen, re);
        if (!row) { failed.push(label); continue; }
        if (this.screen.scratchpad) { failed.push(label); break; }
        await this.type(val);
        if (!(await this.until((s) => s.scratchpad.replace(/\s/g, '') === val, 2500))) { failed.push(label); await this.press('CLR'); continue; }
        await this.press('LSK' + row + 'L');
        const ok = await this.until((s) => !s.scratchpad, 2500);
        if (!ok) { failed.push(label); for (let k = 0; k < 2 && this.screen.scratchpad; k++) await this.press('CLR'); continue; } // message d'erreur : effacé
        done.push(label);
      }
      return { ok: done.length > 0 && !failed.length, done, failed, page: true };
    } catch (e) {
      return { ok: false, done, failed, reason: (e && e.message) || String(e) };
    } finally { this.close(); }
  }

  // TOD calculé par le Fenix : pseudo-point « (T/D) » de la page F-PLN (MCDU de droite, côté copilote).
  // Renvoie { ok, found, hhmm: minutes depuis 0 h UTC } ; found:false si le F-PLN n'a plus de (T/D) (TOD passé)
  async readTod() {
    try {
      await this.open();
      if (this.screen.scratchpad) return { ok: false, reason: 'MCDU en cours d’utilisation' };
      await this.press('FPLN');
      await this.until((s) => /FROM|F-PLN|TMPY/.test(s.title + s.lines.join(' ')), 2500);
      const seen = new Set();
      let keys = SCROLL.slice();
      for (let i = 0; i < 30; i++) {
        const td = findTod(this.screen);
        if (td != null) { await this.press('FPLN'); return { ok: true, found: true, hhmm: td }; }
        const sig = this.screen.lines.join('|');
        if (seen.has(sig) && i > 1) break; // fait le tour du plan de vol
        seen.add(sig);
        let moved = false;
        while (keys.length && !moved) {
          await this.press(keys[0]);
          moved = await this.until((s) => s.lines.join('|') !== sig, 1200);
          if (!moved) keys.shift(); // nom de touche inconnu : on essaie le suivant
        }
        if (!moved) return { ok: false, reason: 'je n’arrive pas à faire défiler le F-PLN' };
      }
      await this.press('FPLN');
      return { ok: true, found: false };
    } catch (e) {
      return { ok: false, reason: (e && e.message) || String(e) };
    } finally { this.close(); }
  }
}
const SCROLL = ['ARROW_UP', 'UP', 'SLEW_UP'];
// heure (minutes depuis 0 h UTC) écrite à côté de « (T/D) » sur l'écran F-PLN
function findTod(scr) {
  for (const l of scr.lines) {
    const m = /\(T\/D\)\D{0,14}?(\d{2}):?(\d{2})\b/.exec(l || '');
    if (m && +m[1] < 24 && +m[2] < 60) return +m[1] * 60 + +m[2];
  }
  return null;
}
// minutes avant le TOD, d'après l'heure UTC du simulateur (secondes depuis 0 h)
function todMinutes(hhmm, zuluSec) {
  let d = hhmm - zuluSec / 60;
  if (d < -720) d += 1440; else if (d > 720) d -= 1440;
  return d;
}

module.exports = { FenixMcdu, parseScreen, rowOf, apprValues, findTod, todMinutes };
