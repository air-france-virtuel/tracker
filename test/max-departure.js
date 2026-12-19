'use strict';
const assert = require('node:assert/strict');
const D = require('../renderer/departure');
const { answer } = require('../renderer/askmax');
const p = { callsign: 'LAT5324', origin: { icao: 'EGCC', rwy: '23R' }, destination: { icao: 'LFPG' }, generatedAt: 1797454800000, sid: 'SANB1R' };
const packet = { app: 'ATC', schema: 1, departure: { callsign: 'Tricolore 5324', origin: 'EGCC', dest: 'LFPG', generatedAt: p.generatedAt, rwy: '23L', sid: 'SANB1Y' } };
const estimate = { rwy: '23R', source: 'sens' };
const c = D.clearance(p, packet);
assert.equal(c.rwy, '23L');
assert.equal(D.choice(p, estimate, c).rwy, '23L');
assert.equal(D.sidLabel(p, c, '', 'SANB1R'), 'SANB1Y (clairance ATC LAT)');
assert.match(answer('quelle piste au départ', { plan: p, pistes: { dep: estimate }, atcDeparture: c }).text, /23L.*SANB1Y/);
assert.equal(D.clearance({ ...p, generatedAt: p.generatedAt+60000 }, packet), null);
assert.equal(D.clearance({ ...p, callsign: 'LAT5325' }, packet), null);
assert.equal(D.clearance({ ...p, destination: { icao: 'LFPO' } }, packet), null);
assert.equal(D.clearance(p, { ...packet, departure: { ...packet.departure, rwy: '00L' } }), null);
assert.equal(D.choice(p, estimate, null).source, 'estimation');
assert.equal(D.choice(p, estimate, null, { rwy: '23L' }).source, 'instruction de roulage ATC');
assert.equal(D.sidLabel(p, { ...c, sid: '' }, 'SANB1R', 'SANB1R'), 'Non indiquée dans la clairance');
console.log('Max : 23L/SANB1Y clairance > 23R/SANB1R estimation et plan.');
const ap = { ...packet, arrival: { ...packet.departure, rwy: '27R', star: 'BIBA9W', status: 'expected' } };
const arr = D.arrival(p, ap);
assert.equal(arr.rwy, '27R');
assert.equal(D.arrivalLabel(arr), 'annoncée par l’ATC LAT');
assert.match(answer('quelle piste à l’arrivée', { plan: p, pistes: { arr: { rwy: '26L' } }, arrChoice: '26L', atcArrival: arr }).text, /27R.*BIBA9W/);
assert.equal(D.arrival({ ...p, generatedAt: p.generatedAt + 1 }, ap), null);
assert.equal(D.arrival(p, { ...ap, arrival: { ...ap.arrival, status: 'estimate' } }), null);

{
  const flight = {callsign:'LAT1812', origin:{icao:'LFPG'}, destination:{icao:'RJTT'}, generatedAt:1797663000000};
  const base = {callsign:'LAT1812', origin:'LFPG', dest:'RJTT', generatedAt:flight.generatedAt};
  const api = require('../renderer/departure');
  const msg = {app:'ATC', schema:1, arrival:{...base,rwy:'34L', status:'expected', source:'observed',
    previous:'34R', reason:'runway_unavailable'}};
  const result = api.arrival(flight,msg);
  assert.equal(result.rwy,'34L');
  assert.match(api.arrivalLabel(result),/trafic réel/);
  assert.equal(result.previous,'34R');
  assert.equal(result.reason,'piste précédente indisponible');
  const retired = {app:'ATC', schema:1, arrival:null, arrivalUnavailable:{...base, rwy:'34R'}};
  assert.equal(api.arrivalUnavailable(flight,retired).rwy,'34R');
  assert.equal(api.arrivalUnavailable({...flight,generatedAt:1},retired),null);
}
