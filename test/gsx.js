'use strict';
// Suivi de GSX : embarquement, plein, catering, repoussage, passerelle, débarquement
const assert = require('assert');
const { GsxWatch } = require('../src/gsx');
const w = new GsxWatch();
let now = 0; const said = [];
const g = { boarding: 1, deboarding: 1, refuel: 1, catering: 1, departure: 1, pushStatus: 0, paxTarget: 165, paxBoarded: 0, paxDeboarded: 0, jetway: 1, stairs: 1, cargoPct: 0, fuelKg: 2000 };
const step = (o, min) => { Object.assign(g, o); now += (min || 0) * 60000 + 1000; for (const e of w.update(Object.assign({}, g), now, { planFuel: 7600 })) said.push((e.quiet ? '(discret) ' : '') + e.text); };
step({});
step({ jetway: 5 });
step({ refuel: 5 }); step({ fuelKg: 4900 }, 3); step({ refuel: 6, fuelKg: 7600 }, 3);
step({ catering: 5 }); step({ catering: 6 }, 4);
step({ boarding: 5 }); step({ paxBoarded: 45, cargoPct: 30 }, 5); step({ paxBoarded: 90, cargoPct: 60 }, 5); step({ paxBoarded: 130 }, 5); step({ paxBoarded: 165, boarding: 6 }, 3); step({ cargoPct: 100 }, 1);
step({ departure: 4 }); step({ departure: 5, pushStatus: 1 }); assert.ok(!said.includes('Repoussage en cours.'), 'choix de la direction dans GSX : pas encore'); step({ departure: 5, pushStatus: 3, jetway: 1 }); step({ departure: 6, pushStatus: 0 }, 3);
assert.ok(new GsxWatch().pushing({ departure: 5 }) && !w.pushing({ departure: 6, pushStatus: 0 }));
// GSX garde le départ « en cours » (5) après le repoussage : la fin de la poussée suffit
{
  const w2 = new GsxWatch(); const g2 = Object.assign({}, g, { departure: 1, pushStatus: 0 }); let t = 0; const ev = [];
  const st = (o) => { Object.assign(g2, o); t += 1000; for (const e of w2.update(Object.assign({}, g2), t, {})) ev.push(e.text); };
  st({}); st({ departure: 5, pushStatus: 1 }); assert.ok(w2.pushing(g2) && !w2.pushDone(g2));
  st({ pushStatus: 3 }); st({ pushStatus: 5 }); assert.ok(w2.pushing(g2));
  st({ pushStatus: 0 }); assert.ok(!w2.pushing(g2) && w2.pushDone(g2), 'tracteur parti'); assert.ok(ev.includes('Repoussage terminé, tracteur parti.'), ev.join(' | '));
}
const stats = Object.assign({}, w.stats); w.next(); // fin du vol : rapport fait
step({ deboarding: 5, jetway: 5 }, 120); step({ deboarding: 6, paxDeboarded: 165 }, 9);
assert.deepStrictEqual(said, [
  '(discret) Passerelle branchée.', 'Plein en cours : 7,6 t prévues.', 'Plein terminé : 7,6 t à bord.', '(discret) Catering en cours.', 'Catering terminé.',
  'Embarquement commencé : 165 passagers prévus.', '(discret) Embarquement : 45 passagers sur 165.', 'Chargement des bagages commencé.', '(discret) Embarquement : 90 passagers sur 165.', '(discret) Embarquement : 130 passagers sur 165.',
  'Embarquement terminé, 165 passagers à bord en 18 minutes.', 'Bagages chargés.', 'Point avant le départ : carburant 7,6 t à bord, 165 passagers à bord, bagages chargés. Tout est prêt, tu peux demander le repoussage.', '(discret) Repoussage demandé.', 'Repoussage en cours.', '(discret) Passerelle retirée.', '(discret) Repoussage terminé, tracteur parti.',
  'Passerelle branchée.'.replace(/^/, '(discret) '), 'Débarquement commencé.', 'Débarquement terminé, 165 passagers descendus en 9 minutes.'], said.join('\n'));
assert.strictEqual(stats.pax, 165); assert.strictEqual(stats.boardingMin, 18); assert.strictEqual(stats.refuelMin, 6);
// vol suivant : plein puis embarquement annoncés de nouveau
step({ boarding: 1, deboarding: 1, refuel: 1, fuelKg: 3000, cargoPct: 0 }); step({ refuel: 5 }); step({ refuel: 6, fuelKg: 7600 }, 5); step({ boarding: 5, paxBoarded: 0 });
assert.deepStrictEqual(said.slice(-3), ['Plein en cours : 7,6 t prévues.', 'Plein terminé : 7,6 t à bord.', 'Embarquement commencé : 165 passagers prévus.']);
assert.strictEqual(w.stats.refuelMin, 5);
console.log('GSX : TOUS LES TESTS PASSENT');
