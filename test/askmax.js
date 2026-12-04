'use strict';
// Questions à Max pendant le vol : chaque question courante trouve la bonne réponse, avec les données du vol.
const assert = require('assert');
const { answer, fromSpeech: AskMax_fromSpeech } = require('../renderer/askmax');
const now = Date.parse('2026-11-21T12:00:00Z');
const plan = { origin: { icao: 'LFPG', rwy: '27L', name: 'Paris Charles de Gaulle' }, destination: { icao: 'LFMN', rwy: '04R', name: 'Nice Cote d Azur' }, alternate: { icao: 'LFML', name: 'Marseille', rwy: '31R' }, metarAltn: 'LFML 211130Z 31012KT 9999 14/06 Q1020',
  cruiseAlt: 35000, sid: 'OPAL5A', star: 'MERLU1A', transAlt: 5000, transLevel: 5000, steps: [{ alt: 37100, ident: 'BAXOD' }], pax: 162, zfwKg: 61200, towKg: 67900,
  metarDep: 'LFPG 211130Z 27012G22KT 9999 FEW030 08/03 Q1018', metarArr: 'LFMN 211130Z 05006KT CAVOK 15/08 Q1021', tod: {},
  route: 'OPAL5A OPALE UT225 MTL UM728 BAXOD MERLU1A', distanceNm: 372, eteSec: 4920, blockSec: 5700, costIndex: '30', avgWindComp: -12, callsign: 'LAT1234', aircraft: 'A320', registration: 'F-HLAT',
  tafArr: 'TAF LFMN 211100Z 2112/2218 05008KT CAVOK', fuel: { ramp: 7100, taxi: 200, trip: 4300, contingency: 215, alternate: 900, reserve: 1100, extra: 385, landing: 2600 },
  route_points: [{ ident: 'LFPG' }, { ident: 'OPALE', alt: 9000 }, { ident: 'MTL', alt: 35000, fuelKg: 5600, windDir: 268, windKt: 45, oat: -52, eltSec: 2700, name: 'MONTELIMAR', via: 'UT225' }, { ident: 'BAXOD', alt: 37100, fuelKg: 4900, eltSec: 3600 }, { ident: 'LFMN' }] };
const route = { pts: [{ ident: 'MTL', cum: 400 }, { ident: 'BAXOD', cum: 460 }] };
const c = { route, t: { alt: 34980, vs: 0, ias: 275, gs: 460, fuelKg: 6100, hdg: 147.4, lat: 46.2, lon: 4.8, windDir: 270, windKt: 42 }, plan, ops: { remaining: 212, eta: now + 28 * 60000, next: { ident: 'MTL', cum: 400 }, along: 360, fuelPlan: 6400 },
  tod: { distNm: 95, minutes: 12 }, phase: 4, phaseName: 'Croisière', now };
