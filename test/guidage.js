'use strict';
// Guidage au roulage virage par virage jusqu'à la porte
const assert = require('assert');
const { TaxiGuide, turnWord } = require('../src/guidage');
// chemin en mètres → degrés (autour de 48° N)
const O = { lat: 48, lon: 2 }, kx = Math.cos(48 * Math.PI / 180) * 111320, ky = 110540;
const P = (x, y) => ({ lat: O.lat + y / ky, lon: O.lon + x / kx });
// vers le nord sur A (400 m), petit raccord, à gauche sur B (300 m vers l'ouest), traversée de la piste 09, puis à droite sur C vers le nord, porte A12 à droite
const path = [P(0, 0), P(0, 200), P(0, 400), P(-30, 420), P(-200, 420), P(-330, 420), P(-360, 420), P(-360, 470), P(-360, 700)];
const names = ['A', 'A', '', 'B', 'B', 'piste 09', 'C', 'C'];
const g = new TaxiGuide({ path, names, park: Object.assign(P(-330, 700), { ref: 'A12', gate: true }) });
assert.deepStrictEqual(g.man.map((m) => m.text), ['tourne à gauche sur B', 'piste 09 : arrête-toi avant et attends l’autorisation de traverser', 'tourne à droite sur C']);
const said = [];
const go = (x, y, gs) => { const r = g.update(Object.assign(P(x, y), { gs: gs == null ? 15 : gs })); said.push(...r); return r; };
assert.ok(/Je te guide jusqu’à la porte A12\. Roule sur A\./.test(go(0, 5)[0]));
assert.deepStrictEqual(go(0, 100), []);
assert.deepStrictEqual(go(0, 300), ['Dans 100 mètres, tourne à gauche sur B.']);
assert.deepStrictEqual(go(0, 350), [], 'pas deux fois');
go(-20, 418); go(-120, 420);
const r = go(-240, 420);
assert.ok(/piste 09 : arrête-toi avant.*puis tourne à droite sur C/.test(r[0]), r.join(' | '));
go(-360, 500);
assert.ok(/^Ta porte A12 est dans 150 mètres, sur ta droite\.$/.test(go(-360, 560)[0]), said.join(' | '));
assert.ok(/Tu es arrivé à la porte A12/.test(go(-360, 690)[0]));
assert.ok(g.done);
// écart du chemin
const g2 = new TaxiGuide({ path, names, park: null }); g2.update(Object.assign(P(0, 10), { gs: 10 }));
g2.offSince = Date.now() - 5000; assert.ok(g2.update(Object.assign(P(80, 100), { gs: 10 })).some((x) => /t’écartes/.test(x)));
assert.strictEqual(turnWord(10).straight, true); assert.strictEqual(turnWord(-90).side, 'gauche'); assert.strictEqual(turnWord(170).word, 'fais un virage serré à droite');
console.log('GUIDAGE AU ROULAGE : TOUS LES TESTS PASSENT');
