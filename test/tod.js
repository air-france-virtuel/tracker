'use strict';
// Test : une fois le TOD dépassé (même en restant en croisière, route qui passe à côté du point), Max ne dit plus « TOD dans 2 min ».
const assert = require('assert');
const { FlightEngine, P } = require('../src/flight');
const plan = { destination: { icao: 'LPMA', lat: 0, lon: 10, elev: 0 }, tod: { ident: 'TOD', lat: 0, lon: 8 }, cruiseAlt: 35000 };
const eng = new FlightEngine({ plan });
eng.phase = P.CRUISE;
const t0 = 1000; let seen = [];
// la route passe à 3 NM au nord du point TOD puis tourne vers l'arrivée
for (let i = 0; i <= 120; i++) {
  const lon = 6 + i * 0.03, lat = lon < 8.5 ? 0.05 : 0.05 + (lon - 8.5) * 0.4;
  const t = { lat, lon, alt: 35000, agl: 35000, vs: 0, ias: 260, gs: 450, onGround: false, gearDown: false, parkBrake: false, engOn: true, fuel: 5000 };
  eng.phase = P.CRUISE;
  for (const e of eng.update(t, t0 + i * 5)) seen.push(e.type);
  if (lon > 8.4) assert.ok(eng.todInfo.passed, 'TOD passé à lon ' + lon.toFixed(2) + ' : ' + JSON.stringify(eng.todInfo));
}
assert.strictEqual(seen.filter((x) => x === 'todNow').length, 1);
const M = require('../renderer/askmax.js');
assert.strictEqual(M.answer('le tod ?', { tod: eng.todInfo, phase: 4, plan: {} }).text, 'Le TOD est passé : commence la descente maintenant.');

console.log('TOD : TOUS LES TESTS PASSENT');
