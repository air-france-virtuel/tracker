'use strict';
// Copilote complet de Max (Fenix A320) : un vol entier, de l'embarquement à la porte
const assert = require('assert');
const { Copilote } = require('../src/copilote');

function fake() {
  const st = { alt: 0, agl: 0, vs: 0, gs: 0, ias: 0, onGround: true, engOn: false, engBoth: false, parkBrake: true,
    flaps: 0, gearDown: true, spoilersArmed: false, landingLights: false, landingOff: true, autobrake: '', seatbelts: false, beacon: false, strobe: 1, nose: 0, turnoff: false,
    tcas: 0, xpdr: 0, fuelKg: 7600, gsxRefuel: 6, apuMaster: true, apuAvail: true, apuBleed: true, baroStd: false, baroQnh: true, baroHpa: true, qnh1: 1018, qnh2: 1018, std1: 5, std2: 5, acts: [] };
  return {
    st,
    fenix: () => Object.assign({}, st),
    set(n, v) {
      st.acts.push(n + '=' + v);
      const map = { S_OH_SIGNS: ['seatbelts', v === 1], S_OH_EXT_LT_BEACON: ['beacon', v === 1], S_OH_EXT_LT_STROBE: ['strobe', v], S_OH_EXT_LT_NOSE: ['nose', v], S_OH_EXT_LT_RWY_TURNOFF: ['turnoff', v === 1],
        S_XPDR_MODE: ['tcas', v], S_XPDR_OPERATION: ['xpdr', v], S_OH_ELEC_APU_MASTER: ['apuMaster', v === 1], S_OH_PNEUMATIC_APU_BLEED: ['apuBleed', v === 1], A_FC_SPEEDBRAKE: ['spoilersArmed', v === 0], S_FC_FLAPS: ['flaps', v] };
      if (map[n]) st[map[n][0]] = map[n][1];
      if (/LANDING_R/.test(n)) { st.landingLights = v === 2; st.landingOff = v < 2; }
      return true;
    },
    press(n) { st.acts.push('press ' + n); if (/AUTOBRAKE_MAX/.test(n)) st.autobrake = 'MAX'; if (/APU_START/.test(n)) st.apuAvail = true; return true; },
    step(n, d) {
      st.acts.push(n + (d > 0 ? '+' : '') + d);
      if (n === 'S_FCU_EFIS1_BARO_STD' || n === 'S_FCU_EFIS2_BARO_STD') { const k = n.includes('EFIS1') ? 'std1' : 'std2'; st[k] += d; }
      if (n.startsWith('S_FCU_EFIS')) { st.baroStd = d > 0; st.baroQnh = d < 0; }
      if (n === 'E_FCU_EFIS1_BARO') st.qnh1 += d; if (n === 'E_FCU_EFIS2_BARO') st.qnh2 += d;
      return true;
    }
  };
}
const sim = fake(); const cp = new Copilote(sim, { gap: 1000, check: 3000 }); cp.setEnabled(true);
const said = []; cp.on('say', (m) => said.push(m.text));
let now = 0;
const ctx = { transAlt: 5000, transLevel: 7000, qnh: 1022 };
function fly(phase, set, secs) { Object.assign(sim.st, set || {}); for (let i = 0; i < secs; i++) { now += 1000; cp.tick(Object.assign({ phase }, ctx), now); } }

