'use strict';
// SID pour la piste en service : choix de la bonne SID (même point de sortie que le plan) et lecture SimConnect.
const assert = require('assert');
const { EventEmitter } = require('events');
const P = require('../src/procedures');
const { answer } = require('../renderer/askmax');

const deps = [
  { name: 'OPAL5A', runways: ['27L', '27R'], fixes: ['OPALE'], rwyFixes: {}, enroute: [] },
  { name: 'OPAL5B', runways: ['26R', '26L'], fixes: ['OPALE'], rwyFixes: {}, enroute: [] },
  { name: 'LGL7B', runways: ['26R'], fixes: ['LGL'], rwyFixes: {}, enroute: [] },
  { name: 'NURM1H', runways: ['09L'], fixes: [], rwyFixes: { '09L': ['NURMO'] }, enroute: [] }
];
const plan = { origin: { icao: 'LFPG', rwy: '27L' }, sid: 'OPAL5A', route: 'OPAL5A OPALE UT225 MTL', route_points: [{ ident: 'PG270', via: 'OPAL5A' }, { ident: 'OPALE', via: 'OPAL5A' }, { ident: 'MTL', via: 'UT225' }] };
assert.strictEqual(P.exitFixOf(plan), 'OPALE');
assert.deepStrictEqual(P.pickSid(deps, '27L', 'OPAL5A', 'OPALE'), { name: 'OPAL5A', same: true, exitFix: 'OPALE' });
assert.strictEqual(P.pickSid(deps, '26R', 'OPAL5A', 'OPALE').name, 'OPAL5B');          // même sortie, autre piste
assert.strictEqual(P.pickSid(deps, '26r', 'OPAL5A', 'OPALE').same, false);
assert.strictEqual(P.pickSid(deps, '09L', 'OPAL5A', 'OPALE'), null);                   // aucune SID vers OPALE depuis la 09L
assert.strictEqual(P.pickSid(deps, '09L', 'NURM1A', 'NURMO').name, 'NURM1H');           // point de sortie dans la transition de piste
assert.strictEqual(P.normRwy('8l'), '08L');

