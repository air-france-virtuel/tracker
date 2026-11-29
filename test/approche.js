'use strict';
// Copilote d'approche de Max (Fenix A320) : phares, autobrake, volets, train, spoilers, dans l'ordre et aux bonnes vitesses
const assert = require('assert');
const { Approche } = require('../src/approche');

function fake(o) {
  const st = Object.assign({ alt: 12000, agl: 11500, ias: 250, vs: -1500, onGround: false, lat: 28.2, lon: -16.4, flaps: 0, gearDown: false, spoilersArmed: false, landingLights: false, autobrake: '', works: true }, o || {});
  st.acts = [];
  return {
    st,
    fenix: () => Object.assign({}, st),
    set(n, v) {
      st.acts.push(n + '=' + v); if (!st.works) return true;
      if (n === 'S_FC_FLAPS') st.flaps = v; if (n === 'S_MIP_GEAR') st.gearDown = v === 1; if (n === 'A_FC_SPEEDBRAKE') st.spoilersArmed = v === 0;
      if (n === 'S_OH_EXT_LT_LANDING_R' && v === 2) st.landingLights = true; return true;
    },
    press(n) { st.acts.push('press ' + n); if (st.works) st.autobrake = /MED/.test(n) ? 'MED' : 'LO'; return true; }
  };
}
const dest = { lat: 28.0445, lon: -16.5725 }; // GCTS
function run(sim, steps) {
  const a = new Approche(sim, { gap: 6000, check: 3000 }); a.setEnabled(true);
  const said = []; a.on('say', (m) => said.push(m.text));
  let now = 0;
  for (const s of steps) { Object.assign(sim.st, s.set || {}); for (let i = 0; i < (s.ticks || 4); i++) { now += 2000; a.tick({ phase: s.phase || 6, dest }, now); } }
  return { a, said };
}

// approche complète, avion qui ralentit et descend
const sim = fake();
const r = run(sim, [
  { phase: 5, set: { alt: 15000 }, ticks: 3 },                                   // au-dessus du FL100 : rien
  { phase: 5, set: { alt: 9500, agl: 9000 }, ticks: 8 },                          // phares puis autobrake
  { set: { alt: 5000, agl: 4600, ias: 230, lat: 28.25, lon: -16.4 }, ticks: 6 }, // près de 13 NM, trop vite pour les volets 1
  { set: { ias: 210 }, ticks: 6 },                                               // volets 1
  { set: { ias: 185, agl: 3000 }, ticks: 6 },                                    // volets 2
  { set: {}, ticks: 8 },                                                         // train puis spoilers
  { set: { ias: 172, agl: 2200 }, ticks: 6 },                                    // volets 3 (trop vite pour FULL)
  { set: { ias: 150 }, ticks: 6 },                                               // volets FULL
  { set: { onGround: true }, ticks: 3 }
]);
assert.deepStrictEqual(r.said, ['Phares d’atterrissage allumés.', 'Autobrake LOW armé.', 'volets 1.', 'volets 2.', 'Train sorti.', 'Spoilers armés.', 'volets 3.', 'volets FULL.'], r.said.join(' | '));
assert.ok(!sim.st.acts.some((a) => /S_FC_FLAPS=0|S_MIP_GEAR=0/.test(a)), 'jamais rien de rentré');

// trop vite : pas de volets ; trop loin : pas de volets
const fast = fake({ alt: 5000, agl: 4000, ias: 260, landingLights: true, autobrake: 'LO', lat: 28.2, lon: -16.4 });
run(fast, [{ ticks: 10 }]); assert.strictEqual(fast.st.acts.length, 0);
const far = fake({ alt: 5000, agl: 4000, ias: 200, landingLights: true, autobrake: 'LO', lat: 29.5, lon: -16.4 });
run(far, [{ ticks: 10 }]); assert.strictEqual(far.st.acts.length, 0, 'à plus de 20 NM : rien');

// commande sans effet : Max le dit et passe à la suite sans insister
const dead = fake({ alt: 9000, agl: 8500, works: false });
const d = run(dead, [{ phase: 5, ticks: 12 }]);
assert.ok(/n’arrive pas à faire « Phares/.test(d.said[0]), d.said.join(' | '));
assert.strictEqual(dead.st.acts.filter((a) => /LANDING_L/.test(a)).length, 1, 'une seule tentative');

// remise des gaz : arrêt
const ga = fake({ alt: 1500, agl: 1200, ias: 150, vs: 1500, flaps: 4, gearDown: true, spoilersArmed: true, landingLights: true, autobrake: 'LO' });
const g = run(ga, [{ ticks: 4 }]); assert.ok(/Remise des gaz/.test(g.said[0])); assert.strictEqual(ga.st.acts.length, 0);

// réglage coupé : rien
const off = fake({ alt: 9000 }); const ao = new Approche(off); ao.tick({ phase: 5, dest }, 1e6); assert.strictEqual(off.st.acts.length, 0);
console.log('COPILOTE D’APPROCHE : TOUS LES TESTS PASSENT');