fly(0, {}, 5);                                          // embarquement : ceintures
fly(0, { parkBrake: false, engOn: true, gs: 4, pushback: true }, 8); // repoussage, moteurs : beacon (pas de feux de roulage pendant le push)
assert.ok(!said.some((x) => /roulage|virage|Transpondeur|Spoilers|Autobrake/.test(x)), 'rien du roulage pendant le repoussage : ' + said.join(' | '));
fly(0, { gs: 0, pushback: false }, 1);
assert.ok(!said.includes('Autobrake max.'), 'pas d’autobrake avec un seul moteur');
fly(0, { engBoth: true }, 70);                         // APU bleed puis APU coupés
fly(1, { gs: 12 }, 20);                                // roulage : transpondeur, feux, spoilers, autobrake MAX
fly(1, { gs: 30 }, 20);                                // roulage rapide : rien du décollage
assert.ok(!said.some((x) => /Strobes on|Landing lights on|T\.O\./.test(x)), 'pas de feux de décollage au roulage : ' + said.join(' | '));
ctx.lineup = true; fly(1, { gs: 6 }, 15);              // « line up » : strobes, TCAS (pas les phares ni le feu de nez TO)
assert.ok(said.includes('Strobes on.') && !said.includes('Landing lights on.') && !said.includes('Nose light T.O.'), 'phares et feu de nez seulement au décollage');
ctx.takeoffClr = true; fly(1, {}, 5);                  // « cleared for takeoff » : feu de nez TO et phares ensemble
assert.ok(said.includes('Nose light T.O.') && said.includes('Landing lights on.'));
fly(2, { onGround: false, agl: 800, alt: 900, vs: 2500, gs: 160 }, 5);
fly(3, { agl: 2000, alt: 2100 }, 10);                  // feux éteints
fly(3, { alt: 5200, agl: 5000 }, 6);                   // calage standard
fly(3, { alt: 10500, agl: 10300 }, 6);                 // phares rentrés
fly(4, { alt: 35000, vs: 0 }, 320);                    // croisière : ceintures éteintes
fly(5, { alt: 20000, vs: -2000 }, 6);                  // début de descente : pas encore les ceintures
assert.ok(!said.includes('Seat belts on.'), 'pas de ceintures au début de la descente');
fly(5, { alt: 9800 }, 6);                              // FL100 : ceintures
fly(5, { alt: 6900 }, 25);                             // niveau de transition : QNH 1022
fly(7, { onGround: true, agl: 0, alt: 200, vs: 0, gs: 60, flaps: 4, spoilersArmed: true, landingLights: true, landingOff: false, apuMaster: false, apuAvail: false }, 3);
fly(7, { gs: 20, strobe: 2, nose: 2, tcas: 2 }, 40);  // piste dégagée : after landing
fly(8, { gs: 0, engOn: false, engBoth: false, parkBrake: true }, 40); // porte, moteurs coupés

const order = ['Refueling complete, seat belts on.', 'Beacon on.', 'Autobrake max.', 'APU bleed off.', 'APU off.', 'Transponder auto.', 'Nose light taxi.', 'Runway turn off lights on.', 'Ground spoilers armed.',
  'Strobes on.', 'TCAS TA/RA.', 'Nose light T.O.', 'Landing lights on.', 'Nose light off.', 'Runway turn off lights off.', 'Ground spoilers disarmed.', 'Standard set.', 'Landing lights off.',
  'Seat belts off.', 'Seat belts on.', 'QNH set.', 'QNH 1022 set.', 'QNH 1022 set, both sides.',
  'Flaps zero.', 'Ground spoilers disarmed.', 'Strobes auto.', 'Landing lights off.', 'Nose light taxi.', 'Runway turn off lights on.', 'TCAS standby.', 'APU master on.', 'APU start.',
  'Beacon off.', 'Seat belts off.', 'Nose light off.', 'Runway turn off lights off.'];
assert.deepStrictEqual(said, order, '\n' + said.join('\n'));
assert.strictEqual(sim.st.qnh1, 1022); assert.strictEqual(sim.st.qnh2, 1022);
assert.ok(!said.some((x) => /n’arrive pas/.test(x)));

