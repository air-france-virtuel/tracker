'use strict';
// Suivi de GSX : embarquement, plein, catering, repoussage, passerelle, débarquement
const assert = require('assert');
const { GsxWatch } = require('../src/gsx');
const w = new GsxWatch();
let now = 0; const said = [];
const g = { boarding: 1, deboarding: 1, refuel: 1, catering: 1, departure: 1, pushStatus: 0, paxTarget: 165, paxBoarded: 0, paxDeboarded: 0, jetway: 1, stairs: 1 };
const step = (o, min) => { Object.assign(g, o); now += (min || 0) * 60000 + 1000; for (const e of w.update(Object.assign({}, g), now)) said.push((e.quiet ? '(discret) ' : '') + e.text); };
step({});
step({ jetway: 5 });
step({ refuel: 5 }); step({ refuel: 6 }, 6);
step({ catering: 5 }); step({ catering: 6 }, 4);
step({ boarding: 5 }); step({ paxBoarded: 45 }, 5); step({ paxBoarded: 90 }, 5); step({ paxBoarded: 130 }, 5); step({ paxBoarded: 165, boarding: 6 }, 3);
step({ departure: 4 }); step({ departure: 5, pushStatus: 3, jetway: 1 }); step({ departure: 6, pushStatus: 0 }, 3);
assert.ok(w.pushing({ departure: 5 }) && !w.pushing({ departure: 6, pushStatus: 0 }));
const stats = Object.assign({}, w.stats); w.next(); // fin du vol : rapport fait
step({ deboarding: 5, jetway: 5 }, 120); step({ deboarding: 6, paxDeboarded: 165 }, 9);
assert.deepStrictEqual(said, [
  '(discret) Passerelle branchée.', '(discret) Plein en cours.', 'Plein terminé.', '(discret) Catering en cours.', 'Catering terminé.',
  'Embarquement commencé : 165 passagers prévus.', '(discret) Embarquement : 45 passagers sur 165.', 'Embarquement : 90 passagers sur 165.', '(discret) Embarquement : 130 passagers sur 165.',
  'Embarquement terminé, 165 passagers à bord en 18 minutes.', '(discret) Repoussage demandé.', 'Repoussage en cours.', '(discret) Passerelle retirée.', 'Repoussage terminé, tracteur parti.',
  'Passerelle branchée.'.replace(/^/, '(discret) '), 'Débarquement commencé.', 'Débarquement terminé, 165 passagers descendus en 9 minutes.'], said.join('\n'));
assert.strictEqual(stats.pax, 165); assert.strictEqual(stats.boardingMin, 18); assert.strictEqual(stats.refuelMin, 6);
// vol suivant : plein puis embarquement annoncés de nouveau
step({ boarding: 1, deboarding: 1, refuel: 1 }); step({ refuel: 5 }); step({ refuel: 6 }, 5); step({ boarding: 5, paxBoarded: 0 });
assert.deepStrictEqual(said.slice(-3), ['(discret) Plein en cours.', 'Plein terminé.', 'Embarquement commencé : 165 passagers prévus.']);
assert.strictEqual(w.stats.refuelMin, 5);
console.log('GSX : TOUS LES TESTS PASSENT');
