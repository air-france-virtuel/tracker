'use strict';
// MCDU du Fenix : météo d'arrivée dans la page PERF APPR (faux service du Fenix)
const assert = require('assert');
const { FenixMcdu, parseScreen, rowOf, apprValues } = require('../src/mcdu');
const A = require('../src/approches');

// valeurs : vent magnétique (déclinaison ouest de 5° → +5), température négative
const wx = A.wxOf('LPMA 031900Z 04512KT 9999 FEW030 M02/M05 Q1018');
assert.strictEqual(wx.temp, -2);
assert.deepStrictEqual(apprValues(wx, -5), { qnh: '1018', temp: '-2', wind: '050/12' });
assert.deepStrictEqual(apprValues(A.wxOf('LPMA 031900Z VRB02KT CAVOK 18/12 Q1018'), 0), { qnh: '1018', temp: '18' });

// écran XML : codes de couleur retirés
const scr = parseScreen('<root><title>c APPR</title><line>wQNH</line><line>l1013</line><line>sTEMP</line><line>l15°</line><line>sMAG WIND</line><line>l___°/___</line><line></line><line></line><line></line><line></line><line>s                NEXT</line><line>                 PHASE></line><scratchpad></scratchpad></root>');
assert.strictEqual(scr.title, 'APPR'); assert.strictEqual(rowOf(scr, /WIND/), 3); assert.strictEqual(rowOf(scr, /QNH/), 1);

// faux Fenix : PERF → CRZ, NEXT PHASE → DES → APPR ; le scratchpad reçoit les touches, LSK1L-3L acceptent
function fakeFenix(opts) {
  const st = { title: 'CRZ', sp: '', rows: { 1: '1013', 2: '15', 3: '' }, keys: [], busy: (opts && opts.busy) || '' };
  const pages = ['CRZ', 'DES', 'APPR'];
  let ws;
  const xml = () => '<root><title>' + st.title + '</title>' + (st.title === 'APPR'
    ? '<line>QNH</line><line>' + st.rows[1] + '</line><line>TEMP</line><line>' + st.rows[2] + '</line><line>MAG WIND</line><line>' + st.rows[3] + '</line><line></line><line></line><line></line><line></line><line></line><line></line>'
    : '<line></line><line></line><line></line><line></line><line></line><line></line><line></line><line></line><line></line><line></line><line>             NEXT PHASE</line><line></line>') + '<scratchpad>' + (st.busy || st.sp) + '</scratchpad></root>';
  const push = () => ws && ws.onmessage({ data: JSON.stringify({ type: 'next', payload: { data: { dataRefs: { name: 'aircraft.mcdu1.display', value: xml() } } } }) });
  class WS { constructor() { ws = this; setImmediate(() => this.onopen()); } send(t) { const m = JSON.parse(t); if (m.type === 'connection_init') setImmediate(() => this.onmessage({ data: JSON.stringify({ type: 'connection_ack' }) })); if (m.type === 'subscribe') setImmediate(push); } close() {} }
  const http = async (u, init) => {
    const v = JSON.parse(init.body).variables; if (v.value !== 1) return { ok: true };
    const k = v.keyName.replace('system.switches.S_CDU1_KEY_', ''); st.keys.push(k);
    if (k === 'PERF') st.title = 'CRZ';
    else if (k === 'LSK6R' && st.title !== 'APPR') st.title = pages[pages.indexOf(st.title) + 1];
    else if (/^LSK[1-3]L$/.test(k)) { if (opts && opts.reject === k) st.sp = 'FORMAT ERROR'; else { st.rows[k[3]] = st.sp; st.sp = ''; } }
    else if (k === 'CLR') st.sp = '';
    else st.sp += { SLASH: '/', MINUS: '-', DOT: '.' }[k] || k;
    setImmediate(push);
    return { ok: true };
  };
  return { st, WS, http };
}
(async () => {
  let f = fakeFenix();
  let r = await new FenixMcdu({ WebSocket: f.WS, http: f.http, keyMs: 0, waitMs: 300 }).enterAppr({ qnh: '1018', temp: '-2', wind: '050/12' });
  assert.ok(r.ok, JSON.stringify(r)); assert.deepStrictEqual(r.done, ['QNH', 'température', 'vent']);
  assert.deepStrictEqual(f.st.rows, { 1: '1018', 2: '-2', 3: '050/12' });
  assert.deepStrictEqual(f.st.keys.slice(0, 3), ['PERF', 'LSK6R', 'LSK6R']);
  // le pilote tape dans le MCDU : Max ne touche à rien
  f = fakeFenix({ busy: 'KLAX' });
  r = await new FenixMcdu({ WebSocket: f.WS, http: f.http, keyMs: 0, waitMs: 300 }).enterAppr({ qnh: '1018' });
  assert.ok(!r.ok && /en cours d’utilisation/.test(r.reason)); assert.strictEqual(f.st.keys.length, 0);
  // valeur refusée par le MCDU : message effacé, la suite continue
  f = fakeFenix({ reject: 'LSK2L' });
  r = await new FenixMcdu({ WebSocket: f.WS, http: f.http, keyMs: 0, waitMs: 300 }).enterAppr({ qnh: '1018', temp: '-2', wind: '050/12' });
  assert.deepStrictEqual([r.done, r.failed], [['QNH', 'vent'], ['température']]);
  // service du Fenix absent
  class Dead { constructor() { setImmediate(() => this.onerror()); } close() {} }
  r = await new FenixMcdu({ WebSocket: Dead, http: f.http, keyMs: 0, waitMs: 300 }).enterAppr({ qnh: '1018' });
  assert.ok(!r.ok && /injoignable/.test(r.reason));
  console.log('MCDU DU FENIX : TOUS LES TESTS PASSENT');
})().catch((e) => { console.error(e); process.exit(1); });
