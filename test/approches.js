'use strict';
const assert = require('assert');
const A = require('../src/approches');
const procs = {
  approaches: [
    { type: 10, suffix: '', rwy: { r: '05', d: '' } },
    { type: 8, suffix: '', rwy: { r: '05', d: '' } },
    { type: 4, suffix: 'Z', rwy: { r: '23', d: '' } },
    { type: 10, suffix: '', rwy: { r: '23', d: '' } }
  ],
  arrivals: [
    { name: 'GALD1A', rwys: [{ r: '05', d: '' }], trans: [] },
    { name: 'GALD1B', rwys: [{ r: '23', d: '' }], trans: [] },
    { name: 'NIRE2A', rwys: [], trans: ['NIRET'] }
  ],
  ils: { '23': { freq: 109.9, course: 232.4 } }
};
const plan = { star: 'GALD1B', route_points: [{ ident: 'LPPT' }, { ident: 'GALDO' }, { ident: 'LPMA' }] };

// piste 05 sans ILS, beau temps : RNAV, STAR jumelle de celle du plan pour la 05, QNH
let a = A.advise({ procs, rwy: '05', metar: 'LPMA 031900Z 05012KT 9999 FEW030 18/12 Q1018', plan });
assert.strictEqual(a.approach.kind, 'RNAV');
assert.deepStrictEqual(a.others, ['VOR DME 05']);
assert.strictEqual(a.star.name, 'GALD1A'); assert.strictEqual(a.star.fromPlan, false);
assert.strictEqual(a.qnh, 1018);
let t = A.phrase(a, 'LPMA');
assert.ok(/^Piste 05 à LPMA : approche RNAV conseillée \(pas d’ILS sur cette piste\)\. STAR GALD1A\. QNH 1018\.$/.test(t), t);
assert.ok(/^Approche RNAV conseillée/.test(A.phrase(a, '', { body: true })));

// piste 23 : ILS Z avec fréquence et axe, STAR du plan
a = A.advise({ procs, rwy: '23', metar: 'LPMA 031900Z 23008KT 9999 SCT020 18/12 Q1017', plan });
t = A.phrase(a, 'LPMA');
assert.ok(/approche ILS Z conseillée, fréquence 109,90, axe 232\. STAR GALD1B \(celle de ton plan SimBrief\)\. QNH 1017\./.test(t), t);

// mauvais temps sur la 05 (sans ILS) : Max propose la 23 qui a un ILS, vent arrière faible
a = A.advise({ procs, rwy: '05', metar: 'LPMA 031900Z 08006KT 1200 BR OVC003 15/14 Q1012', plan });
assert.ok(a.low); assert.strictEqual(a.better, '23');
assert.ok(/la piste 23 a un ILS/.test(A.phrase(a, 'LPMA')));
// … mais pas si le vent arrière y est trop fort
a = A.advise({ procs, rwy: '05', metar: 'LPMA 031900Z 05020KT 1200 BR OVC003 15/14 Q1012', plan });
assert.strictEqual(a.better, null); assert.ok(/dégagement/.test(A.phrase(a, 'LPMA')));

// STAR par point d'entrée sur la route, QNH en pouces
a = A.advise({ procs, rwy: '05', metar: 'KXXX 031900Z 05005KT 10SM CLR 20/10 A2992', plan: { star: '', route_points: [{ ident: 'NIRET' }] } });
assert.strictEqual(a.qnh, 1013);
assert.strictEqual(a.star.name, 'NIRE2A');
// piste parallèle : « 05 » sert 05L, désignateur différent non
assert.ok(A.serves({ r: '05', d: '' }, '05L')); assert.ok(!A.serves({ r: '05', d: 'R' }, '05L'));
// sans données du simulateur : pas d'approche, mais QNH quand même
a = A.advise({ procs: null, rwy: '05', metar: 'LPMA 031900Z 05012KT 9999 Q1018', plan });
assert.strictEqual(a.approach, null); assert.strictEqual(A.phrase(a, 'LPMA'), 'Piste 05 à LPMA : QNH 1018.');
console.log('APPROCHES : TOUS LES TESTS PASSENT');

