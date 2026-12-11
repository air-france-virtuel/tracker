'use strict';
// Essai : un paquet incomplet du simulateur ne doit pas faire planter le tracker.
const assert = require('assert');
const Module = require('module');
const { EventEmitter } = require('events');
const handle = new EventEmitter();
const defs = []; const sets = [];
handle.addToDataDefinition = (id, name) => defs.push([id, name]); handle.setDataOnSimObject = (id, obj, d) => sets.push([id, d.buffer.v]); handle.requestDataOnSimObject = () => {}; handle.close = () => {}; handle.subscribeToSystemEvent = () => {};
const fake = { open: async () => ({ recvOpen: { applicationName: 'MSFS 2024' }, handle }), Protocol: {}, SimConnectDataType: {}, SimConnectPeriod: {}, SimConnectConstants: {}, RawBuffer: class { constructor() { this.v = null; } writeFloat64(v) { this.v = v; } } };
const orig = Module._load;
Module._load = function (req, ...rest) { return req === 'node-simconnect' ? fake : orig.call(this, req, ...rest); };
const { SimLink } = require('../src/sim');
Module._load = orig;
// faux tampon qui imite node-simconnect : 18 nombres puis un texte de 256 octets
function buf(n, bytes) {
  let off = 0; const b = Buffer.alloc(bytes);
  return { readFloat64() { if (off + 8 > bytes) throw new RangeError('Illegal offset'); off += 8; return n; },
    readString256() { if (off + 256 > bytes) throw new RangeError('Illegal offset: 0 <= ' + off + ' (+256) <= ' + bytes); off += 256; return 'Fenix A320'; } };
}
(async () => {
  const s = new SimLink(); const got = [];
  s.on('data', (d) => got.push(d));
  await s.tryConnect();
  assert.strictEqual(s.connected, true);
  handle.emit('simObjectData', { requestID: 1, data: buf(1, 144 + 256) });          // paquet normal
  assert.strictEqual(got.length, 1); assert.strictEqual(got[0].title, 'Fenix A320');
  assert.doesNotThrow(() => handle.emit('simObjectData', { requestID: 1, data: buf(1.05, 144 + 248) })); // texte tronqué (le cas de l'erreur)
  assert.strictEqual(got.length, 2); assert.strictEqual(got[1].title, 'Fenix A320', 'on garde le nom précédent');
  assert.doesNotThrow(() => handle.emit('simObjectData', { requestID: 1, data: buf(1.1, 100) }));      // paquet très court : ignoré
  assert.strictEqual(got.length, 2);
  // données des check-lists (demande à part) : ajoutées au paquet suivant
  handle.emit('simObjectData', { requestID: 2, data: buf(1, 120) });
  handle.emit('simObjectData', { requestID: 1, data: buf(1, 144 + 256) });
  assert.strictEqual(got[got.length - 1].flapsIdx, 1); assert.strictEqual(got[got.length - 1].landLt, true);
  assert.doesNotThrow(() => handle.emit('simObjectData', { requestID: 2, data: buf(1, 20) })); // paquet incomplet : ignoré
  // altitude comme sur l'écran de vol : FL310 affiché alors que l'altitude géométrique est 29 800 ft
  const seq = [1, 0, 1, 1, 1013.25, 0, 1, 29800, 31300, 31000, 3, 100, 98, 52320, 141000]; let ix = 0;
  handle.emit('simObjectData', { requestID: 2, data: { readFloat64: () => seq[ix++] } });
  handle.emit('simObjectData', { requestID: 1, data: { readFloat64: () => 29800, readString256: () => 'PMDG 777' } });
  assert.strictEqual(got[got.length - 1].alt, 31000); assert.strictEqual(got[got.length - 1].altTrue, 29800);
  assert.strictEqual(got[got.length - 1].zuluSec, 52320); assert.strictEqual(Math.round(got[got.length - 1].weightKg), 63957); // heure UTC du simulateur (TOD du Fenix)
  // Fenix : FCU lu (variables L:) et boutons tournés à partir de la dernière valeur lue
  assert.ok(defs.some((d) => d[1] === 'L:N_FCU_ALTITUDE'), 'lecture du FCU demandée avec le Fenix');
  const fx = [35000, 0, 12, 3, 1, 0, 0, 0, 1, 1, 1, 0, 0, 1].concat(new Array(41).fill(0)); let k = 0;
  handle.emit('simObjectData', { requestID: 3, data: { readFloat64: () => fx[k++] } });
  const f = s.fenix(); assert.strictEqual(f.fcuAlt, 35000); assert.strictEqual(f.ap, true); assert.strictEqual(f.parkBrake, true, 'frein de parking du Fenix');
  assert.ok(s.step('E_FCU_ALTITUDE', 20)); assert.ok(s.step('E_FCU_ALTITUDE', 5)); assert.ok(s.step('S_FCU_ALTITUDE', 1));
  assert.deepStrictEqual(sets, [[10, 32], [10, 37], [11, 4]]); // E_FCU_ALTITUDE = 10, S_FCU_ALTITUDE = 11
  assert.ok(!s.step('AUTRE', 1), 'seuls les boutons prévus');
  // autre avion : variables du Fenix à 0 → pas de Fenix
  const z = new Array(55).fill(0); let kz = 0;
  handle.emit('simObjectData', { requestID: 3, data: { readFloat64: () => z[kz++] } });
  assert.strictEqual(s.fenix(), null, 'FCU à 0 : pas de Fenix');
  // avion téléporté (vol quitté, retour au menu) : 30 s sans données ; menu de MSFS (événement « Sim » à 0) : rien non plus
  const n0 = got.length;
  const pos = (lat) => ({ readFloat64: () => lat, readString256: () => 'Fenix A320' });
  s.lastData = null; s.jumpUntil = 0;
  handle.emit('simObjectData', { requestID: 1, data: pos(45) }); handle.emit('simObjectData', { requestID: 1, data: pos(45.01) });
  assert.strictEqual(got.length, n0 + 2);
  handle.emit('simObjectData', { requestID: 1, data: pos(48) }); // 180 NM plus loin d'un coup
  assert.strictEqual(got.length, n0 + 2, 'saut de position : ignoré'); assert.strictEqual(s.lastData, null);
  s.jumpUntil = 0; handle.emit('simObjectData', { requestID: 1, data: pos(48) }); assert.strictEqual(got.length, n0 + 3);
  const ins = []; s.on('insim', (v) => ins.push(v));
  handle.emit('event', { clientEventId: 801, data: 0 }); assert.strictEqual(s.lastData, null);
  assert.deepStrictEqual(ins, [false], 'retour au menu signalé (le tracker annule le vol)');
  handle.emit('simObjectData', { requestID: 1, data: pos(48) }); assert.strictEqual(got.length, n0 + 3, 'au menu : ignoré');
  handle.emit('event', { clientEventId: 801, data: 1 }); handle.emit('simObjectData', { requestID: 1, data: pos(48) }); assert.strictEqual(got.length, n0 + 4);
  // transpondeur : XPNDR_SET en BCD (4521 → 0x4521)
  const evs = []; handle.mapClientEventToSimEvent = (id, n) => evs.push(['map', id, n]); handle.transmitClientEvent = (o, id, data) => evs.push(['tx', id, data]);
  assert.ok(s.setSquawk('4521')); assert.ok(!s.setSquawk('4589'));
  assert.deepStrictEqual(evs, [['map', 800, 'XPNDR_SET'], ['tx', 800, 0x4521]]);
  s.stop();
  console.log('connexion simulateur : OK');
})().catch((e) => { console.error(e); process.exit(1); });