// arrivée à la porte (alignement sur la place) : phares, feu de nez et turnoff éteints, moteurs encore tournants
{
  const g = fake(); const c2 = new Copilote(g, { gap: 1000, check: 3000 }); c2.setEnabled(true);
  const s2 = []; c2.on('say', (m) => s2.push(m.text)); let t2 = 0;
  const go = (phase, set, secs, extra) => { Object.assign(g.st, set || {}); for (let i = 0; i < secs; i++) { t2 += 1000; c2.tick(Object.assign({ phase }, ctx, extra || {}), t2); } };
  go(7, { onGround: true, engOn: true, engBoth: true, parkBrake: false, gs: 20, nose: 1, turnoff: true, landingLights: true, landingOff: false, strobe: 1, tcas: 0, apuMaster: true, apuAvail: true, flaps: 0 }, 3);
  go(7, { gs: 5 }, 10, { atGate: true });
  assert.ok(s2.includes('Landing lights off.') && s2.includes('Approaching the gate, nose light off.') && s2.includes('Runway turn off lights off.'), s2.join(' | '));
  assert.strictEqual(g.st.nose, 0); assert.strictEqual(g.st.turnoff, false); assert.strictEqual(g.st.landingOff, true);
  go(7, {}, 20, { atGate: true }); assert.ok(!s2.includes('Nose light taxi.'), 'pas rallumé après');
}
// une fois fait, Max ne revient pas dessus (le pilote rallume les ceintures en croisière)
const n = said.length; sim.st.seatbelts = true; fly(4, { onGround: false, alt: 35000 }, 400); assert.strictEqual(said.length, n, 'pas deux fois le même geste');
// commande qui ne répond pas : prévenu une fois
const dead = fake(); dead.set = (nm) => { dead.st.acts.push(nm); return true; };
const c2 = new Copilote(dead, { gap: 1000, check: 3000 }); c2.setEnabled(true); const s2 = []; c2.on('say', (m) => s2.push(m.text));
let t2 = 0; for (let i = 0; i < 10; i++) { t2 += 1000; c2.tick({ phase: 0 }, t2); }
assert.ok(/Je n’arrive pas à allumer les ceintures pour les passagers : fais-le toi-même/.test(s2[0]), s2.join(' | '));
assert.strictEqual(dead.st.acts.filter((a) => a === 'S_OH_SIGNS').length, 1);
// réglage coupé : rien
const off = fake(); const c3 = new Copilote(off); c3.tick({ phase: 0 }, 1e6); assert.strictEqual(off.st.acts.length, 0);
// ceintures : pas pendant le plein GSX, puis dès qu'il est fini
const fu = fake(); fu.st.gsxRefuel = 5; fu.st.fuelKg = 2000; const c4 = new Copilote(fu, { gap: 1000, check: 3000 }); c4.setEnabled(true);
let t4 = 0; const tk = (n) => { for (let i = 0; i < n; i++) { t4 += 1000; c4.tick({ phase: 0, planFuel: 7500 }, t4); } };
tk(10); assert.ok(!fu.st.acts.includes('S_OH_SIGNS=1'), 'pas de ceintures pendant le plein');
fu.st.gsxRefuel = 6; tk(5); assert.ok(fu.st.acts.includes('S_OH_SIGNS=1'), 'ceintures une fois le plein GSX fini');
// sans GSX : ceintures quand le carburant prévu est à bord
const fv = fake(); fv.st.gsxRefuel = 0; fv.st.fuelKg = 3000; const c5 = new Copilote(fv, { gap: 1000, check: 3000 }); c5.setEnabled(true);
let t5 = 0; for (let i = 0; i < 8; i++) { t5 += 1000; c5.tick({ phase: 0, planFuel: 7500 }, t5); } assert.ok(!fv.st.acts.includes('S_OH_SIGNS=1'));
fv.st.fuelKg = 7450; for (let i = 0; i < 5; i++) { t5 += 1000; c5.tick({ phase: 0, planFuel: 7500 }, t5); } assert.ok(fv.st.acts.includes('S_OH_SIGNS=1'));
// plein, passagers et bagages (GSX) terminés, moteurs coupés : APU master puis APU start (une fois)
{
  const sm = fake(); Object.assign(sm.st, { apuMaster: false, apuAvail: false, gsxBoarding: 5, gsxRefuel: 5, gsxCargo: 40 });
  const c2 = new Copilote(sm, { gap: 1000, check: 3000 }); c2.setEnabled(true); const s2 = []; c2.on('say', (m) => s2.push(m.text));
  let t2 = 0; const go = (st, n) => { Object.assign(sm.st, st || {}); for (let i = 0; i < n; i++) { t2 += 1000; c2.tick(Object.assign({ phase: 0 }, ctx), t2); } };
  go({}, 10); assert.ok(!s2.some((x) => /APU/.test(x)), 'pas d’APU pendant l’embarquement');
  go({ gsxBoarding: 6 }, 10); assert.ok(!s2.some((x) => /APU/.test(x)), 'plein et bagages pas finis : pas d’APU');
  go({ gsxRefuel: 6 }, 10); assert.ok(!s2.some((x) => /APU/.test(x)), 'bagages pas finis : pas d’APU');
  go({ gsxCargo: 100 }, 15);
  assert.ok(s2.includes('Refueling, boarding and baggage complete, APU master on.') && s2.includes('APU start.'), s2.join(' | '));
  assert.ok(sm.st.acts.includes('S_OH_ELEC_APU_MASTER=1') && sm.st.acts.includes('press S_OH_ELEC_APU_START'));
  const n = s2.length; go({}, 20); assert.strictEqual(s2.filter((x) => /APU/.test(x)).length, 2, 'une seule fois'); void n;
}
// états GSX inattendus (7 = en train de finir) ou phase déjà « roulage » à la porte : le point GSX suffit
{
  const sm = fake(); Object.assign(sm.st, { apuMaster: false, apuAvail: false, gsxBoarding: 0, gsxRefuel: 0, gsxCargo: 0, gs: 0 });
  const c2 = new Copilote(sm, { gap: 1000, check: 3000 }); c2.setEnabled(true); const s2 = []; c2.on('say', (m) => s2.push(m.text));
  let t2 = 0; const go = (x, n) => { for (let i = 0; i < n; i++) { t2 += 1000; c2.tick(Object.assign({ phase: 1 }, ctx, x), t2); } };
  go({}, 5); assert.ok(!s2.some((x) => /APU/.test(x)));
  go({ gsxReady: true }, 10); assert.ok(s2.includes('Refueling, boarding and baggage complete, APU master on.'), s2.join(' | '));
  const s7 = fake(); Object.assign(s7.st, { apuMaster: false, apuAvail: false, gsxBoarding: 7, gsxRefuel: 7, gsxCargo: 100 });
  const c7 = new Copilote(s7, { gap: 1000, check: 3000 }); c7.setEnabled(true); const o7 = []; c7.on('say', (m) => o7.push(m.text));
  for (let i = 0, t = 0; i < 10; i++) { t += 1000; c7.tick(Object.assign({ phase: 0 }, ctx), t); }
  assert.ok(o7.some((x) => /APU master on/.test(x)), o7.join(' | '));
}
// embarquement annoncé terminé, puis GSX repasse à un autre état : Max démarre quand même l'APU
{
  const sm = fake(); Object.assign(sm.st, { apuMaster: false, apuAvail: false, gsxBoarding: 1, gsxRefuel: 1, gsxCargo: 0 });
  const c = new Copilote(sm, { gap: 1000, check: 3000 }); c.setEnabled(true); const o = []; c.on('say', (m) => o.push(m.text));
  for (let i = 0, t = 0; i < 10; i++) { t += 1000; c.tick(Object.assign({ phase: 0, gsxBoarded: true, gsxFuelDone: true, gsxBagsDone: true }, ctx), t); }
  assert.ok(o.some((x) => /APU master on/.test(x)), o.join(' | '));
}
// test du Fenix : ce que Max attend pour l'APU
{
  const c = new Copilote(fake(), {}); const f = Object.assign(fake().st, { apuMaster: false, apuAvail: false, gsxBoarding: 5, gsxRefuel: 6, gsxCargo: 40 });
  const w = c.apuWait(f, { phase: 0 }, true);
  assert.ok(w.some((x) => /embarquement GSX \(état lu : 5\)/.test(x)) && w.some((x) => /bagages GSX \(40 %\)/.test(x)) && !w.some((x) => /plein/.test(x)), w.join(' | '));
  assert.deepStrictEqual(c.apuWait(Object.assign({}, f, { gsxBoarding: 6, gsxCargo: 100 }), { phase: 0 }, true), []);
  assert.ok(c.apuWait(f, { phase: null }, false).join(' ').includes('suivi du vol'));
}
// GSX parti (repoussage terminé), moteurs tournants, avion encore arrêté : feux de roulage tout de suite
{
  const sm = fake(); Object.assign(sm.st, { engOn: true, engBoth: true, parkBrake: true, gs: 0, nose: 0, turnoff: false });
  const c3 = new Copilote(sm, { gap: 1000, check: 3000 }); c3.setEnabled(true); const s3 = []; c3.on('say', (m) => s3.push(m.text));
  let t3 = 0; const run = (x, n) => { for (let i = 0; i < n; i++) { t3 += 1000; c3.tick(Object.assign({ phase: 0 }, ctx, x), t3); } };
  run({ gsxPush: true }, 5); assert.ok(!s3.some((x) => /Nose light/.test(x)), 'pas pendant le repoussage');
  run({ gsxPushDone: true }, 8);
  assert.ok(s3.includes('Pushback complete, nose light taxi.') && s3.includes('Runway turn off lights on.'), s3.join(' | '));
  assert.strictEqual(sm.st.nose, 1); assert.strictEqual(sm.st.turnoff, true);
}
console.log('COPILOTE COMPLET : TOUS LES TESTS PASSENT');