// Lecture des procédures dans le simulateur (faux SimConnect)
(async () => {
  const Module = require('module');
  const { EventEmitter } = require('events');
  const handle = new EventEmitter();
  const defs = [], reqs = [];
  handle.addToFacilityDefinition = (id, n) => defs.push([id, n]);
  handle.requestFacilityData = (def, id, icao, region, type) => {
    reqs.push([def, id, icao, region, type]);
    // tampon qui renvoie des valeurs dans l'ordre
    const rd = (vals) => { let i = 0; const nx = () => vals[i++]; return { readInt32: nx, readUint32: nx, readFloat32: nx, readFloat64: nx, readString8: nx }; };
    const rec = (type, vals, uid, parent) => handle.emit('facilityData', { userRequestId: id, type, uniqueRequestId: uid || 0, parentUniqueRequestId: parent || 0, data: rd(vals) });
    setImmediate(() => {
      if (def === 900) {
        rec(0, [32.7]);
        rec(1, [57.6, 5, 0, '', '', 23, 0, 'IMAD', 'LP']);
        rec(5, [10, 32, 5, 0, 'MA05F', 914.4]); rec(5, [4, 90, 23, 0, 'FI23', 0]);
        rec(10, ['NIRE1B'], 40); rec(12, [5, 0], 41, 40); rec(13, ['NIRET'], 42, 40);
        rec(11, ['GALD1A'], 50); rec(12, [5, 0], 51, 50); rec(13, ['GALDO'], 52, 50);
        rec(11, ['GALD1B'], 60); rec(12, [23, 0], 61, 60);
      } else if (def === 901) rec(19, [109900000, 232.4]);
      handle.emit('facilityDataEnd', { userRequestId: id });
    });
  };
  const fake = { open: async () => ({}), Protocol: {}, SimConnectDataType: {}, SimConnectPeriod: {}, SimConnectConstants: {}, RawBuffer: class {} };
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'node-simconnect' ? fake : orig.call(this, req, ...rest); };
  const { SimLink } = require('../src/sim');
  Module._load = orig;
  const s = new SimLink(); s.handle = handle;
  const p = await s.procedures('lpma');
  assert.deepStrictEqual(p.approaches, [{ type: 10, suffix: '', rwy: { r: '05', d: '' }, faf: 'MA05F', fafFt: 3000 }, { type: 4, suffix: 'Z', rwy: { r: '23', d: '' }, faf: 'FI23', fafFt: null }]);
  assert.deepStrictEqual(p.arrivals, [{ name: 'GALD1A', rwys: [{ r: '05', d: '' }], trans: ['GALDO'] }, { name: 'GALD1B', rwys: [{ r: '23', d: '' }], trans: [] }]);
  assert.deepStrictEqual(p.ils, { '23': { freq: 109.9, course: 232.4 } });
  assert.deepStrictEqual(p.rwyFt, { '05': 189, '23': 189 }); // altitude de la piste (57,6 m)
  assert.deepStrictEqual(A.advise({ procs: p, rwy: '23', metar: '' }).baro, { ft: 390, thrFt: 189, h: 200 }); // ILS : 189 + 200 → 390 ft
  assert.deepStrictEqual(A.baroFor('VOR', 1203), { ft: 1610, thrFt: 1203, h: 400 });
  assert.deepStrictEqual(p.departures, [{ name: 'NIRE1B', rwys: [{ r: '05', d: '' }], trans: ['NIRET'] }]);
  assert.deepStrictEqual(reqs[1].slice(2), ['IMAD', 'LP', 'V']);
  assert.strictEqual(await s.procedures('LPMA'), p); // gardé en mémoire
  assert.strictEqual(reqs.length, 2);
  s.handle = null; assert.strictEqual(await new SimLink().procedures('LPMA'), null); // pas de simulateur
  const t = A.phrase(A.advise({ procs: p, rwy: '23', metar: 'LPMA 031900Z 23008KT 9999 Q1017', plan: { star: 'GALD1A' } }), 'LPMA');
  assert.strictEqual(t, 'Piste 23 à LPMA : approche ILS Z conseillée, fréquence 109,90, axe 232. STAR GALD1B. QNH 1017.');
  console.log('APPROCHES (simulateur) : TOUS LES TESTS PASSENT');
})().catch((e) => { console.error(e); process.exit(1); });

// Départ : SID du plan si elle part de la piste, sinon celle qui sort par un point de la route
{
  const pd = { departures: [{ name: 'NIRE1B', rwys: [{ r: '05', d: '' }], trans: [] }, { name: 'NIRE1C', rwys: [{ r: '23', d: '' }], trans: [] }, { name: 'BAXO1C', rwys: [{ r: '23', d: '' }], trans: [] }] };
  const pl = { sid: 'NIRE1B', route_points: [{ ident: 'LPMA' }, { ident: 'NIRET' }, { ident: 'BAXOD' }] };
  let d = A.adviseDep({ procs: pd, rwy: '05', metar: 'LPMA 031900Z 05012KT 9999 Q1018', plan: pl });
  assert.strictEqual(A.phraseDep(d), 'SID NIRE1B (celle de ton plan SimBrief). QNH 1018.');
  d = A.adviseDep({ procs: pd, rwy: '23', metar: 'LPMA 031900Z 23012KT 9999 Q1018', plan: pl });
  assert.strictEqual(A.phraseDep(d), 'SID NIRE1C (ton plan SimBrief prévoyait la NIRE1B). QNH 1018.');
  d = A.adviseDep({ procs: null, rwy: '05', metar: '', plan: pl });
  assert.strictEqual(A.phraseDep(d), 'SID de ton plan SimBrief : NIRE1B.');
  const M = require('../renderer/askmax.js');
  const ctx = { plan: { origin: { icao: 'LPMA', rwy: '05' }, destination: { icao: 'GCTS', rwy: '07' }, sid: 'NIRE1B' }, pistes: { dep: { rwy: '05', source: 'vent', planRwy: '05', icao: 'LPMA' } }, phase: 0 };
  assert.ok(/SimBrief\. SID de ton plan SimBrief : NIRE1B\.$/.test(M.answer('quelle piste pour décoller ?', ctx).text));
  ctx.depAdv = { rwy: '05', body: 'SID NIRE1B (celle de ton plan SimBrief). QNH 1018.', adv: { sid: { name: 'NIRE1B' } } };
  assert.ok(/SimBrief\. SID NIRE1B \(celle de ton plan SimBrief\)\. QNH 1018\.$/.test(M.answer('quelle piste pour décoller ?', ctx).text));
  assert.strictEqual(M.answer('quelle SID ?', ctx).text, 'Pour la piste 05 : SID NIRE1B (celle de ton plan SimBrief). QNH 1018.');
  ctx.atcSid = 'NIRE1C';
  assert.ok(/SID donnée par le contrôle : NIRE1C\./.test(M.answer('quelle piste pour décoller ?', ctx).text));
  assert.strictEqual(M.answer('quelle SID ?', ctx).text, 'SID donnée par le contrôle : NIRE1C.');
  console.log('APPROCHES (départ, SID) : TOUS LES TESTS PASSENT');
}

