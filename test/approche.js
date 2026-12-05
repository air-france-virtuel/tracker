'use strict';
// Copilote d'approche de Max (Fenix A320) : phares, autobrake, volets, train, spoilers, dans l'ordre et aux bonnes vitesses
const assert = require('assert');
const { Approche, autobrakeAdvice } = require('../src/approche');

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
  { set: {}, ticks: 6 },                                                         // volets 2 à 3 000 ft : pas encore le train
  { set: { agl: 2100 }, ticks: 8 },                                              // vers 2 000 ft sol : train puis spoilers
  { set: { ias: 172, agl: 2000 }, ticks: 6 },                                    // volets 3 (trop vite pour FULL)
  { set: { ias: 150 }, ticks: 6 },                                               // volets FULL
  { set: { onGround: true }, ticks: 3 }
]);
assert.deepStrictEqual(r.said, ['Landing lights on.', 'Autobrake low.', 'Flaps one.', 'Flaps two.', 'Gear down.', 'Ground spoilers armed.', 'Flaps three.', 'Flaps full.'], r.said.join(' | '));
assert.ok(!sim.st.acts.some((a) => /S_FC_FLAPS=0|S_MIP_GEAR=0/.test(a)), 'jamais rien de rentré');

// trop vite : pas de volets ; trop loin : pas de volets
const fast = fake({ alt: 5000, agl: 4000, ias: 260, landingLights: true, autobrake: 'LO', lat: 28.2, lon: -16.4 });
run(fast, [{ ticks: 10 }]); assert.strictEqual(fast.st.acts.length, 0);
const far = fake({ alt: 5000, agl: 4000, ias: 200, landingLights: true, autobrake: 'LO', lat: 29.5, lon: -16.4 });
run(far, [{ ticks: 10 }]); assert.strictEqual(far.st.acts.length, 0, 'à plus de 20 NM : rien');

// commande sans effet : Max le dit et passe à la suite sans insister
const dead = fake({ alt: 9000, agl: 8500, works: false });
const d = run(dead, [{ phase: 5, ticks: 12 }]);
assert.ok(/n’arrive pas à faire « Landing lights/.test(d.said[0]), d.said.join(' | '));
assert.strictEqual(dead.st.acts.filter((a) => /LANDING_L/.test(a)).length, 1, 'une seule tentative');

// remise des gaz : arrêt
const ga = fake({ alt: 1500, agl: 1200, ias: 150, vs: 1500, flaps: 4, gearDown: true, spoilersArmed: true, landingLights: true, autobrake: 'LO' });
const g = run(ga, [{ ticks: 4 }]); assert.ok(/Remise des gaz/.test(g.said[0])); assert.strictEqual(ga.st.acts.length, 0);

