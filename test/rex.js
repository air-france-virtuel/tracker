'use strict';
// Fermeture de REX Atmos quand MSFS se ferme : seulement si MSFS n'est plus lancé, seulement les programmes « Atmos »
const assert = require('assert');
const { closeRexIfSimGone, rexNames } = require('../src/rex');
const csv = (names) => names.map((n) => '"' + n + '","1234","Console","1","10 000 K"').join('\r\n');
assert.deepStrictEqual(rexNames(['explorer.exe', 'REX Atmos.exe', 'AtmosCore.exe', 'FlightSimulator2024.exe', 'Air France Virtuel Tracker.exe']), ['REX Atmos.exe', 'AtmosCore.exe']);
(async () => {
  let kills = [];
  const kill = async (a) => { kills.push(a.join(' ')); };
  let r = await closeRexIfSimGone({ force: true, kill, graceMs: 10, run: (cb) => cb(null, csv(['FlightSimulator2024.exe', 'REX Atmos.exe'])) });
  assert.strictEqual(r.done, false); assert.strictEqual(kills.length, 0, 'MSFS encore lancé : on ne touche à rien');
  r = await closeRexIfSimGone({ force: true, kill, graceMs: 10, run: (cb) => cb(null, csv(['explorer.exe'])) });
  assert.strictEqual(r.done, false);
  r = await closeRexIfSimGone({ force: true, kill, graceMs: 10, run: (cb) => cb(null, csv(['explorer.exe', 'REX Atmos.exe'])) });
  assert.ok(r.done); assert.deepStrictEqual(kills, ['/IM REX Atmos.exe /T']);
  await new Promise((res) => setTimeout(res, 50));
  assert.deepStrictEqual(kills, ['/IM REX Atmos.exe /T', '/IM REX Atmos.exe /T /F'], 'toujours là après le délai : fermeture forcée');
  console.log('REX ATMOS : TOUS LES TESTS PASSENT');
})();
