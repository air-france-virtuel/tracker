'use strict';
// Synchro BeyondATC : lecture du journal Player.log (lignes réelles de BeyondATC) et suivi du fichier pendant le vol
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('../src/beyondatc');

const dep = B.parseLine('[Instruction] Lebanese Air 6537, taxi to holding point R1, runway 26R, via G4, G, GE6, E, RP11, R.');
assert.deepStrictEqual([dep.kind, dep.holding, dep.rwy, dep.via.join(' ')], ['dep', 'R1', '26R', 'G4 G GE6 E RP11 R']);
const d1 = B.parseLine('[Instruction] LFV 2211, taxi to holding point D1, runway 09R, via A, B, BD1, D1.');
assert.strictEqual(d1.rwy, '09R'); assert.deepStrictEqual(d1.via, ['A', 'B', 'BD1', 'D1']);
const arr = B.parseLine('[Instruction] LFV 2211, taxi to Stand 30 via M, F, A2, cross runway 16R.');
assert.deepStrictEqual([arr.kind, arr.stand, arr.via.join(' '), arr.crossings.join(' ')], ['arr', '30', 'M F A2', '16R']);
const g = B.parseLine('[Instruction] AFR123, taxi to gate K45 via N, NB1, hold short of runway 27R.');
// ATC Les Ailes Tricolores : « taxi to holding point runway 26R » (sans taxiways) et « taxi to your stand »
{
  let x = B.parseLine('[Instruction] LAT1204, taxi to holding point runway 26R');
  assert.deepStrictEqual([x.kind, x.rwy, x.via.length, x.holding], ['dep', '26R', 0, '']);
  x = B.parseLine('[Instruction] LAT1204, taxi to your stand');
  assert.deepStrictEqual([x.kind, x.stand], ['arr', '']);
  assert.ok(/LesAilesTricolores/.test(B.LAT_ATC_LOG));
  assert.deepStrictEqual(B.parsePush('[Instruction] LAT1204, pushback and engine start approved, face east'), { gate: '', approved: true }, 'repoussage approuvé par l’ATC LAT');
}
// variantes de BeyondATC à l'arrivée
{
  const P = (l) => B.parseLine('[Instruction] AFR123, ' + l);
  let x = P('taxi to parking stand F23 via A, B.'); assert.deepStrictEqual([x.kind, x.stand, x.via.join(' ')], ['arr', 'F23', 'A B']);
  x = P('taxi to gate K 45 via N.'); assert.deepStrictEqual([x.kind, x.stand, x.gate], ['arr', 'K45', true]);
  x = P('taxi to terminal 2, gate F23, via B, W.'); assert.deepStrictEqual([x.kind, x.stand, x.via.join(' ')], ['arr', 'F23', 'B W']);
  x = P('taxi to gate K45.'); assert.deepStrictEqual([x.kind, x.stand, x.via.length], ['arr', 'K45', 0]);
  x = P('taxi to your gate via A, B.'); assert.deepStrictEqual([x.kind, x.stand, x.gate, x.via.join(' ')], ['arr', '', true, 'A B']);
  x = P('taxi to the ramp.'); assert.deepStrictEqual([x.kind, x.stand], ['arr', '']);
  x = P('Charles de Gaulle Ground, taxi to stand 30 via M.'); assert.deepStrictEqual([x.kind, x.stand], ['arr', '30']);
  assert.strictEqual(B.parseLine('[Instruction] Taxi to gate K45 via N, AFR123.'), null, 'collationnement du pilote ignoré');
}
assert.ok(g.gate && g.stand === 'K45' && g.holdShort[0] === '27R');
assert.strictEqual(B.parseLine('[Instruction] Taxi to holding point R1, runway 26R, via G4, G, Lebanese Air 6537.'), null, 'collationnement ignoré');
assert.strictEqual(B.parseLine('[Instruction] LFV 2211, taxi for departure.'), null, 'demande du pilote ignorée');
assert.strictEqual(B.parseLine('[LocalVoiceInput] sid=131 ls=1.050 | "Shamrock five delta romeo, taxi to holding point delta one, runway zero niner right, via alpha tree."'), null, 'trafic IA ignoré');
assert.strictEqual(B.parseLine('[Instruction] LFV 2211, cross BJ567 at or above 9,000, then descend to altitude 5,000.'), null);
assert.strictEqual(B.lastTaxi([d1, arr].map(() => '').join('\n') + '[Instruction] LFV 2211, taxi to holding point D1, runway 09R, via A, B, BD1, D1.\n[Instruction] LFV 2211, taxi to Stand 30 via M, F, A2, cross runway 16R.\n').stand, '30');

