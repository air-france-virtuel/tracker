'use strict';
// Carte de roulage : chemin réel sur les taxiways de Toulouse-Blagnac (données OpenStreetMap enregistrées)
const assert = require('assert');
const R = require('../src/roulage');
const d = require('./fixtures/lfbo-osm.json');
const p50 = d.ways.find((w) => w.ref === 'P50');
const start = { lat: p50.g[0][0], lon: p50.g[0][1] };
const r14 = R.route(d, start, { ident: '14R', lat: 43.644121, lon: 1.345931 });
assert.ok(r14.ok, r14.error);
assert.ok(r14.lengthM > 2000 && r14.lengthM < 5000, 'longueur ' + r14.lengthM);
assert.ok(R.distM(r14.end, { lat: 43.644121, lon: 1.345931 }) < 400, 'arrivée près du seuil');
assert.ok(r14.legs.some((l) => / à /.test(l)), 'lignes numérotées regroupées');
const r32 = R.route(d, start, { ident: '32L', lat: 43.618981, lon: 1.372106 });
assert.ok(r32.ok && r32.lengthM < r14.lengthM, 'piste 32L plus proche');
assert.ok(/^Roule via .* piste 32L/.test(R.sentence(r32, '32L')));
const far = R.route(d, { lat: 43.7, lon: 1.5 }, { ident: '14R', lat: 43.644121, lon: 1.345931 });
assert.ok(!far.ok && /trop loin/.test(far.error));
assert.ok(/aeroway/.test(R.query(43.6, 1.36)));
console.log('CARTE DE ROULAGE : TOUS LES TESTS PASSENT');
// roulage à l'arrivée : de la sortie de piste jusqu'à une place de parking
{
  const gp = p50.g[0];
  const data = Object.assign({}, d, { parks: [{ ref: 'F23', lat: gp[0] + 0.0002, lon: gp[1], gate: false }, { ref: 'Z99', lat: 43.70, lon: 1.50 }] });
  const park = R.findPark(data, 'f 23', null);
  assert.ok(park && park.ref === 'F23' && park.asked, 'place demandée trouvée');
  assert.ok(R.findPark(data, '23', null).ref === 'F23', 'numéro seul');
  assert.ok(!R.findPark(data, 'K45', null), 'place inconnue');
  assert.strictEqual(R.findPark(data, '', { lat: gp[0], lon: gp[1] + 0.003 }).ref, 'F23', 'sans précision : la plus centrale');
  const rp = R.route(data, { lat: 43.644121, lon: 1.345931 }, null, { park });
  assert.ok(rp.ok, rp.error);
  assert.ok(R.distM(rp.end, park) < 300, 'arrivée près du parking');
  assert.ok(/jusqu’au parking F23/.test(R.sentence(rp, '')), R.sentence(rp, ''));
  assert.ok(/plus central/.test(R.sentence(R.route(data, { lat: 43.644121, lon: 1.345931 }, null, { park: R.findPark(data, '', { lat: gp[0], lon: gp[1] + 0.003 }) }), '')));
  assert.ok(R.compact({ elements: [{ type: 'node', id: 1, lat: 1, lon: 2, tags: { aeroway: 'parking_position', ref: 'A1' } }] }).parks[0].ref === 'A1');
  console.log('roulage vers le parking : OK');
}
// roulage donné par le contrôle (BeyondATC) : le chemin suit les taxiways dans l'ordre
{
  const thr = { ident: '14R', lat: 43.644121, lon: 1.345931 };
  const exact = R.routeVia(d, start, { via: ['P50', 'P55', 'P60', 'P65', 'P70', 'P90', 'P100', 'P101', 'M11', 'S11'], thr });
  assert.ok(exact.ok && !exact.approx, 'chemin exact');
  assert.ok(Math.abs(exact.lengthM - r14.lengthM) < 50, 'même chemin que le plus court');
  assert.ok(/^Roulage donné par le contrôle : via P50, P55.*S11 jusqu’au point d’arrêt de la piste 14R/.test(R.sentence(exact, '14R')), R.sentence(exact, '14R'));
  const odd = R.routeVia(d, start, { via: ['P50', 'ZZ9', 'M11', 'S11'], thr });
  assert.ok(odd.ok && odd.missing[0] === 'ZZ9' && !/OpenStreetMap/.test(R.sentence(odd, '14R')), 'pas de remarque sur le plan OpenStreetMap');
  // alignement sur une piste (copilote sans BeyondATC) : dans l'axe, à moins de 25 m, dans un sens ou dans l'autre
{
  const { alignedOnRunway } = require('../src/roulage');
  const rw = [{ k: 'rwy', g: [[49.0, 2.50], [49.0, 2.55]] }];
  assert.ok(alignedOnRunway(rw, { lat: 49.0001, lon: 2.52 }, 90) && alignedOnRunway(rw, { lat: 49.0001, lon: 2.52 }, 268));
  assert.ok(!alignedOnRunway(rw, { lat: 49.0001, lon: 2.52 }, 0), 'traversée de piste : pas aligné');
  assert.ok(!alignedOnRunway(rw, { lat: 49.001, lon: 2.52 }, 90), 'taxiway parallèle : pas sur la piste');
  const { distToRunway } = require('../src/roulage');
  const d = distToRunway(rw, { lat: 49.0008, lon: 2.52 }); assert.ok(d > 85 && d < 95, 'point d’attente à ~89 m : ' + d);
}
console.log('roulage du contrôle : OK');
}

{
  const { parseLine } = require('../src/beyondatc');
  const data = {...d, ways:d.ways.map(w=>w.ref==='P55'?{...w,ref:'LINK28'}:w)};
  const order = parseLine('[Instruction] LAT2009, taxi to holding point runway 14R, via P50, LINK 28, P60, P65, P70, P90, P100, P101, M11, S11');
  const route = R.routeVia(data, start, {...order, thr:{ident:'14R',lat:43.644121,lon:1.345931}});
  assert(route.ok && !route.approx && !route.missing.length, 'la voie composée reste sur le tracé');
  assert(route.legs.includes('LINK 28'));
}

// Bordeaux 23, reproduit sans inventer la géométrie de la scène installée :
// le dernier raccord U de 22 m est dans la carte, pas dans la clairance.
{
  const p = i => [44.83 + i * .0002, -.70];
  const links = ['W2','W1','P1','A','U'];
  const arr = p(5), data = {
    ways: links.map((ref,i)=>({n:[i,i+1],g:[p(i),p(i+1)],ref,k:'taxi'})),
    holds: [{id:5,ref:'H23',lat:arr[0],lon:arr[1]}]
  };
  const threshold = {ident:'23',lat:arr[0],lon:arr[1]};
  const order = {via:links.slice(0,-1),holding:'H23',thr:threshold};
  const here = {lat:p(0)[0],lon:p(0)[1]};
  const r = R.routeVia(data,here,order);
  assert.ok(r.ok && r.approx && !r.missing.length);
  assert.deepStrictEqual(r.unconfirmed,['U']);
  assert.deepStrictEqual(r.legs,['W2','W1','P1','A']);
  assert.match(R.sentence(r,'23'),/indicatif.*non confirmé : U/);
  const withU = R.routeVia(data,here,{...order,via:links});
  assert.ok(withU.ok && !withU.approx);
  assert.deepStrictEqual(withU.unconfirmed,[]);
  data.ways[4].ref='';
  const linkOnly = R.routeVia(data,here,order);
  assert.ok(linkOnly.ok && !linkOnly.approx, 'les raccords anonymes restent permis');
}