const A = (q) => answer(q, c);
const t = (q, id, re) => { const r = A(q); assert.strictEqual(r.id, id, q + ' → ' + r.id); if (re) assert.ok(re.test(r.text), q + ' : ' + r.text); };
t('Combien de temps reste-t-il ?', 'temps', /28 minutes/);
t('on arrive quand ?', 'eta', /12h28 UTC/);
t('quelle distance avant Nice', 'distance', /212 nautiques/);
t('il reste combien de carburant ?', 'carburant', /6,1 tonnes.*300 kilos de moins/);
t('Quand commence la descente', 'tod', /95 nautiques.*12 minutes/);
t('quelle météo à l’arrivée ?', 'meteo', /METAR de LFMN.*vent du 050, 6 nœuds.*CAVOK.*15 degrés.*QNH 1021/);
t('météo au départ', 'meteo', /LFPG.*rafales 22/);
t('QNH ?', 'qnh', /QNH 1021.*FL50/);
t('quelle piste à l’arrivée', 'piste', /04R/);
t('piste de départ', 'piste', /27L/);
// « départ » tout court : le résumé du départ (piste, horaire, vent, QNH)
{ const g = (q) => answer(q, Object.assign({}, c, { phase: 0, t: null })); for (const q of ['Départ', 'départ ?', 'le départ', 'briefing départ', 'que me conseilles-tu pour le départ ?']) { const r = g(q); assert.strictEqual(r.id, 'briefdep', q + ' → ' + r.id); assert.ok(/27L/.test(r.text) && /QNH 1018/.test(r.text), q + ' : ' + r.text); } }
assert.strictEqual(AskMax_fromSpeech('des parts'), 'départ');
assert.strictEqual(AskMax_fromSpeech('Départs.'), 'départ');
assert.strictEqual(answer(AskMax_fromSpeech('de part'), Object.assign({}, c, { phase: 0 })).id, 'briefdep');
t('météo au départ', 'meteo', /LFPG/);
t('heure de départ ?', 'heuredep');
t('quelle est la STAR', 'star', /MERLU1A/);
t('SID ?', 'sid', /OPAL5A/);
t('dégagement', 'degagement', /LFML.*Marseille/);
t('prochain point ?', 'point', /MTL.*40 nautiques/);
t('les paliers', 'palier', /FL370 à BAXOD/);
t('il y aura t\'il des paliez à montez ?', 'palier', /FL370 à BAXOD/);
t('step climb prévu ?', 'palier', /FL370/);
t('à quelle altitude on est', 'altitude', /niveau 350.*FL350/);
t('vitesse', 'vitesse', /275.*460/);
t('vent à l arrivée', 'vent', /050, 6 nœuds/);
t('combien me reste t il avant le tod', 'tod', /TOD dans 95 nautiques.*12 minutes.*vers \d\dh\d\d UTC/);
t('quel est notre cap', 'cap', /Cap 147/);
t('quel taux de montée', 'vario', /palier|pieds par minute/);
t('le vent actuel', 'ventici', /Vent actuel/);
t('où est-on', 'position', /On est à/);
t('on en est où ?', 'phase', /croisière/);
t('aide', 'aide', /temps restant/);
t('merci Max', 'merci');
t('carburant prévu à BAXOD ?', 'pointroute', /BAXOD.*FL370.*4,9 t.*1 h 00.*100 nautiques/);
t('on passe mtl quand', 'pointroute', /MTL \(montelimar\), sur UT225.*vent prévu 268\/45.*-52 degrés.*45 minutes.*40 nautiques/);
t('quelle est la route', 'route', /LFPG OPAL5A .* LFMN, 372 nautiques/);
t('réserve finale', 'fuelplan', /au bloc 7,1 t.*réserve finale 1,1 t.*extra 0,4 t/);
t('carburant prévu au départ', 'fuelplan', /au bloc 7,1 t/);
t('TAF', 'taf', /TAF LFMN/);
t('cost index', 'cost', /30/);
t('temps de vol prévu', 'duree', /1 h 22.*1 h 35/);
t('vent moyen', 'ventmoyen', /12 nœuds de face/);
t('immatriculation', 'avion', /LAT1234, A320 immatriculé F-HLAT/);
t('météo à LFMN', 'meteo', /LFMN/);
t('donne moi la météo à lfpg', 'meteo', /METAR de LFPG/);
t('vent à LFPG ?', 'vent', /Au départ : vent du 270, 12 nœuds/);
t('qnh lfmn', 'qnh', /LFMN : QNH 1021/);
t('météo à LFML', 'meteo', /LFML/);
t('météo à LEMD', 'autre', /LEMD n’y est pas/);
t('blabla incompréhensible', 'inconnu', /pas compris/);
// sans données : pas de plantage, réponse claire
assert.ok(/plan SimBrief|données/.test(answer('carburant', {}).text + answer('temps restant', {}).text));
assert.ok(!/undefined|NaN/.test(['flaps', 'piste', 'météo', 'transition', 'masse', 'passagers'].map((q) => answer(q, {}).text).join(' ')));
// points de route sans nom (vol de démonstration) : pas de plantage
assert.ok(answer('carburant', { plan: { origin: { icao: 'LFPG' }, destination: { icao: 'LFMN' }, route_points: [{ lat: 1, lon: 2 }, {}] } }).text);
// « avant le TOD » : la réponse parle du TOD, pas de l'arrivée ; « dans » n'est pas pris pour un aéroport
{
  const c = { ops: { eta: Date.now() + 59 * 60000, remaining: 420 }, tod: { distNm: 210, minutes: 27 }, phase: 4, plan: { origin: { icao: 'LFPG' }, destination: { icao: 'LEBL' } } };
  for (const q of ['combien de temps il me reste avant mon tod', 'dans combien de temps je descends', 'temps restant avant le début de descente', 'combien me reste t il avant le tod', 'c est quand le TOD', 'dans combien de temps on descend']) assert.ok(/^TOD dans 210/.test(answer(q, c).text), q);
  assert.ok(/Il reste environ 59 minutes/.test(answer('combien de temps il me reste', c).text));
}
console.log('QUESTIONS À MAX : TOUS LES TESTS PASSENT');

