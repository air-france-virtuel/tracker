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
// altitude / niveau de croisière : le niveau prévu du plan, même au sol sans données de l'avion
t('quelle est l’altitude de croisière ?', 'croisiere', /FL350.*35.000 pieds.*au niveau 350/);
t('quel est notre niveau de croisière', 'croisiere', /FL350/);
t('on monte à quel niveau ?', 'croisiere', /FL350/);
t('c’est quoi le FL de croisière', 'croisiere', /FL350.*FL370 à BAXOD/);
assert.ok(/FL350/.test(answer('altitude de croisière', Object.assign({}, c, { t: null })).text));
assert.ok(/pas de plan SimBrief/.test(answer('altitude de croisière', Object.assign({}, c, { plan: null })).text));
t('quelle altitude ?', 'altitude', /On est à niveau 350/);
// conseil de piste : au sol on parle du départ ; réponse « je te conseille la … »
{
  const pistes = { dep: { icao: 'LFPG', kind: 'dep', rwy: '09R', source: 'trafic', planRwy: '27L', reversed: true }, arr: { icao: 'LFMN', kind: 'arr', rwy: '04R', source: 'vent', planRwy: '04R' } };
  const sol = Object.assign({}, c, { pistes, phase: 0, t: { alt: 300, vs: 0 } }), air = Object.assign({}, c, { pistes, phase: 4 });
  const P = (q, x) => answer(q, x).text;
  assert.ok(/Je te conseille la 09R pour décoller de LFPG.*trafic réel.*27L, dans l’autre sens/.test(P('sur quelle piste tu me conseilles de décoller', sol)), P('sur quelle piste tu me conseilles de décoller', sol));
  assert.ok(/09R pour décoller/.test(P('quelle piste tu me conseilles ?', sol)));
  assert.ok(/04R pour atterrir à LFMN.*face au vent.*aussi celle de ton plan/.test(P('quelle piste tu me conseilles ?', air)));
  assert.ok(/04R pour atterrir/.test(P('quelle piste pour atterrir', sol)));
  assert.ok(/plan SimBrief prévoit la 27L pour décoller de LFPG.*ATIS/.test(P('piste de décollage ?', Object.assign({}, sol, { pistes: null }))));
}
t('Combien de temps reste-t-il ?', 'temps', /28 minutes/);
t('on arrive quand ?', 'eta', /12h28 UTC/);
t('quelle distance avant Nice', 'distance', /212 nautiques/);
t('il reste combien de carburant ?', 'carburant', /6,1 tonnes.*300 kilos de moins/);
t('Quand commence la descente', 'tod', /95 nautiques.*12 minutes/);
t('quelle météo à l’arrivée ?', 'meteo', /LFMN.*vent du 050, 6 nœuds.*CAVOK.*15 degrés.*QNH 1021/);
t('météo au départ', 'meteo', /LFPG.*rafales 22/);
t('QNH ?', 'qnh', /QNH 1021.*FL50/);
t('quelle piste à l’arrivée', 'piste', /04R/);
t('piste de départ', 'piste', /27L/);
t('quelle est la STAR', 'star', /MERLU1A/);
t('SID ?', 'sid', /OPAL5A/);
t('dégagement', 'degagement', /LFML.*Marseille/);
t('prochain point ?', 'point', /MTL.*40 nautiques/);
t('les paliers', 'palier', /FL370 à BAXOD/);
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
t('donne moi la météo à lfpg', 'meteo', /Météo à LFPG/);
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