// suivi du fichier : seules les nouvelles instructions sont annoncées, et un nouveau journal repart de zéro
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batc-'));
const file = path.join(dir, 'Player.log');
fs.writeFileSync(file, '[Instruction] LFV 2211, taxi to holding point D1, runway 09R, via A, B, BD1, D1.\n');
const w = new B.BeyondAtc(file);
const got = [];
w.on('taxi', (t) => got.push(t));
w.start(); w.stop();
assert.strictEqual(w.last.holding, 'D1', 'dernière instruction mémorisée');
fs.appendFileSync(file, '[Info] bla\n[Instruction] Lebanese Air 6537, taxi to holding point R1, runway 26R, via G4, G');
w.poll();
assert.strictEqual(got.length, 0, 'ligne pas encore finie');
fs.appendFileSync(file, ', GE6, E, RP11, R.\r\n');
w.poll();
assert.strictEqual(got.length, 1); assert.strictEqual(got[0].holding, 'R1'); assert.strictEqual(got[0].via.length, 6);
fs.writeFileSync(file, '[Instruction] LFV 2211, taxi to Stand 30 via M, F, A2, cross runway 16R.\n');
w.poll();
assert.strictEqual(got.length, 2); assert.strictEqual(got[1].stand, '30');
fs.rmSync(dir, { recursive: true, force: true });
// demande de repoussage (lignes réelles)
assert.deepStrictEqual(B.parsePush('[Instruction] Lebanese Air 6537, Gate F82, request push and start.'), { gate: 'F82', approved: false });
assert.deepStrictEqual(B.parsePush('[Instruction] LFV 2211, Gate U16, request pushback and engine start.'), { gate: 'U16', approved: false });
assert.deepStrictEqual(B.parsePush('[Instruction] LFV 2211, De Gaulle Ground, pushback and engine start approved. Face northwest.'), { gate: '', approved: true });
assert.strictEqual(B.parsePush('[Instruction] Lebanese Air 6537, readback correct. Contact ground 121.980 when ready for pushback or engine start.'), null);
assert.strictEqual(B.parsePush('[Instruction] Ground 121.610 when ready for pushback or engine start, Lebanese Air 6537.'), null);
// code transpondeur
assert.strictEqual(B.parseSquawk('[Instruction] LFV 2211, cleared to LPMA, runway 07, squawk 4521.'), '4521');
assert.strictEqual(B.parseSquawk('[Instruction] Squawk 4521, LFV 2211.'), '4521');
assert.strictEqual(B.parseSquawk('[Instruction] LFV 2211, squawk four five two one.'), '4521');
assert.strictEqual(B.parseSquawk('[Instruction] LFV 2211, squawk ident.'), null);
assert.strictEqual(B.parseSquawk('[Instruction] LFV 2211, squawk 7700.'), null);
assert.strictEqual(B.parseSquawk('[Instruction] LFV 2211, squawk 4589.'), null);
assert.strictEqual(B.parseSquawk('squawk 4521'), null);
// SID de la clairance
assert.deepStrictEqual(B.parseClearance('[Instruction] LFV 2211, cleared to GCTS via NIRE1B departure, climb initially 6000 feet, squawk 4521.'), { sid: 'NIRE1B' });
assert.deepStrictEqual(B.parseClearance('[Instruction] Cleared to GCTS via NIRE 1B, LFV 2211.'), { sid: 'NIRE1B' });
assert.strictEqual(B.parseClearance('[Instruction] LFV 2211, cleared to GCTS via radar vectors.'), null);
console.log('BEYONDATC : TOUS LES TESTS PASSENT');

assert.deepStrictEqual(require('../src/beyondatc').parseLine('[Instruction] LAT2009, taxi to holding point runway 27L, via B, LINK 28, N1, expect departure').via,
  ['B','LINK 28','N1']);
