'use strict';
// Paliers de montée SimBrief : Max prévient ~5 minutes avant, puis dit de monter au point (même si la route passe à côté)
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
console.log('PALIERS : TOUS LES TESTS PASSENT');