// lecture dans le simulateur (faux SimConnect qui renvoie l'arbre des SID)
const h = new EventEmitter(); const defs = [];
h.addToFacilityDefinition = (id, f) => defs.push(f);
const buf = (vals) => { const v = vals.slice(); return { readString8: () => v.shift(), readInt32: () => v.shift() }; };
h.requestFacilityData = (def, req, icao) => {
  assert.strictEqual(icao, 'LFPG');
  setImmediate(() => {
    const e = (type, uid, parent, vals) => h.emit('facilityData', { userRequestId: req, type, uniqueRequestId: uid, parentUniqueRequestId: parent, data: buf(vals) });
    e(0, 1, 0, []);
    e(10, 2, 1, ['OPAL5B']); e(12, 3, 2, [26, 2]); e(7, 4, 3, ['PG260']); e(12, 5, 2, [26, 1]); e(7, 6, 2, ['OPALE']);
    e(10, 7, 1, ['LGL7B']); e(12, 8, 7, [26, 2]); e(13, 9, 7, ['LGL']);
    e(11, 10, 1, ['MERL1W']); e(12, 11, 10, [4, 2]); e(7, 12, 10, ['MERLU']); e(7, 13, 10, ['NI401']);
    e(11, 14, 1, ['MERL1E']); e(12, 15, 10 + 4, [22, 1]); e(7, 16, 14, ['MERLU']);
    e(5, 17, 1, [10, 90, 4, 2]); e(5, 18, 1, [4, 0, 4, 2]); e(5, 19, 1, [10, 0, 22, 1]);
    h.emit('facilityDataEnd', { userRequestId: req });
  });
};
P.defineFacility(h);
assert.ok(defs[0] === 'OPEN AIRPORT' && defs.includes('RUNWAY_DESIGNATOR') && defs[defs.length - 1] === 'CLOSE AIRPORT');
P.readProcedures(h, 'lfpg', 77, 2000).then((all) => {
  const list = all.deps;
  assert.deepStrictEqual(list[0], { name: 'OPAL5B', runways: ['26R', '26L'], fixes: ['OPALE'], rwyFixes: { '26R': ['PG260'], '26L': [] }, enroute: [] });
  assert.deepStrictEqual(list[1].enroute, ['LGL']);
  assert.strictEqual(P.pickSid(list, '26R', 'OPAL5A', 'OPALE').name, 'OPAL5B');

  // arrivée : STAR depuis le même point d'entrée, approche ILS de préférence
  assert.deepStrictEqual(all.arrs.map((a) => a.name), ['MERL1W', 'MERL1E']);
  assert.strictEqual(P.pickStar(all.arrs, '22L', 'MERL1W', 'MERLU').name, 'MERL1E');
  assert.strictEqual(P.pickStar(all.arrs, '04R', 'MERL1W', 'MERLU').same, true);
  assert.deepStrictEqual(P.pickApproach(all.apps, '04R'), { name: 'ILS 04R', type: 'ILS' });
  assert.deepStrictEqual(P.pickApproach(all.apps, '22L'), { name: 'RNAV 22L', type: 'RNAV' });
  const planA = { star: 'MERL1W', route: 'UM728 BAXOD MERL1W', route_points: [{ ident: 'BAXOD', via: 'UM728' }, { ident: 'MERLU', via: 'UM728' }, { ident: 'NI401', via: 'MERL1W' }] };
  assert.strictEqual(P.entryFixOf(planA), 'MERLU');
  const arrP = { arr: { icao: 'LFMN', kind: 'arr', rwy: '22L', source: 'vent', planRwy: '04R', reversed: true, star: { ok: true, name: 'MERL1E', same: false, entryFix: 'MERLU', planned: 'MERL1W', approach: 'RNAV 22L' } } };
  const ca = { plan: Object.assign({ origin: { icao: 'LFPG' }, destination: { icao: 'LFMN' } }, planA), pistes: arrP, phase: 4 };
  const aa = answer('quelle piste à l’arrivée ?', ca).text;
  assert.ok(/22L pour atterrir à LFMN.*STAR pour la 22L : MERL1E, depuis MERLU \(ton plan prévoyait la MERL1W\).*Approche : RNAV 22L/.test(aa), aa);
  assert.ok(/MERL1E/.test(answer('quelle STAR ?', ca).text));
  assert.ok(/Approche RNAV 22L à LFMN/.test(answer('quelle approche ?', ca).text));

  // Max : piste en service + SID
  const pistes = { dep: { icao: 'LFPG', kind: 'dep', rwy: '26R', source: 'trafic', planRwy: '27L', differs: true, sid: { ok: true, name: 'OPAL5B', same: false, exitFix: 'OPALE', planned: 'OPAL5A' } } };
  const c = { plan: Object.assign({ destination: { icao: 'LEBL' } }, plan), pistes, phase: 0 };
  const a = answer('sur quelle piste tu me conseilles de décoller', c).text;
  assert.ok(/26R pour décoller de LFPG.*SID pour la 26R : OPAL5B, elle rejoint ta route à OPALE \(ton plan prévoyait la OPAL5A\)/.test(a), a);
  assert.ok(/OPAL5B/.test(answer('quelle SID ?', c).text));
  const noSid = { plan: c.plan, phase: 0, pistes: { dep: Object.assign({}, pistes.dep, { sid: { ok: false, error: 'simulateur non connecté' } }) } };
  assert.ok(/pas pu trouver la SID de la 26R : lance le simulateur/.test(answer('quelle SID ?', noSid).text));
  console.log('SID / STAR / APPROCHE DE LA PISTE EN SERVICE : TOUS LES TESTS PASSENT');
}).catch((e) => { console.error(e); process.exit(1); });
