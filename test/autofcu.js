'use strict';
// Max aux commandes du FCU du Fenix : paliers, descente, autorisations BeyondATC, sécurités
const assert = require('assert');
const { AutoFcu, parseAtcAltitude, parseAtcSpeed, planDescentTarget } = require('../src/autofcu');

// faux Fenix : 100 ft par cran, le bouton tiré (+1) ou poussé (−1) lance la montée / la descente
function fakeFenix(o) {
  const st = Object.assign({ fcuAlt: 35000, alt: 35000, vs: 0, ap: true, onGround: false, e: 7, s: 2, react: true, fcuOk: true }, o || {});
  st.writes = [];
  return {
    st,
    fenix: () => ({ at: Date.now(), spd: st.spd, spdManaged: !!st.spdManaged, mach: !!st.mach, ias: st.ias, fcuAlt: st.fcuAlt, alt: st.alt, vs: st.vs, ap: st.ap, onGround: st.onGround, managed: !!st.managed, appr: !!st.appr, lat: st.lat, lon: st.lon }),
    press(name) { st.writes.push([name, 'press']); if (name === 'S_FCU_APPR' && st.apprOk !== false) st.appr = true; return true; },
    step(name, d) {
      st.writes.push([name, d]);
      if (name === 'E_FCU_ALTITUDE') { st.e += d; if (st.fcuOk) st.fcuAlt = Math.max(100, Math.min(49000, st.fcuAlt + d * (st.per || 100))); }
      if (name === 'E_FCU_SPEED') { if (st.spdOk !== false) st.spd = (st.spdManaged && st.spdHidden ? st.ias : st.spd) + (st.spdManaged && st.spdHidden ? 0 : d); st.spdHidden = false; }
      if (name === 'S_FCU_SPEED' && st.spdOk !== false) st.spdManaged = d < 0;
      if (name === 'S_FCU_ALTITUDE') { st.s += d; if (st.react) st.vs = st.fcuAlt > st.alt ? 1500 : -2000; if (d < 0 && st.mcdu) st.managed = true; }
      return true;
    }
  };
}
const make = (o) => { const sim = fakeFenix(o); const a = new AutoFcu(sim, { wait: 5, startMs: 200 }); a.setEnabled(true); const said = []; a.on('say', (m) => said.push(m.text)); return { sim, a, said }; };