// Questions à Max
{
  const M = require('../renderer/askmax.js');
  const adv = { rwy: '05', text: 'Piste 05 à LPMA : approche RNAV conseillée. STAR GALD1A. QNH 1018.', body: 'Approche RNAV conseillée. STAR GALD1A. QNH 1018.', adv: { star: { name: 'GALD1A', fromPlan: false } } };
  const ctx = { plan: { origin: { icao: 'GCTS', rwy: '07' }, destination: { icao: 'LPMA', rwy: '05' }, star: 'GALD1B' }, pistes: { arr: { rwy: '05', source: 'vent', planRwy: '05', icao: 'LPMA' } }, arrAdv: adv, phase: 4 };
  const ask = (q) => M.answer(q, ctx);
  for (const q of ['quelle approche je fais ?', 'ILS ou RNAV ?', 'on fait une VOR ?', 'quel type d’approche ?']) assert.strictEqual(ask(q).id, 'approche', q);
  assert.ok(/plus face au vent.*SimBrief\. Approche RNAV conseillée\. STAR GALD1A\. QNH 1018\./.test(ask('quelle piste pour atterrir ?').text));
  assert.ok(/GALD1A.*prévoyait la GALD1B/.test(ask('quelle STAR ?').text));
  assert.strictEqual(ask('combien de temps avant l’approche ?').id === 'approche', false);
  const br = M.answer('que me conseille tu de faire pour l’arrivée ?', Object.assign({}, ctx, { tod: { distNm: 184, minutes: 27 }, abAdvice: { level: 'MED' }, now: Date.parse('2026-12-03T20:21:00Z') }));
  assert.strictEqual(br.id, 'conseilarr');
  assert.strictEqual(br.text, 'Je te conseille la piste 05, STAR GALD1A.');
  const br2 = M.answer('que me conseille tu de faire pour l’arrivée ?', Object.assign({}, ctx, { arrAdv: { rwy: '05', body: 'x', adv: { approach: { kind: 'RNAV' }, star: { name: 'GALD1A' }, qnh: 1018 } } }));
  assert.strictEqual(br2.text, 'Je te conseille la piste 05, approche RNAV conseillée, STAR GALD1A, QNH 1018.');
  console.log('APPROCHES (questions à Max) : TOUS LES TESTS PASSENT');
// autobrake conseillé (briefing)
{
  const { autobrakeAdvice } = A;
  assert.deepStrictEqual(autobrakeAdvice({ metar: 'GCTS 291630Z 23005KT CAVOK 23/14 Q1025', lengthM: 3200, rwyHdg: 250 }), { level: 'LO', why: 'piste longue et sèche' });
  assert.strictEqual(autobrakeAdvice({ metar: 'LFPG 291630Z 27012KT 4000 -RA BKN010 08/06 Q1018', lengthM: 4200, rwyHdg: 270 }).why, 'piste mouillée');
  assert.strictEqual(autobrakeAdvice({ metar: 'X 05008KT 9999 FEW030 15/08 Q1020', lengthM: 2200, rwyHdg: 40 }).why, 'piste courte, 2200 m');
  assert.strictEqual(autobrakeAdvice({ metar: 'X 07010KT 9999 FEW030 15/08 Q1020', lengthM: 3200, rwyHdg: 250 }).why, 'vent arrière 10 kt');
  assert.strictEqual(autobrakeAdvice({ metar: 'X 25018G30KT 9999 15/08 Q1020', lengthM: 3200, rwyHdg: 250 }).why, 'rafales 30 kt');
  assert.ok(/glissante/.test(autobrakeAdvice({ metar: 'X 36005KT 2000 -SN OVC005 M02/M03 Q1010', lengthM: 3000, rwyHdg: 360 }).why));
  assert.strictEqual(autobrakeAdvice({ metar: 'X 27005KT 0800 FG VV002 10/10 Q1020', lengthM: 3500, rwyHdg: 270 }).why, 'visibilité 800 m');
}
}
