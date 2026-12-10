'use strict';
// Fin du vol à la porte : les deux moteurs coupés, sinon avion immobile 15 minutes après l'atterrissage
const assert = require('assert');
const { FlightEngine } = require('../src/flight');
function land(o) {
  const e = new FlightEngine({ plan: null }); e.phase = 6; // approche
  let now = 1000; const phases = [];
  const feed = (t) => { now += 1; for (const ev of e.update(Object.assign({ lat: 28, lon: -16, alt: 200, agl: 0, ias: 0, gs: 0, vs: 0, hdg: 70, onGround: true, fuelKg: 3000, engOn: true, parkBrake: false }, t), now)) if (ev.type === 'phase') phases.push(ev.phase); };
  feed({ onGround: false, agl: 30, vs: -600, gs: 140 }); feed({ onGround: true, vs: -150, gs: 135 }); // toucher
  for (let i = 0; i < 60; i++) feed({ gs: 20 }); // roulage
  for (let i = 0; i < (o.stop || 0); i++) feed(Object.assign({ gs: 0 }, o.at || {}));
  return { e, phases };
}
assert.ok(!land({ stop: 10, at: { parkBrake: true } }).phases.includes(8), 'frein de parking seul, moteurs tournants : pas encore fini');
assert.ok(land({ stop: 10, at: { engOn: false } }).phases.includes(8), 'moteurs coupés');
assert.ok(!land({ stop: 600 }).phases.includes(8), 'arrêt de 10 minutes moteurs tournants : pas encore fini');
assert.ok(land({ stop: 910 }).phases.includes(8), 'immobile 15 minutes : arrivé');
console.log('FIN DU VOL AU PARKING : TOUS LES TESTS PASSENT');
