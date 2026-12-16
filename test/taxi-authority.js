'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseLine } = require('../src/beyondatc');
const js = fs.readFileSync(require.resolve('../renderer/app.js'), 'utf8');
const parts = [
  js.slice(js.indexOf('const planKey = '), js.indexOf('\n', js.indexOf('const planKey = '))),
  js.slice(js.indexOf('S.latClearance = null;'), js.indexOf('async function refreshLatClearance()')),
  js.slice(js.indexOf('S.taxi = {'), js.indexOf('function taxiLiveTelemetry()'))
].join('\n');
const first = { callsign: 'LAT5324', generatedAt: 123, origin: { icao: 'EGCC', rwy: '23R', lat: 53.35, lon: -2.27 }, destination: { icao: 'LFPG', rwy: '27R' } };
const second = { ...first, callsign: 'LAT1234', generatedAt: 124 };
const fields = {}, inputs = [];
const S = { plan: first, pistes: { for: 'ancienne-route', dep: { rwy: '23L' } }, store: { settings: {} } };
const context = {
  S, Date, MaxDeparture: require('../renderer/departure'), $: (k) => fields[k] ||= {},
  afv: { getRoulage: async (...args) => { inputs.push(args); return { ok: true, say: 'Carte', rwy: args[1] }; } },
  taxiLiveTelemetry: () => ({ lat: 53.35, lon: -2.27 }),
  renderTaxi: () => {}
};
vm.createContext(context);
const call = (code) => vm.runInContext(code, context);
call(parts);
(async () => {
  await call("loadTaxi({ side: 'dep' })");
  assert.equal(inputs.at(-1)[1], '', 'pas de route provisoire vers 23L avant la consigne');
  assert.match(fields.taxiSub.textContent, /estimée 23R/);
  assert.equal(inputs.at(-1)[3].source,'simbrief');
  assert.match(fields.taxiSay.textContent, /Attends la consigne/);
  context.packet = parseLine('[Instruction] LAT 5324, taxi to holding point runway 23R');
  assert.equal(call("rememberTaxi({ ...S.plan, callsign: 'LAT1234' }, packet)"), null);
  call("S.taxiAuthority.dep = rememberTaxi(S.plan, packet)");
  for (let i = 0; i < 2; i++) await call("loadTaxi({ side: 'dep' })");
  assert.equal(inputs.at(-1)[1], '23R');
  assert.equal(inputs.at(-1)[3].atc.rwy, '23R');
  assert.equal(inputs.at(-1)[3].source, 'beyondatc');
  assert.equal(inputs.at(-1)[3].preview,false);
  assert.equal(fields.taxiSub.textContent, 'EGCC · piste 23R');

  assert.equal(call("currentTaxiAuthority(S.plan, 'dep', S.taxiAuthority.dep, S.taxiAuthority.dep.at + 40 * 60000)"), null);
  context.second = second;
  call("S.plan = second");
  await call("loadTaxi({ side: 'dep' })");
  assert.equal(inputs.at(-1)[1], '');
  assert.equal(inputs.at(-1)[3].atc, null);

  call("S.store.settings.batcSync = false");
  await call("loadTaxi({ side: 'dep' })");
  assert.equal(inputs.at(-1)[1], '23R', 'mode manuel conserve l’itinéraire estimé sans guidage ATC');
  assert.match(fields.taxiSub.textContent, /estimée 23R/);
  assert.equal(inputs.at(-1)[3].atc, null);
  console.log('OK Tracker : aperçu provisoire, consigne 23R persistante, contrôle par indicatif et plan, et mode manuel');
})().catch((err) => { console.error(err); process.exitCode = 1; });
