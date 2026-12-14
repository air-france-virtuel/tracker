'use strict';
// Paliers de montée SimBrief : Max prévient ~5 minutes avant, puis signale le passage du point (même si la route passe à côté)
const assert = require('assert');
const { FlightEngine } = require('../src/flight');

function fly(offsetDeg, startAlt) {
  const plan = { cruiseAlt: 35000, steps: [{ ident: 'CASLU', lat: 45, lon: 5, alt: 37000 }], destination: { icao: 'LFMN', lat: 43.66, lon: 7.21, elev: 12 } };
  const eng = new FlightEngine({ plan });
  eng.phase = 4; // croisière
  const out = [];
  let now = 1000;
  for (let lon = 2.5; lon <= 6.5; lon += 0.005) {
    now += 2;
    const t = { lat: 45 + offsetDeg, lon, alt: startAlt, vs: 0, ias: 270, gs: 460, onGround: false, hdg: 90, fuelKg: 8000, engOn: true, time: now };
    for (const e of eng.update(t, now)) if (/^step/.test(e.type)) out.push(Object.assign({ lon }, e));
  }
  return out;
}
const a = fly(0, 35000);
assert.deepStrictEqual(a.map((e) => e.type), ['stepSoon', 'step'], JSON.stringify(a));
assert.ok(a[0].distNm > 30 && a[0].distNm < 45 && a[0].minutes > 4 && a[0].minutes < 6, 'préparation ~5 min avant : ' + a[0].distNm);
assert.ok(a[1].distNm <= 4, 'au point');
const b = fly(0.09, 35000); // route à ~5 NM du point
assert.deepStrictEqual(b.map((e) => e.type), ['stepSoon', 'step'], 'route qui passe à côté du point');
assert.ok(b[1].lon > 5 && b[1].lon < 5.2, 'annonce juste après le point : ' + b[1].lon);
assert.strictEqual(fly(0, 37000).length, 0, 'déjà au niveau du palier : pas d’annonce');
// descente de 1 000 ft loin de l'arrivée (changement de niveau) : on reste en croisière ; vraie descente près de l'arrivée
{
  const plan = { cruiseAlt: 36000, destination: { icao: 'LFMN', lat: 43.66, lon: 7.21, elev: 12 } };
  const fl = (lat, from, to, vs) => {
    const eng = new FlightEngine({ plan }); eng.phase = 4; let now = 1000, alt = from;
    const tick = (a, v, n) => { for (let i = 0; i < n; i++) { now += 1; alt = a; eng.update({ lat, lon: 4, alt, agl: alt, vs: v, ias: 270, gs: 460, onGround: false, hdg: 90, fuelKg: 8000, engOn: true, time: now }, now); } };
    tick(from, 0, 40);
    for (let a = from; a > to; a -= vs / 60) tick(a, -vs, 1);
    tick(to, 0, 70);
    return eng.phase;
  };
  assert.strictEqual(fl(49, 36000, 35000, 1000), 4, '1 000 ft loin de l’arrivée : toujours en croisière');
  assert.strictEqual(fl(49, 36000, 30000, 1500), 4, 'descente de 6 000 ft loin : descente puis retour en croisière une fois stabilisé');
  assert.strictEqual(fl(44.3, 36000, 35000, 1000), 5, 'près de l’arrivée (≈ 100 NM) : vraie descente');
}
console.log('PALIERS : TOUS LES TESTS PASSENT');

const { parseOfp } = require('../src/simbrief');
const { advisory, visibleStep } = require('../src/paliers');
const data = { origin: { icao_code: 'LFPG' }, destination: { icao_code: 'LFMN' },
  atc: { callsign: 'LAT2009' }, general: { initial_altitude: 35000, stepclimb_string: 'LFPG/0350' },
  navlog: { fix: ['TOC', 'CASLU', 'TOD'].map((ident, i) => ({ ident, altitude_feet: i ? 39000 : 35000, pos_lat: 45, pos_long: i + 1 })) } };
assert.deepStrictEqual(parseOfp(data).steps, []);
data.general.stepclimb_string += ' CASLU/N0450F370';
const plan = parseOfp(data);
assert.strictEqual(plan.steps[0].alt, 37000);
const screen = '<title>FROM LAT2009</title><line>(S/C) 0003</line><line>CASLU FL390</line>';
assert.strictEqual(visibleStep(screen, 86280, 5), 39000);
assert.strictEqual(visibleStep(screen, 43200, 5), null);
assert.strictEqual(visibleStep(screen.replace('FROM', 'PERF'), 86280, 5), null);
async function check() {
  const event = { type: 'stepSoon', minutes: 5, alt: 37000, ident: 'CASLU' };
  const atc = { app: 'ATC', plan: { callsign: 'LAT 2009', origin: 'LFPG', dest: 'LFMN' }, phase: 'cruise', clearedFt: 35000 };
  const test = (state, xml, e = event) => advisory(e, plan, 86280, true, true, (port, path, body) => {
    if (port === 47820) { assert.strictEqual(path, '/copilote/etat'); assert(!body); return state; }
    assert(body.query.startsWith('query '));
    return { data: { dataRef: { right: { value: xml } } } };
  });
  const conflict = await test(atc, screen);
  assert(!conflict.voice && conflict.text.includes('Écart'));
  assert.strictEqual(await test({ ...atc, clearedFt: 37000 }), null);
  assert.strictEqual(await test({ ...atc, stepOffer: { fl: 370 } }), null);
  assert.strictEqual(await test({ ...atc, expect: true }), null);
  assert.strictEqual(await test({ ...atc, phase: 'descent' }), null);
  for (const state of [atc, null, { ...atc, clearedFt: 39000, plan: { ...atc.plan, callsign: 'LAT1000' } }]) {
    const n = await test(state);
    assert(n.voice && n.text.includes('SimBrief') && !/monte|FL\d/i.test(n.text));
    assert.strictEqual((await test(state, null, { ...event, type: 'step' })).voice, false);
  }
  console.log('Rappels Max, ATC et MCDU OK');
}
check().catch(err => { console.error(err); process.exitCode = 1; });