(async () => {
  // ATC : lignes réelles de BeyondATC
  assert.deepStrictEqual(parseAtcAltitude('[Instruction] LFV 2211, descend FL235, increase speed 280 kts.'), { kind: 'descend', alt: 23500, text: 'LFV 2211, descend FL235, increase speed 280 kts.' });
  assert.strictEqual(parseAtcAltitude('[Instruction] LFV 2211, Paris Control, good day, identified, climb FL370.').alt, 37000);
  assert.strictEqual(parseAtcAltitude('[Instruction] LFV 2211, cross BJ563 at or above FL125, then descend to altitude 9,000, QNH 1018.').alt, 9000);
  assert.strictEqual(parseAtcAltitude('[Instruction] LFV 2211, cross BJ180 at or above FL235, then descend FL130.').alt, 13000);
  assert.strictEqual(parseAtcAltitude('[Instruction] Climb FL180, LFV 2211.'), null, 'collationnement');
  assert.strictEqual(parseAtcAltitude('[Instruction] Paris Control, LFV 2211, passing FL202 climbing to FL370.'), null, 'message du pilote');
  assert.strictEqual(parseAtcAltitude('[Instruction] LFV 2211, taxi to holding point D1, runway 09R, via A, B.'), null);

  // palier SimBrief : FL350 → FL370, un cran pour mesurer le pas du bouton, puis 19, puis bouton tiré
  let t = make(); let r = await t.a.go(37000, 'palier');
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(t.sim.st.fcuAlt, 37000);
  assert.deepStrictEqual(t.sim.st.writes, [['E_FCU_ALTITUDE', 1], ['E_FCU_ALTITUDE', 19], ['S_FCU_ALTITUDE', 1]]);
  assert.ok(/Je monte au FL370/.test(t.said.join(' ')));
  // FCU réglé sur 1 000 ft par cran : Max s'en rend compte et ne dépasse pas (FL300 → FL340)
  t = make({ per: 1000, fcuAlt: 30000, alt: 30000 }); r = await t.a.go(34000, 'contrôle');
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(t.sim.st.fcuAlt, 34000);
  assert.ok(t.sim.st.writes.filter((w) => w[0] === 'E_FCU_ALTITUDE').every((w) => Math.abs(w[1]) <= 3), JSON.stringify(t.sim.st.writes));
  // en 1 000 ft par cran, FL235 impossible : Max demande de passer sur 100
  t = make({ per: 1000, fcuAlt: 30000, alt: 30000 }); r = await t.a.go(23500, 'contrôle');
  assert.ok(!r.ok && r.reason === 'pas', JSON.stringify(r)); assert.ok(/passe le sélecteur sur 100/.test(t.said.join(' ')));

  // descente au TOD : jamais sous le FL100, bouton poussé (descente gérée)
  const plan = { cruiseAlt: 35000, route_points: [{ ident: 'TOC', alt: 35000 }, { ident: 'TOD', alt: 35000 }, { ident: 'MERLU', alt: 7000 }] };
  assert.strictEqual(planDescentTarget(plan), 10000);
  assert.strictEqual(planDescentTarget({ cruiseAlt: 35000, route_points: [{ ident: 'TOD', alt: 35000 }, { ident: 'X', alt: 24500 }] }), 24000);
  // TOD : Max demande s'il appuie sur ALT (30 s), il ne règle aucune altitude
  t = make({ alt: 35000, fcuAlt: 24000 }); let asks = []; t.a.on('ask', (q) => asks.push(q));
  t.a.batcSeen = true; // avec BeyondATC : le pilote règle l'altitude
  t.a.onTod(plan);
  assert.strictEqual(asks.length, 1); assert.strictEqual(asks[0].kind, 'tod'); assert.strictEqual(asks[0].timeout, 30000);
  assert.ok(/TOD.*bouton ALT.*30 secondes/.test(asks[0].text)); assert.strictEqual(t.sim.st.writes.length, 0, 'rien avant la réponse');
  t.a.onTod(plan); assert.strictEqual(asks.length, 1, 'une seule fois');
  r = await t.a.todPush();
  assert.ok(r.ok, JSON.stringify(r)); assert.deepStrictEqual(t.sim.st.writes, [['S_FCU_ALTITUDE', -1]], 'seulement le bouton poussé');
  assert.strictEqual(t.sim.st.fcuAlt, 24000, 'altitude non touchée'); assert.ok(/J’ai appuyé sur ALT : descente gérée.*FL240/.test(t.said.join(' ')), t.said.join(' '));
  // sans BeyondATC : Max règle l'altitude du plan SimBrief (FL100) puis appuie sur ALT
  t = make({ alt: 35000, fcuAlt: 35000 }); asks = []; t.a.on('ask', (q) => asks.push(q));
  t.a.onTod(plan); assert.ok(/Je règle le FL100 de ton plan SimBrief et j’appuie sur ALT/.test(asks[0].text), asks[0].text);
  r = await t.a.todPush(); assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(t.sim.st.fcuAlt, 10000);
  assert.deepStrictEqual(t.sim.st.writes.filter((w) => w[0] === 'S_FCU_ALTITUDE'), [['S_FCU_ALTITUDE', -1]], 'bouton poussé (descente gérée)');
  // FCU encore au niveau de croisière : Max attend que le pilote règle l'altitude, puis appuie tout seul
  t = make({ alt: 35000, fcuAlt: 35000 }); t.a.batcSeen = true;
  r = await t.a.todPush(); assert.ok(!r.ok && r.reason === 'fcu'); assert.ok(/règle l’altitude de descente/.test(t.said[0]));
  assert.strictEqual(t.sim.st.writes.length, 0);
  t.a.done.add('tod'); t.sim.st.fcuAlt = 20000; t.a.tick(t.sim.fenix());
  for (let i = 0; i < 40 && !t.sim.st.writes.length; i++) await new Promise((res) => setTimeout(res, 5));
  await new Promise((res) => setTimeout(res, 30));
  assert.deepStrictEqual(t.sim.st.writes, [['S_FCU_ALTITUDE', -1]], 'appuyé dès que l’altitude est réglée');
  // pilote automatique coupé au TOD : pas de question
  t = make({ ap: false }); asks = []; t.a.on('ask', (q) => asks.push(q)); t.a.onTod(plan); assert.strictEqual(asks.length, 0);

  // descente gérée qui ne démarre pas : bouton tiré ensuite (descente sélectionnée)
  t = make({ react: false }); const p = t.a.go(30000, 'contrôle');
  const iv = setInterval(() => { if (t.sim.st.writes.some((w) => w[0] === 'S_FCU_ALTITUDE' && w[1] === 1)) { t.sim.st.vs = -1800; clearInterval(iv); } }, 2);
  r = await p; assert.ok(r.ok); assert.deepStrictEqual(t.sim.st.writes.filter((w) => w[0] === 'S_FCU_ALTITUDE').map((w) => w[1]), [-1, 1]);

  // sécurités
  t = make({ ap: false }); r = await t.a.go(37000, 'palier'); assert.ok(!r.ok && t.sim.st.writes.length === 0 && /Pilote automatique coupé/.test(t.said[0]));
  t = make({ onGround: true }); r = await t.a.go(37000, 'palier'); assert.ok(!r.ok && !t.sim.st.writes.length);
  t = make(); r = await t.a.go(5000, 'contrôle'); assert.ok(!r.ok && !t.sim.st.writes.length && /sous le FL100/.test(t.said[0]));
  t = make({ fcuOk: false }); r = await t.a.go(37000, 'palier'); assert.ok(!r.ok && /n’arrive pas à régler/.test(t.said[0]));
  assert.ok(!t.sim.st.writes.some((w) => w[0] === 'S_FCU_ALTITUDE'), 'pas de bouton tiré si le FCU n’est pas réglé');
  t = make({ react: false }); r = await t.a.go(37000, 'palier'); assert.ok(!r.ok && /n’a pas démarré/.test(t.said.join(' ')));
  const off = make(); off.a.setEnabled(false); r = await off.a.go(37000, 'palier'); assert.ok(!r.ok && !off.sim.st.writes.length && !off.said.length, 'réglage coupé : rien');

  // plan SimBrief uniquement : chaque palier une seule fois
  t = make({ vs: 1500 }); t.a.onStep({ ident: 'CASLU', alt: 37000 }); await t.a.busy; assert.strictEqual(t.sim.st.fcuAlt, 37000); // encore en montée : pas de question
  t.a.onStep({ ident: 'CASLU', alt: 37000 }); assert.strictEqual(t.a.busy, null, 'pas deux fois le même palier');
  // en croisière (FL350 en palier) : palier SimBrief et montée du contrôle → Max demande d'abord (30 s)
  t = make({ alt: 35000, fcuAlt: 35000, vs: 0 }); { const q = []; t.a.on('ask', (x) => q.push(x));
    t.a.onStep({ ident: 'LUMAN', alt: 37000 });
    assert.strictEqual(t.a.busy, null, 'rien avant la réponse'); assert.strictEqual(q.length, 1); assert.strictEqual(q[0].kind, 'climb'); assert.strictEqual(q[0].timeout, 30000);
    assert.ok(/Palier SimBrief à LUMAN : je monte au FL370 \? Sans réponse/.test(q[0].text), q[0].text);
    t.a.onAtc({ kind: 'climb', alt: 37000 }); assert.strictEqual(q.length, 1, 'même montée : une seule question');
    await t.a.cruiseClimb(37000); assert.strictEqual(t.sim.st.fcuAlt, 37000);
    t = make({ alt: 35000, fcuAlt: 35000, vs: 0 }); const q2 = []; t.a.on('ask', (x) => q2.push(x));
    t.a.onAtc({ kind: 'climb', alt: 39000 }); assert.strictEqual(q2.length, 1); assert.ok(/Le contrôle autorise la montée : je monte au FL390/.test(q2[0].text)); }

  // près de la piste, assez bas : question pour APPR (une fois) ; Max ne descend plus tout seul vers le FAF
  const dest = { lat: 32.69, lon: -16.77, icao: 'LPMA' };
  t = make({ alt: 10000, fcuAlt: 10000, mcdu: true, lat: 33.5, lon: -16.0 });
  t.a.done.add('tod'); t.a.setFinal({ alt: 2950, fix: 'MA05F', label: 'RNAV 05', dest });
  assert.strictEqual(t.a.tick(t.sim.fenix()), null); assert.strictEqual(t.sim.st.writes.length, 0, 'pas de descente vers le FAF');
  t.sim.st.alt = 4000; t.sim.st.lat = 32.85; t.sim.st.lon = -16.6;
  assert.strictEqual(t.a.tick(t.sim.fenix()), 'appr');
  assert.strictEqual(t.a.tick(t.sim.fenix()), null, 'une seule fois');
  assert.ok(await t.a.armAppr()); assert.ok(/APPR armé/.test(t.said.slice(-1)[0]));
  // APPR qui ne s'arme pas
  t = make({ apprOk: false }); assert.ok(!(await t.a.armAppr())); assert.ok(/appuie toi-même/.test(t.said[0]));
  // montées données par BeyondATC
  const ini = parseAtcAltitude('[Instruction] LFV 2211, cleared to GCTS via NIRE1B departure, climb initially 6000 feet, squawk 4521.');
  assert.deepStrictEqual([ini.kind, ini.alt], ['climb', 6000]);
  // au sol et pendant la montée : Max ne règle pas les altitudes du contrôle (c'est le pilote)
  t = make({ onGround: true, ap: false, alt: 200, fcuAlt: 100 }); await t.a.onAtc(ini);
  assert.strictEqual(t.sim.st.writes.length, 0, 'au sol : rien'); assert.strictEqual(t.said.length, 0, 'pas de message');
  t = make({ alt: 6000, fcuAlt: 6000, vs: 1500 }); t.a.onAtc({ kind: 'climb', alt: 9000 }); assert.strictEqual(t.a.busy, null); assert.strictEqual(t.sim.st.writes.length, 0, 'en montée : rien');
  t = make({ alt: 12000, fcuAlt: 12000, vs: 0 }); { const q = []; t.a.on('ask', (x) => q.push(x)); t.a.onAtc({ kind: 'climb', alt: 15000 }); assert.strictEqual(q.length, 0, 'palier sous le FL200 : pas de question'); }
  // descente du contrôle : Max ne fait rien (c'est le pilote qui règle l'altitude)
  t = make({ alt: 30000, fcuAlt: 30000 }); asks = []; t.a.on('ask', (q) => asks.push(q));
  t.a.onAtc({ kind: 'descend', alt: 20000 }); assert.strictEqual(asks.length, 0); assert.strictEqual(t.sim.st.writes.length, 0);
    // VITESSE donnée par BeyondATC
  assert.deepStrictEqual(parseAtcSpeed('[Instruction] LFV 2211, descend FL235, increase speed 280 kts.'), { kind: 'speed', kt: 280, text: 'LFV 2211, descend FL235, increase speed 280 kts.' });
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, reduce speed to 220 knots.').kt, 220);
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, maintain 250 knots or greater.').kt, 250);
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, resume normal speed.').kind, 'resume');
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, no ATC speed restrictions.').kind, 'resume');
  assert.strictEqual(parseAtcSpeed('[Instruction] Increase speed 280, LFV 2211.'), null, 'collationnement');
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, climb FL370.'), null);
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, maintain 6000 feet.'), null);
  assert.strictEqual(parseAtcSpeed('[Instruction] LFV 2211, reduce speed 999.'), null, 'vitesse absurde');
  // vitesse gérée (tirets) → premier cran (vitesse actuelle 300), réglage à 280, bouton tiré
  t = make({ spd: 250, spdManaged: true, spdHidden: true, ias: 300 });
  r = await t.a.onAtcSpeed({ kind: 'speed', kt: 280 });
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(t.sim.st.spd, 280); assert.strictEqual(t.sim.st.spdManaged, false);
  assert.deepStrictEqual(t.sim.st.writes.filter((w) => w[0] === 'S_FCU_SPEED'), [['S_FCU_SPEED', 1]], 'bouton tiré une fois');
  assert.ok(t.sim.st.writes.filter((w) => w[0] === 'E_FCU_SPEED').every((w) => Math.abs(w[1]) <= 20), 'au plus 20 crans par écriture');
  assert.ok(t.said.some((m) => /Vitesse 280 nœuds réglée/.test(m)), t.said.join(' | '));
  // déjà en vitesse sélectée : il tourne seulement, sans tirer
  t = make({ spd: 250, spdManaged: false, ias: 250 });
  r = await t.a.onAtcSpeed({ kind: 'speed', kt: 220 });
  assert.ok(r.ok); assert.strictEqual(t.sim.st.spd, 220); assert.ok(!t.sim.st.writes.some((w) => w[0] === 'S_FCU_SPEED'), 'pas tiré');
  // même consigne répétée : ignorée
  assert.strictEqual(t.a.onAtcSpeed({ kind: 'speed', kt: 220 }), null);
  // vitesse libérée : bouton poussé
  r = await t.a.onAtcSpeed({ kind: 'resume' });
  assert.ok(r.ok); assert.strictEqual(t.sim.st.spdManaged, true); assert.deepStrictEqual(t.sim.st.writes.slice(-1)[0], ['S_FCU_SPEED', -1]);
  // en Mach, pilote auto coupé, au sol, FCU illisible : il ne touche à rien (ou rend la main)
  t = make({ spd: 0.78, mach: true, ias: 270 }); r = await t.a.onAtcSpeed({ kind: 'speed', kt: 280 });
  assert.ok(!r.ok && !t.sim.st.writes.length && /Mach/.test(t.said[0]));
  t = make({ spd: 250, ap: false, ias: 250 }); r = await t.a.onAtcSpeed({ kind: 'speed', kt: 280 }); assert.ok(!r.ok && !t.sim.st.writes.length);
  t = make({ spd: 150, onGround: true, ias: 0 }); r = await t.a.onAtcSpeed({ kind: 'speed', kt: 180 }); assert.ok(!r.ok && !t.sim.st.writes.length);
  t = make({ spd: 250, ias: 250, spdOk: false }); r = await t.a.onAtcSpeed({ kind: 'speed', kt: 280 });
  assert.ok(!r.ok && /règle-la toi-même/.test(t.said.slice(-1)[0]), 'FCU qui ne bouge pas : il rend la main');
  // désactivé dans les réglages : rien
  t = make({ spd: 250, ias: 250 }); t.a.setEnabled(false); assert.strictEqual(t.a.onAtcSpeed({ kind: 'speed', kt: 280 }), null);

console.log('MAX AU FCU DU FENIX : TOUS LES TESTS PASSENT');
})().catch((e) => { console.error(e); process.exit(1); });