// réglage coupé : rien
const off = fake({ alt: 9000 }); const ao = new Approche(off); ao.tick({ phase: 5, dest }, 1e6); assert.strictEqual(off.st.acts.length, 0);
// autobrake automatique : comme un équipage
assert.deepStrictEqual(autobrakeAdvice({ metar: 'GCTS 291630Z 23005KT CAVOK 23/14 Q1025', lengthM: 3200, rwyHdg: 250 }), { level: 'LO', why: 'piste longue et sèche' });
assert.strictEqual(autobrakeAdvice({ metar: 'LFPG 291630Z 27012KT 4000 -RA BKN010 08/06 Q1018', lengthM: 4200, rwyHdg: 270 }).why, 'piste mouillée');
assert.strictEqual(autobrakeAdvice({ metar: 'X 05008KT 9999 FEW030 15/08 Q1020', lengthM: 2200, rwyHdg: 40 }).why, 'piste courte, 2200 m');
assert.strictEqual(autobrakeAdvice({ metar: 'X 07010KT 9999 FEW030 15/08 Q1020', lengthM: 3200, rwyHdg: 250 }).why, 'vent arrière 10 kt');
assert.strictEqual(autobrakeAdvice({ metar: 'X 25018G30KT 9999 15/08 Q1020', lengthM: 3200, rwyHdg: 250 }).why, 'rafales 30 kt');
assert.ok(/glissante/.test(autobrakeAdvice({ metar: 'X 36005KT 2000 -SN OVC005 M02/M03 Q1010', lengthM: 3000, rwyHdg: 360 }).why));
assert.strictEqual(autobrakeAdvice({ metar: 'X 27005KT 0800 FG VV002 10/10 Q1020', lengthM: 3500, rwyHdg: 270 }).why, 'visibilité 800 m');
// mode Automatique : MEDIUM armé avec sa raison
const am = fake({ alt: 9000, agl: 8500, landingLights: true }); const aa = new Approche(am, { gap: 0, check: 3000 }); aa.setEnabled(true);
aa.setAdvice(autobrakeAdvice({ metar: 'X 27012KT 4000 -RA BKN010 08/06 Q1018', lengthM: 4200, rwyHdg: 270 }));
const said2 = []; aa.on('say', (m) => said2.push(m.text)); aa.tick({ phase: 5, dest }, 1000); aa.tick({ phase: 5, dest }, 2000);
assert.deepStrictEqual(am.st.acts, ['press S_MIP_AUTOBRAKE_MED']); assert.strictEqual(said2[0], 'Autobrake medium.');
// départ : volets rentrés en montée, aux bonnes vitesses, jamais près du sol
const td = fake({ alt: 500, agl: 400, ias: 160, vs: 2000, flaps: 2, gearDown: false, landingLights: true });
const rd = run(td, [
  { phase: 2, ticks: 4 },                                 // trop bas : rien
  { phase: 3, set: { alt: 1600, agl: 1500, ias: 165 }, ticks: 4 }, // trop lent : rien
  { phase: 3, set: { ias: 180 }, ticks: 6 },              // volets 1
  { phase: 3, set: { ias: 200 }, ticks: 4 },              // pas encore la vitesse S
  { phase: 3, set: { ias: 215, alt: 3000, agl: 2900 }, ticks: 6 } // volets rentrés
]);
assert.deepStrictEqual(rd.said, ['Flaps one.', 'Flaps zero.'], rd.said.join(' | '));
assert.deepStrictEqual(td.st.acts, ['S_FC_FLAPS=1', 'S_FC_FLAPS=0']);
const tv = fake({ alt: 2000, agl: 1900, ias: 190, vs: -200, flaps: 2 }); run(tv, [{ phase: 3, ticks: 6 }]);
assert.strictEqual(tv.st.acts.length, 0, 'pas en descente');
// cas du pilote : volets 1, 200 kt à 2 000 ft près de la piste (vitesse gérée bloquée à S) → Max demande de réduire, puis sort les volets 2
{
  const sf = fake({ alt: 2030, agl: 2000, ias: 200, vs: 0, flaps: 1, landingLights: true, autobrake: 'LO', lat: 28.10, lon: -16.52 });
  const a = new Approche(sf, { gap: 0, check: 3000, slowHint: 0 }); a.setEnabled(true);
  const said = []; a.on('say', (m) => said.push(m.text));
  a.tick({ phase: 6, dest }, 1000); a.tick({ phase: 6, dest }, 2000); a.tick({ phase: 6, dest }, 3000);
  assert.ok(/volets 2, mais tu es à 200 kt : réduis sous 189 kt/.test(said.join(' ')), said.join(' | ')); // S ≈ 184 kt (A320 de 62 t) + 5
  assert.strictEqual(said.filter((x) => /réduis/.test(x)).length, 1, 'une seule fois');
  sf.st.ias = 185; a.tick({ phase: 6, dest }, 4000);
  assert.deepStrictEqual(sf.st.acts, ['S_FC_FLAPS=2']);
}
// comme en vrai : volets 1 à green dot (selon la masse), dès 25 NM ; volets 2 à la vitesse S
{
  const { approachSpeeds } = require('../src/approche');
  assert.deepStrictEqual(approachSpeeds(70000), { gd: 225, s: 195 }); assert.deepStrictEqual(approachSpeeds(55000), { gd: 195, s: 170 });
  assert.deepStrictEqual(approachSpeeds(null), { gd: 209, s: 184 });
  const g = fake({ alt: 6500, agl: 6000, ias: 230, vs: -800, landingLights: true, autobrake: 'LO', lat: 28.40, lon: -16.5 }); // ~22 NM
  const a = new Approche(g, { gap: 0, check: 3000, slowHint: 999999 }); a.setEnabled(true);
  a.tick({ phase: 5, dest, weightKg: 70000 }, 1000); assert.strictEqual(g.st.acts.length, 0, '230 kt : au-dessus de green dot');
  g.st.ias = 226; a.tick({ phase: 5, dest, weightKg: 70000 }, 2000); assert.deepStrictEqual(g.st.acts, ['S_FC_FLAPS=1'], 'green dot 225 (+5) à 70 t');
}
// train : pas dès les volets 2 (3 000 ft, 15 NM), seulement vers 2 000 ft sol
{
  const g2 = fake({ alt: 3100, agl: 3000, ias: 180, vs: -700, flaps: 2, landingLights: true, autobrake: 'LO', lat: 28.25, lon: -16.4 });
  const a = new Approche(g2, { gap: 0, check: 3000 }); a.setEnabled(true);
  a.tick({ phase: 6, dest }, 1000); assert.strictEqual(g2.st.acts.length, 0, 'pas de train à 3 000 ft');
  g2.st.agl = 2100; a.tick({ phase: 6, dest }, 2000); assert.deepStrictEqual(g2.st.acts, ['S_MIP_GEAR=1']);
}
console.log('COPILOTE D’APPROCHE : TOUS LES TESTS PASSENT');