// au TOD et sans plan
assert.ok(/commence la descente/.test(answer('tod', { tod: { distNm: 1, minutes: 0 }, phase: 4 }).text));
assert.ok(/plan SimBrief/.test(answer('tod', { phase: 4 }).text));
assert.strictEqual(answer(AskMax_fromSpeech('combien de temps avant le taude'), { tod: { distNm: 50, minutes: 7 }, phase: 4 }).id, 'tod');
console.log('askmax TOD ok');
// altitude de croisière
for (const q of ['altitude de croisière ?', 'croisière', 'on monte jusqu’où', 'niveau de croisière']) assert.ok(/croisière prévue : FL350.*FL370 à BAXOD/.test(A(q).text), q + ' : ' + A(q).text);
// piste conseillée : départ par défaut au sol, arrivée en vol
const sol = (q, d) => answer(q, Object.assign({}, c, { phase: 0, pistes: { dep: Object.assign({ icao: 'LFPG', planRwy: '27L' }, d) } })).text;
assert.ok(/conseille la piste 27L pour décoller de LFPG.*trafic réel.*plan SimBrief/.test(sol('sur quel piste tu me conseille de décollez', { rwy: '27L', source: 'trafic' })));
assert.ok(/conseille la piste 09R.*autre sens/.test(sol('quelle piste', { rwy: '09R', source: 'vent', reversed: true })));
assert.ok(/27L pour décoller/.test(answer('quelle piste', Object.assign({}, c, { phase: 0 })).text));
assert.ok(/04R pour atterrir/.test(answer('quelle piste', c).text));
const vol = (q, d) => answer(q, Object.assign({}, c, { phase: 4, pistes: { arr: Object.assign({ icao: 'LFMN', planRwy: '04R' }, d) } })).text;
assert.ok(/conseille la piste 04R pour atterrir à LFMN.*trafic réel.*plan SimBrief/.test(vol('sur quelle piste tu me conseilles d’atterrir', { rwy: '04R', source: 'trafic' })));
assert.ok(/conseille la piste 22L pour atterrir.*autre sens/.test(vol('quelle piste à l’arrivez', { rwy: '22L', source: 'vent', reversed: true })));
assert.ok(/pour atterrir à LFMN/.test(answer('piste à l arrivez', Object.assign({}, c, { phase: 0 })).text));
// heures de décollage et d'atterrissage (vol du Planning du jour, sinon SimBrief)
{
  const n0 = Date.parse('2026-11-29T12:00:00Z');
  const pl = { callsign: 'LAT5719', origin: { icao: 'LFPG' }, destination: { icao: 'LICJ' }, schedOut: n0 + 30 * 60000, schedOff: n0 + 45 * 60000, schedOn: n0 + 170 * 60000, schedIn: n0 + 178 * 60000, taxiInSec: 480 };
  const vol = { number: 'LAT5719', from: 'LFPG', to: 'LICJ', depEst: n0 + 25 * 60000, arrEst: n0 + 180 * 60000 };
  const sol = { plan: pl, vol, phase: 0, now: n0 };
  for (const q of ['à quelle heure je dois décollez ?', 'on part à quelle heure', 'quand est-ce qu on décolle']) { const r = answer(q, sol); assert.strictEqual(r.id, 'heuredep', q); assert.ok(/LAT5719.*parking prévu à 12h25 UTC.*25 minutes.*décollage vers 12h40 UTC/.test(r.text), r.text); }
  assert.ok(/atterrissage prévu vers 14h52 UTC.*parking à 15h00 UTC/.test(answer('à quelle heure je dois atterrir', sol).text));
  const air = Object.assign({}, sol, { phase: 4, ops: { eta: n0 + 170 * 60000 } });
  assert.ok(/on se pose vers 14h50 UTC.*dans les temps/.test(answer('heure d atterrissage', air).text));
  assert.ok(/pas à l’heure/.test(answer('à quelle heure on se pose', Object.assign({}, air, { ops: { eta: n0 + 200 * 60000 } })).text));
  assert.ok(/déjà en vol/.test(answer('à quelle heure on décolle', air).text));
  assert.ok(/Planning du jour/.test(answer('à quelle heure on décolle', { now: n0 }).text));
}
assert.ok(/Tu as choisi la piste 22R pour atterrir à LFMN. La piste en service est la 04L/.test(answer('quelle piste à l’arrivée', Object.assign({}, c, { arrChoice: '22R', pistes: { arr: { rwy: '04L' } } })).text));
assert.strictEqual(answer('affiche la carte de roulage', Object.assign({}, c, { phase: 1 })).action, 'taxi');
assert.strictEqual(answer('réaffiche la carte', Object.assign({}, c, { phase: 1 })).action, 'taxi');
// QNH, vent, METAR sans précision : départ au sol, arrivée en vol
const sol0 = Object.assign({}, c, { phase: 0 });
assert.ok(/^À LFPG : QNH 1018/.test(answer('QNH ?', sol0).text), answer('QNH ?', sol0).text);
assert.ok(/LFMN : QNH 1021/.test(answer('QNH à l’arrivée ?', sol0).text));
assert.ok(/METAR de LFPG/.test(answer('météo ?', sol0).text));
assert.ok(/LFMN : QNH 1021/.test(answer('QNH ?', c).text), 'en vol : arrivée');
console.log('askmax croisière + piste ok');
