'use strict';
// Processus principal : fenêtre, connexion au simulateur, moteur du vol et sauvegardes.

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage } = require('electron');
const { SimLink } = require('./sim');
const { FlightEngine, PHASES } = require('./flight');
const { fetchOfp } = require('./simbrief');
const { DemoFlight, demoPlan } = require('./demo');
const { autoUpdater } = require('electron-updater');
const { MaxVoice } = require('./voice');
const { MaxEcoute } = require('./ecoute');
const { Proc } = require('./proc');
const { Pistes } = require('./pistes');
const career = require('./career');
const { Liveries } = require('./liveries');
const ua = require('./ua');
const CHANGELOG = require('./changelog.json');
const achievements = require('./achievements');
const hubs = require('./hub');
const ponct = require('./ponctualite');
const carnet = require('./carnet');
const generateur = require('./generateur');
// programme de la compagnie connu (serveur ou intégré) pour noter la ponctualité ; journal des vols de la compagnie
let companyProgram = require('./lat').BUNDLED.flights;
let onFlightDone = () => {};
let onDayChanged = () => {}; // « Ma journée » a changé : liste Discord mise à jour (branché au démarrage)

const VERSION = require('../package.json').version;

// Filet de sécurité : une erreur imprévue (par exemple un paquet abîmé envoyé par le simulateur)
// est notée dans « erreurs.log » au lieu d'afficher une fenêtre d'erreur et de bloquer le tracker.
// Journal de bugs (journal.log) : à exporter depuis Réglages pour comprendre un problème
let journal = null;
const jlog = (kind, text) => { try { if (!journal) journal = new (require('./journal').Journal)(app.getPath('userData'), VERSION); journal.add(kind, text); } catch (e) { /* rien */ } };
process.on('unhandledRejection', (e) => jlog('erreur', 'promesse : ' + ((e && e.stack) || e)));
{ const ce = console.error.bind(console), cw = console.warn.bind(console);
  console.error = (...a) => { jlog('erreur', a.map((x) => (x && x.stack) || (typeof x === 'object' ? JSON.stringify(x) : x)).join(' ')); ce(...a); };
  console.warn = (...a) => { jlog('alerte', a.join(' ')); cw(...a); }; }
process.on('uncaughtException', (e) => {
  jlog('erreur', 'plantage évité : ' + ((e && e.stack) || e));
  try {
    const f = path.join(app.getPath('userData'), 'erreurs.log');
    fs.appendFileSync(f, new Date().toISOString() + ' v' + VERSION + ' ' + ((e && e.stack) || e) + '\n');
  } catch (err) { /* rien */ }
  console.error(e);
});
let win = null;
const sim = new SimLink();
// Max aux commandes du FCU du Fenix A320 (réglage « Max fait les paliers et la descente »)
const { AutoFcu } = require('./autofcu'); // paliers et descente du plan SimBrief, montées données par BeyondATC
const auto = new AutoFcu(sim);
const { parseAtcAltitude, parseAtcSpeed } = require('./autofcu');
// Copilote d'approche (Fenix A320) : phares, autobrake, volets, train, spoilers
const { Approche } = require('./approche');
const approche = new Approche(sim);
// Copilote complet (Fenix A320) : gestes du pilote qui ne vole pas, du départ à la porte
const { Copilote } = require('./copilote');
const copilote = new Copilote(sim);
let copiloteQnh = null, copiloteLineup = false, copiloteTakeoff = false;
// GSX (n'importe quel avion) : étapes annoncées par Max, durées et passagers dans le rapport
const { GsxWatch } = require('./gsx');
const gsxWatch = new GsxWatch(); // QNH réel à l'arrivée (envoyé par le tracker), alignement autorisé par BeyondATC
// Guidage au roulage jusqu'à la porte (virage par virage), d'après le chemin tracé sur la carte
const { TaxiGuide } = require('./guidage');
let taxiGuide = null, taxiGuideAt = 0;
function startTaxiGuide(r) {
  const g = new TaxiGuide(r);
  if (!g.path.length || g.total < 50) return;
  if (taxiGuide && !taxiGuide.done && taxiGuide.key === g.key) return; // même chemin (carte rouverte) : on garde l'avancement
  taxiGuide = g;
}
function taxiGuideTick(t) {
  if (!taxiGuide || !t) return;
  if (!t.onGround) { taxiGuide = null; return; }
  const now = Date.now(); if (now - taxiGuideAt < 1000) return; taxiGuideAt = now;
  let lines = [];
  try { lines = taxiGuide.update({ lat: t.lat, lon: t.lon, gs: t.gs }); } catch (e) { taxiGuide = null; return; }
  for (const text of lines) { send('auto:say', { text, level: '' }); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'roulage', text }); }
  if (taxiGuide && taxiGuide.done) taxiGuide = null;
}
// Météo d'arrivée dans la page PERF APPR du MCDU (Fenix), entrée par Max avant la descente
let metarArrLive = '', mcduOffered = false, mcduBusy = false;
let airportsPrefetch = () => {};
function mcduValues() {
  const A = require('./approches'), M = require('./mcdu');
  const metar = metarArrLive || (flight && flight.plan && flight.plan.metarArr) || '';
  const x = sim.extra || {};
  return M.apprValues(A.wxOf(metar), Number.isFinite(x.magVar) ? x.magVar : 0);
}
// TOD du Fenix : Max le lit dans le F-PLN du MCDU de droite (côté copilote), en montée et en croisière.
// Plus souvent quand le TOD approche ; sans Fenix ou sans réponse, le tracker garde le TOD de SimBrief.
let fmsTodAt = 0, fmsTodBusy = false, fmsTodSeen = false;
function fmsTodPoll() {
  if (!flight || flight.mode === 'demo' || fmsTodBusy || store.settings.autoApproach !== true || !sim.fenix()) return;
  const e = flight.engine, ph = e.phase, t = sim.lastData;
  if (e.todPassed || !(ph === PHASES.indexOf('Montée') || ph === PHASES.indexOf('Croisière')) || !t || t.onGround || (t.alt || 0) < 15000) return;
  const z = sim.extra && sim.extra.zuluSec; if (!Number.isFinite(z)) return;
  const m = e.todInfo && e.todInfo.minutes;
  const every = m == null || m > 25 ? 180000 : m > 8 ? 60000 : 30000;
  if (Date.now() - fmsTodAt < every) return;
  fmsTodAt = Date.now(); fmsTodBusy = true;
  const fl = flight;
  new (require('./mcdu').FenixMcdu)({ side: 2 }).readTod().then((r) => {
    if (fl !== flight || !r || !r.ok) return;
    const at = Date.now() / 1000;
    if (r.found) {
      const min = require('./mcdu').todMinutes(r.hhmm, sim.extra.zuluSec);
      if (min > -3 && min < 600) { fl.engine.fmsTod = { minutes: min, at }; fmsTodSeen = true; }
    } else if (fmsTodSeen && fl.engine.fmsTod && !fl.engine.fmsTod.gone && fl.engine.fmsTod.minutes - (at - fl.engine.fmsTod.at) / 60 < 5) {
      fl.engine.fmsTod = { gone: true, at }; // le (T/D) a disparu du F-PLN juste après l'heure prévue : TOD passé
    }
  }).catch(() => {}).finally(() => { fmsTodBusy = false; });
}
// Avant la descente (10 min avant le TOD) : Max entre tout seul la météo d'arrivée dans PERF APPR ;
// s'il n'y arrive pas, il réessaie 1 minute après (jusqu'au début de l'approche)
let mcduRetry = null;
function mcduOffer() {
  if (mcduOffered || !flight || flight.mode === 'demo' || store.settings.autoApproach !== true || !sim.fenix()) return;
  const v = mcduValues(); if (!v.qnh && !v.temp && !v.wind) return;
  mcduOffered = true;
  mcduTry(1);
}
function mcduStopRetry() { if (mcduRetry) { clearTimeout(mcduRetry); mcduRetry = null; } }
async function mcduTry(n) {
  mcduRetry = null;
  if (!flight || flight.finished || flight.mode === 'demo' || store.settings.autoApproach !== true || flightPaused) return;
  const ph = flight.engine.phase;
  const last = n > 1 && (ph >= PHASES.indexOf('Approche') || (sim.lastData && sim.lastData.onGround)); // trop tard pour réessayer
  if (n > 1 && last) { send('auto:say', { text: 'Je n’ai pas pu entrer la météo d’arrivée dans le MCDU : fais-le toi-même, page PERF APPR.', level: 'red' }); return; }
  if (n === 1) send('auto:say', { text: 'J’entre la météo d’arrivée dans le MCDU, page PERF APPR. Ne touche pas au MCDU pendant quelques secondes.', level: '' });
  const ok = await mcduEnter(true);
  if (!ok && flight && !flight.finished) {
    mcduRetry = setTimeout(() => mcduTry(n + 1), 60000);
  }
}
async function mcduEnter(auto) {
  if (mcduBusy) return false;
  mcduBusy = true;
  const say = (text, level) => { send('auto:say', { text, level: level || '' }); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'copilote', text }); };
  const again = auto ? ' Je réessaie dans 1 minute.' : ' Fais-le toi-même.';
  try {
    const v = mcduValues();
    if (!v.qnh && !v.temp && !v.wind) { if (!auto) say('Je n’ai pas la météo d’arrivée pour le MCDU.', 'red'); return true; }
    const r = await new (require('./mcdu').FenixMcdu)().enterAppr(v);
    const names = { QNH: 'QNH ' + v.qnh, 'température': 'température ' + v.temp, vent: 'vent ' + v.wind };
    if (r.done.length) say('J’ai entré dans la page APPR : ' + r.done.map((k) => names[k] || k).join(', ') + '.' + (r.failed.length ? ' Je n’ai pas pu entrer : ' + r.failed.join(', ') + '.' + again : ' Vérifie-les.'), r.failed.length ? 'red' : '');
    else say('Je n’ai rien entré dans le MCDU : ' + (r.reason || 'les lignes de la page APPR ne sont pas celles attendues') + '.' + again, 'red');
    return r.ok;
  } catch (e) { say('Je n’ai pas pu utiliser le MCDU.' + again, 'red'); return false; } finally { mcduBusy = false; }
}
// Approche finale prévue (FAF de l'approche conseillée à l'arrivée) donnée à Max pour la descente sous le FL100
let lastArrAdv = null;
function applyFinal() {
  const fd = flight && flight.plan && flight.plan.destination;
  if (!fd || !lastArrAdv || String(fd.icao).toUpperCase() !== lastArrAdv.icao) return;
  const ap = lastArrAdv.adv && lastArrAdv.adv.approach;
  auto.setFinal(ap && ap.fafFt ? { alt: ap.fafFt, fix: ap.faf, label: ap.label, dest: { lat: +fd.lat, lon: +fd.lon, icao: fd.icao } } : null);
}
// Alignement sans BeyondATC : l'avion est sur la piste de départ, dans l'axe, depuis 3 secondes
let depRunways = null, depRunwaysFor = '', depRunwaysLoad = null, alignedSince = 0, holdSince = 0;
function lineupWatch(ph) {
  const o = flight && flight.plan && flight.plan.origin;
  if (!o || !o.icao || ph == null || ph > 1 || copiloteTakeoff) return;
  if (depRunwaysFor !== o.icao && depRunwaysLoad) {
    depRunwaysFor = o.icao; depRunways = null;
    depRunwaysLoad(o.icao, +o.lat, +o.lon).then((d) => { if (depRunwaysFor === o.icao) depRunways = (d.ways || []).filter((w) => w.k === 'rwy'); }).catch(() => { /* pas de plan : seulement « line up » de BeyondATC */ });
  }
  const t = sim.lastData; if (!depRunways || !t || !t.onGround) return;
  // sans BeyondATC : au point d'attente de la piste de départ (40 à 130 m de son axe, avion arrêté, 3 s),
  // le copilote allume les feux de décollage avant l'alignement
  if (!auto.batcSeen && t.engOn && ph === 1) {
    const num = parseInt(String(o.rwy || ''), 10);
    const mine = num ? depRunways.filter((w) => String(w.ref || '').split('/').some((r) => parseInt(r, 10) === num)) : [];
    const d = require('./roulage').distToRunway(mine.length ? mine : depRunways, { lat: t.lat, lon: t.lon });
    if (d >= 40 && d <= 130 && t.gs < 3) { if (!holdSince) holdSince = Date.now(); if (Date.now() - holdSince > 3000) { copiloteLineup = true; copiloteTakeoff = true; return; } }
    else holdSince = 0;
  }
  if (copiloteLineup) return;
  const mv = sim.extra && Number.isFinite(sim.extra.magVar) ? sim.extra.magVar : 0, hdg = t.hdg + mv; // cap magnétique → vrai
  if (require('./roulage').alignedOnRunway(depRunways, { lat: t.lat, lon: t.lon }, hdg)) { if (!alignedSince) alignedSince = Date.now(); if (Date.now() - alignedSince > 3000) copiloteLineup = true; }
  else alignedSince = 0;
}
// Arrivée à la porte : l'avion roule doucement à moins de 60 m d'une place de parking (plan OpenStreetMap de l'arrivée)
// → Max éteint phares, feu de nez et turnoff pour ne pas éblouir le personnel au sol
let arrParks = null, arrParksFor = '', gateSince = 0, copiloteGate = false;
function gateWatch(ph) {
  if (copiloteGate) return;
  const t = sim.lastData, d = flight && flight.plan && flight.plan.destination;
  if (ph !== PHASES.indexOf('Atterrissage') || !t || !t.onGround || !d || !d.icao) { gateSince = 0; return; }
  if (arrParksFor !== d.icao && depRunwaysLoad) {
    arrParksFor = d.icao; arrParks = null;
    depRunwaysLoad(d.icao, +d.lat, +d.lon).then((x) => { if (arrParksFor === d.icao) arrParks = x.parks || []; }).catch(() => { arrParksFor = ''; });
  }
  if (!arrParks || !arrParks.length || t.gs > 12) { gateSince = 0; return; }
  const near = arrParks.some((p) => require('./roulage').distM({ lat: t.lat, lon: t.lon }, p) < 60);
  if (near) { if (!gateSince) gateSince = Date.now(); if (Date.now() - gateSince > 2000) copiloteGate = true; } else gateSince = 0;
}
function copiloteTick() {
  if (!sim.fenix()) return;
  try { lineupWatch(flight && flight.mode !== 'demo' ? flight.engine.phase : null); } catch (e) { /* rien */ }
  try { gateWatch(flight && flight.mode !== 'demo' ? flight.engine.phase : null); } catch (e) { /* rien */ }
  try { copilote.tick(copiloteCtx()); } catch (err) { console.error('copilote :', err); }
}
function copiloteCtx() {
  const ph = flight && flight.mode !== 'demo' ? flight.engine.phase : (copilote.phase >= 7 ? 8 : null); // après la fin du vol : gestes de la porte
  const p = flight && flight.plan;
  return ({ phase: ph, transAlt: p && p.transAlt, transLevel: p && p.transLevel, qnh: copiloteQnh, lineup: copiloteLineup, takeoffClr: copiloteTakeoff, atGate: copiloteGate, planFuel: p && p.fuelPlanKg, gsxPush: gsxWatch.pushing(sim.gsx()), gsxPushDone: gsxWatch.pushDone(sim.gsx()), gsxReady: gsxWatch.said.has('point'), gsxBoarded: gsxWatch.said.has('board-done'), gsxFuelDone: gsxWatch.said.has('fuel-done'), gsxBagsDone: gsxWatch.said.has('bags-done') });
}

// ---------- sauvegarde locale (dossier de l'utilisateur) ----------
const dataDir = () => app.getPath('userData');
const storeFile = () => path.join(dataDir(), 'donnees.json');
const defaults = {
  settings: { pilot: '', simbrief: '', announcements: true, volume: 0.8, hard1: 600, hard2: 900, maxVoice: true, maxVolume: 0.9, closeToTray: true, discord: true, discordFlights: true, chat: true, liveShare: true, maxOverlay: true, maxPos: null, community: '', uaDir: '' },
  fleet: [],
  sounds: {},
  feedback: [],
  career: { accepted: [], active: null }
};
let store = JSON.parse(JSON.stringify(defaults));
function loadStore() {
  try {
    const raw = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
    store = Object.assign({}, defaults, raw, { settings: Object.assign({}, defaults.settings, raw.settings || {}), career: Object.assign({ accepted: [], active: null }, raw.career || {}) });
  } catch (e) { /* premier lancement */ }
}
function saveStore() {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2));
}
const reportsDir = () => path.join(dataDir(), 'rapports');
const soundsDir = () => path.join(dataDir(), 'sons');

function listReports() {
  try {
    return fs.readdirSync(reportsDir()).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 50)
      .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(reportsDir(), f), 'utf8')); } catch (e) { return null; } })
      .filter(Boolean);
  } catch (e) { return []; }
}

// Tous les rapports (pour la carrière), du plus récent au plus ancien.
function allReports() {
  try {
    return fs.readdirSync(reportsDir()).filter((f) => f.endsWith('.json')).sort().reverse()
      .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(reportsDir(), f), 'utf8')); } catch (e) { return null; } })
      .filter(Boolean);
  } catch (e) { return []; }
}
// Lignes volées ces 3 derniers jours (d'après le nom des rapports : 2026-12-03-14-20-05_GCTS-LEPA.json),
// pour que le Planning du jour ne repropose pas la même rotation le lendemain
function recentRoutes(days) {
  const since = Date.now() - (days || 3) * 86400000;
  try {
    return fs.readdirSync(reportsDir()).map((f) => /^(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)_([A-Z0-9]{3,4})-([A-Z0-9]{3,4})\.json$/.exec(f))
      .filter((m) => m && Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) >= since).map((m) => m[7] + '-' + m[8]);
  } catch (e) { return []; }
}
let careerData = null;
const missionsList = () => (careerData && careerData.get('missions.json').data) || [];
// hub du pilote, donné tout seul par le tracker et gardé
function myHub() {
  const h = hubs.assign(store.hub, store.settings && store.settings.pilot);
  if (store.hub !== h) { store.hub = h; try { saveStore(); } catch (e) { /* enregistré au prochain changement */ } }
  return h;
}
const careerState = (now) => {
  const c = career.compute(allReports(), store.career, missionsList(), now || Date.now());
  const hub = myHub(), h = hubs.byIcao(hub);
  c.hub = hub; c.hubName = h ? h.name : hub;
  c.hubFlights = allReports().filter((r) => r.mode !== 'demo' && (r.from === hub || r.to === hub)).length;
  return c;
};

// Remet en service les avions dont la réparation est terminée.
function refreshFleet() {
  const now = Date.now();
  let changed = false;
  for (const a of store.fleet) {
    if (a.repairUntil && a.repairUntil <= now) { a.repairUntil = null; a.reason = ''; a.health = 100; changed = true; }
  }
  if (changed) saveStore();
}

// ---------- vol en cours ----------
let flight = null; // { engine, plan, mode, aircraft, demo, timer, log }
let lastSent = 0;

// ce que le tracker montre ou fait dire à Max est aussi noté dans le journal de bugs
const JOURNAL_CH = { 'auto:say': 'max', 'gsx:event': 'gsx', 'sim:status': 'simu', 'flight:paused': 'vol', 'auto:askDescent': 'max', 'auto:askAppr': 'max', 'batc:taxi': 'beyondatc', 'batc:clearance': 'beyondatc', 'batc:push': 'beyondatc' };
const send = (ch, data) => {
  try {
    if (JOURNAL_CH[ch]) jlog(JOURNAL_CH[ch], ch + ' ' + JSON.stringify(data));
    else if (ch === 'flight:event' && data && !/^(tick)$/.test(data.type)) jlog('vol', JSON.stringify(data));
  } catch (e) { /* rien */ }
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
};

// ---------- scènes des aéroports du jour (comme MSFS Addons Linker) ----------
const scenes = require('./scenes');
function scenesApply(icaos) {
  if (!store.settings || store.settings.scenesAuto === false) return;
  setTimeout(() => {
    try {
      const community = scenes.communityDir();
      if (!community) { send('scenes:changed', { error: 'Je ne trouve pas le dossier Community de MSFS 2024.' }); return; }
      const libs = scenes.libraries(community, store.settings.scenesLib || []);
      if (!libs.length) { send('scenes:changed', { error: 'Je ne trouve pas ta bibliothèque de scènes : choisis-la dans les Réglages.' }); return; }
      store.sceneLinks = store.sceneLinks || [];
      // les scènes d'aéroports qui ne servent plus sont retirées d'abord
      const keep = [...new Set(icaos.filter(Boolean).map((x) => x.toUpperCase()))];
      const rel = scenes.release(store.sceneLinks, keep); store.sceneLinks = rel.left;
      const r = scenes.activate(keep.filter((i) => !store.sceneLinks.some((l) => l.icao === i)), community, scenes.scan(libs), store.sceneLinks, { community: scenes.scan([community], 2) });
      saveStore();
      // scènes en double pour ces aéroports (jeu + Community, ou deux dans le Community) : à désactiver
      let conflicts = []; try { conflicts = scenes.conflicts(keep, path.dirname(community)); } catch (e) { /* rien */ }
      send('scenes:changed', { added: r.added, already: r.already, missing: r.missing, removed: rel.removed, conflicts, simRunning: sim.connected });
    } catch (e) { send('scenes:changed', { error: 'Scènes : ' + ((e && e.message) || e) }); }
  }, 50);
}
function scenesRelease() {
  if (!store.sceneLinks || !store.sceneLinks.length) return;
  try { const r = scenes.release(store.sceneLinks, []); store.sceneLinks = r.left; saveStore(); if (r.removed.length) send('scenes:changed', { removed: r.removed, simRunning: sim.connected }); } catch (e) { /* rien */ }
}

// Vol en pause : le simulateur est fermé ou revenu au menu (plus de données depuis 20 s). Le vol est gardé
// (on peut le reprendre), mais le pilote n'apparaît plus « en vol » chez les autres.
let lastTelemetry = 0, flightPaused = false;
function setPaused(p) {
  if (flightPaused === p) return;
  flightPaused = p;
  if (p && live) live.update(null);
  if (flight) flight.log.push({ time: new Date().toISOString(), type: 'pause', text: p ? 'Simulateur fermé ou au menu : vol en pause' : 'Simulateur de retour : vol repris' });
  if (p) mcduStopRetry(); // simulateur fermé : Max arrête de réessayer au MCDU (et de le dire)
  send('flight:paused', { paused: p });
}
const trackerStart = Date.now();
setInterval(() => {
  if (!flight || flight.mode === 'demo' || flight.finished) { flightPaused = false; return; }
  const quiet = Date.now() - (lastTelemetry || trackerStart) > 20000;
  if (!quiet && sim.connected) return;
  // déjà posé et arrêté (ou presque) quand le simulateur s'est fermé : le vol est terminé
  const e = flight.engine, last = e && e.last;
  if (e && e.phase === PHASES.length - 2 && last && last.onGround && (last.gs || 0) < 5) { finishOnGround('Simulateur fermé après l’arrivée : vol terminé'); return; }
  if (lastTelemetry) setPaused(true);
}, 5000);
// Clôture du vol à l'arrivée sans détection du parking (simulateur fermé à la porte)
function finishOnGround(why) {
  if (!flight || flight.finished) return;
  const now = Date.now() / 1000, ev = [];
  flight.engine.stats.blockOn = flight.engine.stats.blockOn || now;
  flight.engine.setPhase(ev, PHASES.length - 1, now);
  flight.log.push({ time: new Date().toISOString(), type: 'info', text: why });
  for (const e of ev) send('flight:event', e);
  finishFlight();
}

function handleTelemetry(t) {
  lastTelemetry = Date.now();
  if (flight && flight.mode !== 'demo') { const fx = sim.fenix(); if (fx && fx.parkBrake) t.parkBrake = true; } // frein de parking du Fenix
  if (flightPaused) setPaused(false);
  const gx = sim.gsx();
  if (gx && !(flight && flight.mode === 'demo')) for (const e of gsxWatch.update(gx, Date.now(), { planFuel: flight && flight.plan && flight.plan.fuelPlanKg })) { send('gsx:event', e); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'gsx', text: e.text }); }
  copiloteTick();
  if (!(flight && flight.mode === 'demo')) taxiGuideTick(t);
  if (!flight) {
    const now = Date.now();
    if (now - lastSent > 500) { lastSent = now; send('flight:tick', { t, phase: null }); }
    return;
  }
  const evs = flight.engine.update(t, t.time);
  for (const e of evs) {
    flight.log.push({ time: new Date().toISOString(), ...e });
    if (e.type === 'landing') onLanding(e);
    if (flight.mode !== 'demo') {
      if (e.type === 'step') auto.onStep({ ident: e.ident, alt: e.alt });
      if (e.type === 'todNow') auto.onTod(flight.plan);
      if (e.type === 'tod10' || e.type === 'todNow') mcduOffer(); // météo d'arrivée dans le MCDU : Max l'entre tout seul
    }
    send('flight:event', e);
    if (e.type === 'phase' && e.phase === PHASES.length - 1) finishFlight();
    if (e.type === 'phase' && e.phase === 2) discordTakeoff(); // décollage : message sur le Discord de la compagnie
  }
  if (flight.mode !== 'demo' && sim.fenix()) {
    const d = flight.plan && flight.plan.destination;
    try { fmsTodPoll(); } catch (err) { /* rien */ }
    try { approche.tick({ phase: flight.engine.phase, weightKg: sim.extra && sim.extra.weightKg, dest: d && d.lat != null ? { lat: +d.lat, lon: +d.lon } : null }); } catch (err) { console.error('copilote d’approche :', err); }
    // Max aux commandes : descente vers l'approche finale (mode géré) et question pour armer APPR
    try { if (!auto.final) applyFinal(); if (auto.tick(sim.fenix()) === 'appr') { const F = auto.final || {}; send('auto:askAppr', { label: F.label || '', icao: (d && d.icao) || '' }); } } catch (err) { console.error('Max au FCU :', err); }
  }
  saveFlightState(evs.some((e) => e.type === 'phase'));
  if (live && !flight.demo && flight.mode !== 'demo') {
    const p = flight.plan || {};
    live.update({ cs: p.callsign || '', from: (p.origin || {}).icao || '', to: (p.destination || {}).icao || '', ac: p.aircraft || '', reg: flight.aircraft || p.registration || '',
      lat: t.lat, lon: t.lon, alt: Math.round(t.alt || 0), gs: Math.round(t.gs || 0), hdg: Math.round(t.hdg || 0), ph: flight.engine.phase });
  }
  const now = Date.now();
  if (now - lastSent > 200) {
    lastSent = now;
    send('flight:tick', { t, phase: flight.engine.phase, tod: flight.engine.todInfo, stats: flight.engine.report() });
  }
}

// ---------- vol en cours gardé sur le disque : si le tracker est fermé en plein vol, il reprend là où il en était ----------
const resumeFile = () => path.join(dataDir(), 'vol-en-cours.json');
const RESUME_MAX_MS = 12 * 3600000;
let lastResumeSave = 0;
// Discord de la compagnie : « X vient de décoller » dans #vols-en-cours (le serveur Supabase poste le message)
function discordTakeoff() {
  if (!flight || flight.demo || flight.mode === 'demo' || flight.discordSent) return;
  const chat = chatRef;
  if (store.settings.discordFlights === false || store.settings.chat === false || !chat) return;
  flight.discordSent = true;
  const p = flight.plan || {};
  chat.discordTakeoff({ callsign: p.callsign || p.flightNumber || '', dep: (p.origin || {}).icao || '', arr: (p.destination || {}).icao || '',
    aircraft: p.aircraft || '', reg: flight.aircraft || p.registration || '' }).catch(() => {});
}
function saveFlightState(force) {
  if (!flight || flight.finished || flight.demo || flight.mode === 'demo') return;
  const now = Date.now();
  if (!force && now - lastResumeSave < 15000) return;
  lastResumeSave = now;
  const e = flight.engine;
  const state = { at: now, version: VERSION, mode: flight.mode, plan: flight.plan, aircraft: flight.aircraft, missionId: flight.missionId, title: flight.title || '', log: flight.log.slice(-200),
    engine: { phase: e.phase, flags: e.flags, warnAt: e.warnAt, last: e.last, lastAirborne: e.lastAirborne, stats: e.stats, todInfo: e.todInfo } };
  try { fs.writeFileSync(resumeFile() + '.tmp', JSON.stringify(state)); fs.renameSync(resumeFile() + '.tmp', resumeFile()); } catch (err) { /* disque plein ou protégé : tant pis */ }
}
function clearFlightState() { try { fs.unlinkSync(resumeFile()); } catch (e) { /* rien à effacer */ } }
function restoreFlightState() {
  let st = null;
  try { st = JSON.parse(fs.readFileSync(resumeFile(), 'utf8')); } catch (e) { return false; }
  if (!st || st.mode === 'demo' || !st.engine || Date.now() - st.at > RESUME_MAX_MS || st.engine.phase >= PHASES.length - 1) { clearFlightState(); return false; }
  const engine = new FlightEngine({ plan: st.plan, hardLanding: store.settings.hard1, veryHardLanding: store.settings.hard2 });
  Object.assign(engine, st.engine, { since: {} });
  flight = { mode: st.mode, plan: st.plan, aircraft: st.aircraft || '', log: st.log || [], missionId: st.missionId || null, title: st.title, engine, resumed: true };
  try { airportsPrefetch(st.plan); } catch (e) { /* rien */ }
  flight.log.push({ time: new Date().toISOString(), type: 'resume', text: 'Tracker relancé : vol repris' });
  return true;
}

function onLanding(e) {
  if (!flight || !flight.aircraft || e.level === 'normal') return;
  const a = store.fleet.find((x) => x.reg === flight.aircraft);
  if (!a) return;
  const days = e.level === 'tres-dur' ? 5 : 2;
  a.repairUntil = Date.now() + days * 86400000;
  a.reason = 'Atterrissage dur (' + e.rate + ' ft/min)';
  a.health = e.level === 'tres-dur' ? 40 : 65;
  saveStore();
  send('fleet:changed', store.fleet);
  send('flight:event', { type: 'hangar', reg: a.reg, days });
}

function finishFlight() {
  if (!flight || flight.finished) return;
  flight.finished = true;
  clearFlightState();
  if (live) live.update(null);
  const p = flight.plan;
  const rep = Object.assign({
    id: Date.now(),
    date: new Date().toISOString(),
    version: VERSION,
    pilot: store.settings.pilot,
    mode: flight.mode,
    callsign: p ? p.callsign : '',
    flightNumber: p ? p.flightNumber : '',
    registration: p ? p.registration : '',
    from: p ? p.origin.icao : '',
    to: p ? p.destination.icao : '',
    aircraft: flight.aircraft || (p ? p.aircraft : ''),
    simAircraft: flight.title || '',
    planAircraft: p ? p.aircraft : ''
  }, flight.engine.report(), { events: flight.log.filter((x) => x.type !== 'phase' || true).slice(-200) });
  if (flight.missionId) {
    const st = careerState(Date.now());
    const m = st.missions.find((x) => x.id === flight.missionId);
    rep.mission = career.judge(m, rep, m ? m.bonus : 1, store.settings.hard2);
    if (rep.mission && rep.mission.validated) {
      const left = m.gives && (m.validated + 1) < (m.repeat || 1);
      if (!left) {
        store.career.accepted = store.career.accepted.filter((id) => id !== m.id);
        if (store.career.active === m.id) store.career.active = null;
      }
      saveStore();
    }
  }
  // vol choisi dans le générateur du Planning du jour : il compte pour la ponctualité, puis il est marqué fait
  const g = store.genFlight && !store.genFlight.doneAt && store.genFlight.from === rep.from && store.genFlight.to === rep.to ? store.genFlight : null;
  if (g && !rep.flightNumber) rep.flightNumber = g.number;
  { const gs = gsxWatch.stats; if (Object.values(gs).some((v) => v != null)) rep.gsx = Object.assign({}, gs); gsxWatch.next(); }
  try { rep.ponctualite = ponct.check(rep, (g ? [{ number: g.number, from: g.from, to: g.to, dep: g.dep, block: g.block }] : []).concat(companyProgram)); } catch (e) { rep.ponctualite = null; }
  if (g) {
    store.genFlight = Object.assign({}, g, { doneAt: Date.now() });
    // journée : le vol est coché et le suivant devient le vol en cours
    if (Array.isArray(store.genDay)) {
      const i = store.genDay.findIndex((x) => x.key === g.key);
      if (i >= 0) { store.genDay[i].doneAt = Date.now(); if (store.genDay[i + 1]) store.genFlight = Object.assign({}, store.genDay[i + 1], { pickedAt: Date.now() }); }
    }
    // dernier vol de la journée fait : la journée est retirée toute seule du planning
    const dayDone = Array.isArray(store.genDay) && store.genDay.length && store.genDay.every((x) => x.doneAt);
    if (dayDone) { store.genFlight = null; store.genDay = null; store.genDayDate = null; }
    if (dayDone || (!store.genDay && store.genFlight && store.genFlight.doneAt)) setTimeout(scenesRelease, 2000); // scènes de la journée (ou du vol) retirées
    saveStore(); send('gen:changed', { flight: store.genFlight, day: store.genDay || null, dayDone: !!dayDone });
    onDayChanged(); // vol fait : retiré de la liste Discord
  }
  fs.mkdirSync(reportsDir(), { recursive: true });
  const name = rep.date.slice(0, 19).replace(/[:T]/g, '-') + '_' + (rep.from || 'XXXX') + '-' + (rep.to || 'XXXX') + '.json';
  fs.writeFileSync(path.join(reportsDir(), name), JSON.stringify(rep, null, 2));
  send('flight:report', rep);
  if (rep.mode !== 'demo') { try { onFlightDone(rep); } catch (e) { console.error('journal :', e); } }
  if (rep.mission) send('career:changed', careerState());
  // succès débloqués par ce vol
  try {
    const list = achievements.compute(allReports(), careerState());
    const seen = new Set(store.achSeen || []);
    const fresh = list.filter((a) => a.done && !seen.has(a.id));
    if (fresh.length) { store.achSeen = list.filter((a) => a.done).map((a) => a.id); saveStore(); send('ach:new', fresh); }
  } catch (e) { console.error('succès :', e); }
}

function stopFlight(keep) {
  flightPaused = false;
  if (!keep) { copilote.reset(); copiloteLineup = false; copiloteTakeoff = false; alignedSince = 0; holdSince = 0; copiloteGate = false; gateSince = 0; }
  auto.reset(); approche.reset(); mcduOffered = false; mcduStopRetry(); fmsTodAt = 0; fmsTodSeen = false;
  if (flight && flight.timer) clearInterval(flight.timer);
  if (keep) saveFlightState(true); else clearFlightState();
  if (live) live.update(null);
  flight = null;
}

// ---------- mises à jour automatiques (GitHub : air-france-virtuel/tracker) ----------
const upd = { state: 'idle', version: null, percent: 0, notes: '', error: '', failed: null, direct: 'https://github.com/air-france-virtuel/tracker/releases/latest/download/LesAilesTricolores-Tracker-Setup.exe' };
let updInstalling = false;
// Au démarrage : une mise à jour téléchargée lors de la session précédente aurait dû s'installer à la fermeture.
// Si la version n'a pas changé, l'installation a échoué (souvent bloquée par Windows Smart App Control).
function checkPendingUpdate() {
  const p = store.pendingUpdate;
  if (!p || !p.version) return;
  if (p.version !== VERSION) upd.failed = { version: p.version };
  delete store.pendingUpdate; saveStore();
}
function updSend() { send('update:status', upd); }
function setupUpdater() {
  if (!app.isPackaged) { upd.state = 'dev'; return; }
  autoUpdater.allowPrerelease = true; // les trackers bêta (0.x-beta) passent ainsi à la 1.0.0 et aux suivantes
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const notesOf = (info) => {
    const n = info && info.releaseNotes;
    if (!n) return '';
    if (Array.isArray(n)) return n.map((x) => (x.version ? x.version + '\n' : '') + (x.note || '')).join('\n\n');
    return String(n);
  };
  autoUpdater.on('checking-for-update', () => { upd.state = 'checking'; upd.error = ''; updSend(); });
  autoUpdater.on('update-available', (i) => { Object.assign(upd, { state: 'downloading', version: i.version, notes: notesOf(i), percent: 0 }); updSend(); });
  autoUpdater.on('update-not-available', () => { upd.state = 'uptodate'; upd.checkedAt = Date.now(); updSend(); });
  autoUpdater.on('download-progress', (p) => { upd.percent = Math.round(p.percent || 0); updSend(); });
  autoUpdater.on('update-downloaded', (i) => { Object.assign(upd, { state: 'ready', version: i.version, notes: notesOf(i) || upd.notes, percent: 100 }); store.pendingUpdate = { version: i.version, at: Date.now() }; saveStore(); updSend(); });
  autoUpdater.on('error', (e) => {
    if (updInstalling) { updInstalling = false; upd.state = 'blocked'; upd.failed = { version: upd.version }; upd.error = String((e && e.message) || e).split('\n')[0].slice(0, 300); updSend(); return; }
    upd.state = 'error'; upd.error = String((e && e.message) || e).split('\n')[0].slice(0, 300); updSend();
    clearTimeout(retryTimer); retryTimer = setTimeout(check, 15 * 60 * 1000); // nouvel essai dans 15 minutes
  });
  let retryTimer = null;
  function check() { return autoUpdater.checkForUpdates().catch(() => {}); }
  setTimeout(check, 5000);
  setInterval(check, 2 * 60 * 60 * 1000);
}


// ---------- icône près de l'horloge de Windows (zone de notification) ----------
let tray = null;
let quitting = false;
let chatUpdate = () => {};
let chatRef = null; // chat Supabase, pour les messages Discord de la compagnie
let live = null; // pilotes en vol (positions partagées entre pilotes de la compagnie)
let trayState = { flying: false, callsign: '', route: '', phase: '', remaining: '', alt: '', aircraft: '', startedAt: 0, grade: '', plan: false, compact: false };
app.on('before-quit', () => { quitting = true; });
function showMain(tab, action) {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  if (tab || action) {
    const go = () => send('tray:go', { tab: tab || null, action: action || null });
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(go, 300)); else go();
  }
}
function trayMenu() {
  const t = trayState;
  const login = process.platform === 'win32' ? app.getLoginItemSettings().openAtLogin : false;
  return Menu.buildFromTemplate([
    { label: 'Les Ailes Tricolores – Tracker ' + VERSION, enabled: false },
    { label: t.flying ? '✈  ' + [t.callsign, t.route, t.phase, t.remaining].filter(Boolean).join(' · ') : 'Aucun vol en cours', enabled: false },
    { label: sim.connected ? '●  Simulateur connecté' : '○  Simulateur non connecté', enabled: false },
    { type: 'separator' },
    { label: 'Ouvrir le tracker', click: () => showMain() },
    { label: t.flying ? 'Revenir à mon vol' : 'Démarrer un vol', click: () => showMain('vol') },
    { label: 'Briefing de Max', enabled: !!t.plan, click: () => showMain('vol', 'briefing') },
    { label: 'Panneau compact', type: 'checkbox', checked: !!t.compact, click: () => showMain(null, 'compact') },
    { type: 'separator' },
    { label: 'Infos du jour', click: () => showMain('infos') },
    { label: 'Planning du jour', click: () => showMain('planning') },
    { label: 'Ma carrière', click: () => showMain('carriere') },
    { label: 'Missions & rôles', click: () => showMain('missions') },
    { type: 'separator' },
    { label: 'Rechercher une mise à jour', click: () => { showMain('maj'); if (app.isPackaged) autoUpdater.checkForUpdates().catch(() => {}); } },
    { label: 'Réglages', click: () => showMain('reglages') },
    { label: 'Options', submenu: [
      { label: 'Garder le tracker ici quand je ferme la fenêtre', type: 'checkbox', checked: !!store.settings.closeToTray, click: (m) => { store.settings.closeToTray = m.checked; saveStore(); send('settings:changed', store.settings); } },
      { label: 'Lancer le tracker au démarrage de Windows', type: 'checkbox', checked: login, enabled: process.platform === 'win32' && app.isPackaged, click: (m) => { app.setLoginItemSettings({ openAtLogin: m.checked, args: ['--cache'] }); } },
      { label: 'Afficher mon vol sur Discord', type: 'checkbox', checked: !!store.settings.discord, click: (m) => { store.settings.discord = m.checked; saveStore(); discordApply(); send('settings:changed', store.settings); } }
    ] },
    { type: 'separator' },
    { label: 'Quitter le tracker', click: async () => {
      if (t.flying) {
        const r = await dialog.showMessageBox({ type: 'warning', buttons: ['Quitter quand même', 'Annuler'], defaultId: 1, cancelId: 1, title: 'Vol en cours', message: 'Un vol est en cours de suivi.', detail: 'Si tu quittes maintenant, ce vol ne sera pas enregistré.' });
        if (r.response !== 0) return;
      }
      quitting = true; app.quit();
    } }
  ]);
}
function trayRefresh() {
  if (!tray) return;
  const t = trayState;
  const tip = 'Les Ailes Tricolores – Tracker\n' + (t.flying ? [t.callsign, t.route, t.phase, t.remaining].filter(Boolean).join(' · ') : (sim.connected ? 'Simulateur connecté' : 'Simulateur non connecté'));
  tray.setToolTip(tip.slice(0, 127));
  tray.setContextMenu(trayMenu());
}
function createTray() {
  try {
    const ico = path.join(__dirname, '..', 'renderer', 'assets', process.platform === 'win32' ? 'tray.ico' : 'icon.png');
    let img = nativeImage.createFromPath(ico);
    if (process.platform !== 'win32') img = img.resize({ width: 22, height: 22 });
    tray = new Tray(img);
    tray.on('click', () => showMain());
    tray.on('double-click', () => showMain());
    trayRefresh();
  } catch (e) { tray = null; }
}


// ---------- Discord : « Joue à Les Ailes Tricolores » ----------
const discordMod = require('./discord');
const discord = new discordMod.DiscordPresence({ log: (m) => console.log(m) });
const discordCfg = () => (careerData && careerData.get('discord.json').data) || {};
function discordApply() { discord.configure(discordCfg().clientId, store.settings.discord); discordUpdate(); }
let discordLast = '';
function discordUpdate() {
  if (!discord.enabled) return;
  const a = discordMod.buildActivity(trayState, discordCfg());
  const k = JSON.stringify(a);
  if (k !== discordLast) { discordLast = k; discord.set(a); }
}
function discordStop() { try { discord.stop(); } catch (e) { /* rien */ } }

// ---------- fenêtre ----------
function createWindow(hidden) {
  win = new BrowserWindow({
    show: !hidden,
    width: 1360, height: 860, minWidth: 1100, minHeight: 720,
    title: 'Les Ailes Tricolores – Tracker ' + VERSION,
    icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
    backgroundColor: '#F2F4F8',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // la croix range le tracker près de l'horloge de Windows (réglable depuis l'icône)
  win.on('close', (e) => {
    if (quitting || !tray || !store.settings.closeToTray) return;
    e.preventDefault();
    win.hide();
    if (!store.trayHintShown && process.platform === 'win32') {
      store.trayHintShown = true; saveStore();
      try { tray.displayBalloon({ iconType: 'info', title: 'Le tracker reste ouvert', content: 'Il continue près de l’horloge. Clic droit sur l’icône des Ailes Tricolores pour les raccourcis ou pour quitter.' }); } catch (err) { /* rien */ }
    }
  });
  // fermer la fenêtre principale ferme aussi le panneau compact
  win.on('closed', () => { win = null; for (const w of BrowserWindow.getAllWindows()) w.close(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => showMain());

app.whenReady().then(() => {
  loadStore();
  restoreFlightState();
  checkPendingUpdate();
  refreshFleet();

  // ---------- carrière ----------
  careerData = new career.CareerData(path.join(dataDir(), 'carriere'));
  ipcMain.handle('career:get', () => careerState());
  ipcMain.handle('career:accept', (_e, id) => {
    const m = careerState().missions.find((x) => x.id === id);
    if (!m || m.locked) return careerState();
    if (!store.career.accepted.includes(id)) store.career.accepted.push(id);
    store.career.active = id;
    saveStore();
    return careerState();
  });
  ipcMain.handle('career:drop', (_e, id) => {
    store.career.accepted = store.career.accepted.filter((x) => x !== id);
    if (store.career.active === id) store.career.active = null;
    saveStore();
    return careerState();
  });
  ipcMain.handle('career:active', (_e, id) => { store.career.active = id || null; saveStore(); return careerState(); });
  ipcMain.handle('infos:get', () => careerData.get('infos.json'));
  ipcMain.handle('metar:get', async (_e, ids) => {
    const list = [...new Set((ids || []).filter((x) => /^[A-Z]{4}$/.test(x)))].slice(0, 8);
    if (!list.length) return [];
    try {
      const r = await fetch('https://aviationweather.gov/api/data/metar?format=json&ids=' + list.join(','), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      return (Array.isArray(j) ? j : []).map((m) => ({ icao: m.icaoId, raw: m.rawOb, wdir: m.wdir, wspd: m.wspd, temp: m.temp, cat: m.fltCat, time: m.reportTime || m.obsTime, obsMs: m.obsTime ? m.obsTime * 1000 : (m.reportTime ? Date.parse(String(m.reportTime).replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(m.reportTime) ? '' : 'Z')) : null) }));
    } catch (e) { return null; }
  });
  careerData.refresh('discord.json').then(() => discordApply());

  // ---------- chat des pilotes (Supabase) ----------
  const { Chat } = require('./chat');
  const chat = new Chat(dataDir());
  chatRef = chat;
  const chatProfile = () => {
    let grade = ''; try { grade = careerState().gradeName || ''; } catch (e) { /* rien */ }
    chat.setProfile({ pseudo: store.settings.pilot || '', grade, flight: trayState.flying ? [trayState.callsign, trayState.route].filter(Boolean).join(' · ') : '' });
  };
  const { Live } = require('./live');
  live = new Live(chat);
  live.setShare(store.settings.liveShare !== false);
  live.on('list', (l) => send('live:list', l));
  const liveStart = () => { if ((store.settings.pilot || '').trim().length >= 2 && chatCfgOk()) live.start(); };
  setInterval(() => { if (live.ready) live.sync(); }, 30000); // retire les vols sans nouvelles
  chatUpdate = () => { chatProfile(); live.setShare(store.settings.liveShare !== false); liveStart(); if (chat.state === 'nopseudo' && (store.settings.pilot || '').trim().length >= 2) chat.start(); };
  chat.on('status', (st) => send('chat:status', st));
  chat.on('history', (list) => send('chat:history', list));
  chat.on('message', (m) => send('chat:message', m));
  chat.on('removed', (id) => send('chat:removed', id));
  const chatCfg = () => Object.assign({ rules: '' }, careerData.get('chat.json').data || {});
  const chatCfgOk = () => !!chat.cfg;
  const chatInit = () => { chat.configure(chatCfg()); chatProfile(); if (store.settings.chat !== false) chat.start(); liveStart(); };
  chatInit();
  careerData.refresh('chat.json').then(chatInit);
  ipcMain.handle('live:get', () => { liveStart(); return live.status(); });
  ipcMain.handle('chat:get', () => ({ status: chat.status(), messages: chat.visible(), rules: chatCfg().rules || '' }));
  ipcMain.handle('chat:start', () => { chatProfile(); return chat.start(); });
  ipcMain.handle('chat:send', (_e, t) => chat.send(String(t || '')));
  ipcMain.handle('chat:report', (_e, id, why) => chat.report(+id, String(why || '')));
  ipcMain.handle('chat:hide', (_e, id) => chat.hide(+id));
  ipcMain.handle('chat:ban', (_e, uid) => chat.ban(String(uid || '')));
  ipcMain.handle('chat:reports', () => chat.reports());
  // avions de la compagnie (réservation partagée entre pilotes)
  ipcMain.handle('fleet:bookings', () => { chatProfile(); return chat.aircraftList(); });
  ipcMain.handle('fleet:take', (_e, reg, until) => { chatProfile(); return chat.aircraftTake(String(reg || ''), +until || 0); });
  ipcMain.handle('hangar:get', () => { chatProfile(); return chat.hangarGet(); });
  ipcMain.handle('hangar:finish', (_e, o) => { chatProfile(); return chat.finishFlight(o || {}); });
  ipcMain.handle('hangar:admin', (_e, a, reg, v, t) => { chatProfile(); return chat.hangarAdmin(String(a || ''), String(reg || ''), v, t); });
  ipcMain.handle('fleet:release', (_e, reg, maint) => { chatProfile(); return chat.aircraftRelease(String(reg || ''), +maint || 0); });
  Promise.all([careerData.refresh('missions.json'), careerData.refresh('infos.json')])
    .then(() => { send('career:changed', careerState()); send('infos:changed', careerData.get('infos.json')); });

  // ---------- panneau compact (second écran) ----------
  let compact = null;
  ipcMain.handle('compact:open', () => {
    if (compact && !compact.isDestroyed()) { compact.show(); compact.focus(); return true; }
    compact = new BrowserWindow({
      width: 400, height: 840, minWidth: 340, minHeight: 560, alwaysOnTop: true,
      title: 'Les Ailes Tricolores – panneau compact', icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
      backgroundColor: '#0A1E4A', autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    });
    compact.loadFile(path.join(__dirname, '..', 'renderer', 'compact.html'));
    compact.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    compact.on('closed', () => { compact = null; send('compact:state', false); });
    send('compact:state', true);
    return true;
  });
  ipcMain.handle('compact:close', () => { if (compact && !compact.isDestroyed()) compact.close(); return true; });
  ipcMain.handle('compact:pin', (_e, on) => { if (compact && !compact.isDestroyed()) compact.setAlwaysOnTop(!!on); return !!on; });
  ipcMain.on('compact:push', (_e, d) => { if (compact && !compact.isDestroyed()) compact.webContents.send('compact:data', d); });

  // ---------- Max par-dessus le simulateur : le copilote dessiné, sans fenêtre (fond transparent, clics qui traversent) ----------
  let maxWin = null;
  const MAXW = 460, MAXH = 560; // taille du copilote et de ses bulles
  // Max toujours entièrement visible : la fenêtre reste dans l'écran le plus proche (sinon il peut se cacher hors de l'écran)
  function maxClamp(x, y) {
    const { screen } = require('electron');
    const d = screen.getDisplayMatching({ x: Math.round(x), y: Math.round(y), width: MAXW, height: MAXH }), wa = d.workArea;
    return { x: Math.round(Math.min(Math.max(x, wa.x), wa.x + wa.width - MAXW)), y: Math.round(Math.min(Math.max(y, wa.y), wa.y + wa.height - MAXH)) };
  }
  // « Remettre Max en place » : en bas à droite de l'écran principal
  ipcMain.handle('max:reset', () => {
    const { screen } = require('electron'); const wa = screen.getPrimaryDisplay().workArea;
    store.settings.maxPos = null; saveStore();
    if (maxWin && !maxWin.isDestroyed()) { maxWin.taxiPrev = null; maxWin.setBounds({ x: wa.x + wa.width - MAXW - 8, y: wa.y + wa.height - MAXH - 8, width: MAXW, height: MAXH }); maxWin.showInactive(); }
    return true;
  });
  ipcMain.handle('max:open', () => {
    if (maxWin && !maxWin.isDestroyed()) { maxWin.showInactive(); return true; }
    const { screen } = require('electron');
    const wa = screen.getPrimaryDisplay().workArea;
    const p = store.settings.maxPos || {};
    const w = MAXW, h = MAXH;
    const inside = p.v === 2 && p.x != null;
    const at = inside ? maxClamp(p.x, p.y) : { x: wa.x + wa.width - w - 8, y: wa.y + wa.height - h - 8 };
    maxWin = new BrowserWindow({
      width: w, height: h, x: at.x, y: at.y,
      frame: false, transparent: true, resizable: false, skipTaskbar: false, focusable: true,
      alwaysOnTop: true, show: false, hasShadow: false, title: 'Max – copilote', icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    });
    maxWin.setAlwaysOnTop(true, 'screen-saver'); // au-dessus du simulateur (plein écran fenêtré)
    maxWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    maxWin.setIgnoreMouseEvents(true, { forward: true }); // les clics passent au simulateur, sauf sur le copilote et ses bulles
    maxWin.loadFile(path.join(__dirname, '..', 'renderer', 'max.html'));
    maxWin.once('ready-to-show', () => maxWin && maxWin.showInactive()); // ne vole pas le focus au simulateur
    maxWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    maxWin.savePos = () => { if (maxWin && !maxWin.isDestroyed() && !maxWin.taxiPrev) { const b = maxWin.getBounds(); store.settings.maxPos = { v: 2, x: b.x, y: b.y }; saveStore(); } };
    maxWin.on('moved', maxWin.savePos);
    maxWin.on('closed', () => { maxWin = null; send('max:state', false); try { taxiUpdate(null); } catch (e) { /* rien */ } });
    send('max:state', true);
    return true;
  });
  ipcMain.handle('max:close', () => { if (maxWin && !maxWin.isDestroyed()) maxWin.close(); return true; });
  // carte de roulage : dans sa propre fenêtre (déplaçable et redimensionnable, séparée du petit Max)
  let taxiWin = null, taxiLast = null;
  function taxiUpdate(t) {
    taxiLast = t || null;
    if (!taxiLast) { if (taxiWin && !taxiWin.isDestroyed()) taxiWin.close(); return; }
    if (taxiWin && !taxiWin.isDestroyed()) { taxiWin.webContents.send('taxi:data', taxiLast); return; }
    const { screen } = require('electron');
    const wa = screen.getPrimaryDisplay().workArea, p = store.settings.taxiPos || {};
    const inside = p.x != null && screen.getAllDisplays().some((d) => p.x >= d.bounds.x - 50 && p.x < d.bounds.x + d.bounds.width - 50 && p.y >= d.bounds.y - 10 && p.y < d.bounds.y + d.bounds.height - 50);
    const w = Math.max(300, Math.min(1600, p.w || 560)), h = Math.max(260, Math.min(1400, p.h || 520));
    taxiWin = new BrowserWindow({
      width: w, height: h, x: inside ? p.x : wa.x + 20, y: inside ? p.y : wa.y + wa.height - h - 20, minWidth: 280, minHeight: 240,
      frame: false, resizable: true, alwaysOnTop: true, show: false, skipTaskbar: true, title: 'Carte de roulage',
      icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    });
    taxiWin.setAlwaysOnTop(true, 'screen-saver'); // au-dessus du simulateur
    taxiWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    taxiWin.loadFile(path.join(__dirname, '..', 'renderer', 'taxi.html'));
    taxiWin.once('ready-to-show', () => { if (taxiWin && !taxiWin.isDestroyed()) taxiWin.showInactive(); }); // le simulateur garde le focus
    taxiWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const savePos = () => { if (taxiWin && !taxiWin.isDestroyed()) { const b = taxiWin.getBounds(); store.settings.taxiPos = { x: b.x, y: b.y, w: b.width, h: b.height }; saveStore(); } };
    taxiWin.on('moved', savePos); taxiWin.on('resized', savePos);
    taxiWin.on('closed', () => { taxiWin = null; });
  }
  ipcMain.on('max:push', (_e, d) => {
    try { taxiUpdate(d && d.taxi); } catch (e) { /* rien */ }
    if (maxWin && !maxWin.isDestroyed()) maxWin.webContents.send('max:data', Object.assign({}, d, { taxi: null })); // la carte n'est plus collée à Max
  });
  // ---------- briefing de Max détaché : petite fenêtre toujours au-dessus du simulateur ----------
  // le tracker de vol se détache aussi (même fenêtre, sans le bouton Écouter)
  const detWins = { brief: null, vol: null }, detLast = { brief: null, vol: null };
  const detKind = (k) => (k === 'vol' ? 'vol' : 'brief');
  function openBrief(kind) {
    kind = detKind(kind);
    const cur = detWins[kind];
    if (cur && !cur.isDestroyed()) { cur.showInactive(); return; }
    const { screen } = require('electron');
    const posKey = kind === 'vol' ? 'volPos' : 'briefPos';
    const wa = screen.getPrimaryDisplay().workArea, p = store.settings[posKey] || {};
    const inside = p.x != null && screen.getAllDisplays().some((d) => p.x >= d.bounds.x - 50 && p.x < d.bounds.x + d.bounds.width - 50 && p.y >= d.bounds.y - 10 && p.y < d.bounds.y + d.bounds.height - 50);
    const w = Math.max(280, Math.min(900, p.w || (kind === 'vol' ? 340 : 420))), h = Math.max(200, Math.min(1400, p.h || (kind === 'vol' ? 420 : 640)));
    const win = new BrowserWindow({
      width: w, height: h, x: inside ? p.x : wa.x + 16, y: inside ? p.y : wa.y + 80, minWidth: 260, minHeight: 180,
      frame: false, resizable: true, alwaysOnTop: true, show: false, skipTaskbar: false, title: kind === 'vol' ? 'Tracker de vol' : 'Briefing de Max',
      icon: path.join(__dirname, '..', 'renderer', 'assets', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
    });
    detWins[kind] = win;
    win.setAlwaysOnTop(true, 'screen-saver'); // au-dessus du simulateur (plein écran fenêtré)
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'brief.html'), { query: { kind } });
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); }); // ne vole pas le focus au simulateur
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const savePos = () => { if (!win.isDestroyed()) { const b = win.getBounds(); store.settings[posKey] = { x: b.x, y: b.y, w: b.width, h: b.height }; saveStore(); } };
    win.on('moved', savePos); win.on('resized', savePos);
    win.on('closed', () => { detWins[kind] = null; send('brief:closed', kind); });
  }
  ipcMain.on('brief:open', (_e, kind) => openBrief(kind));
  ipcMain.on('brief:push', (_e, d) => {
    if (!d || typeof d.html !== 'string') return;
    const kind = detKind(d.kind), win = detWins[kind];
    detLast[kind] = { sub: String(d.sub || '').slice(0, 200), html: d.html.slice(0, 200000), talking: !!d.talking };
    if (win && !win.isDestroyed()) win.webContents.send('brief:data', detLast[kind]);
  });
  ipcMain.on('brief:action', (_e, a) => {
    if (!a) return;
    const kind = detKind(a.kind), win = detWins[kind];
    if (!win || win.isDestroyed()) return;
    if (a.type === 'ready' && detLast[kind]) win.webContents.send('brief:data', detLast[kind]);
    if (a.type === 'close') win.close();
    if (a.type === 'listen' && kind === 'brief') send('brief:listen', true);
    if (a.type === 'opacity') win.setOpacity(Math.max(0.4, Math.min(1, +a.v || 1)));
  });
  ipcMain.on('max:action', (_e, a) => {
    if (!a || typeof a.type !== 'string') return;
    if (a.type === 'close') { if (maxWin && !maxWin.isDestroyed()) maxWin.close(); return; }
    if (a.type === 'taxiReady') { if (taxiWin && !taxiWin.isDestroyed() && taxiLast) taxiWin.webContents.send('taxi:data', taxiLast); return; }
    if (a.type === 'taxiOpacity') { if (taxiWin && !taxiWin.isDestroyed()) taxiWin.setOpacity(Math.max(0.4, Math.min(1, +a.v || 1))); return; }
    // souris sur le copilote, ses bulles ou la carte : la fenêtre prend les clics ; ailleurs, ils passent au simulateur
    if (a.type === 'mouse' && maxWin && !maxWin.isDestroyed()) { maxWin.setIgnoreMouseEvents(!a.on, { forward: true }); return; }
    // le pilote déplace le copilote en le faisant glisser
    if (a.type === 'moveBy' && maxWin && !maxWin.isDestroyed()) {
      const b = maxWin.getBounds(); const dx = Math.round(+a.dx || 0), dy = Math.round(+a.dy || 0);
      if (Math.abs(dx) < 4000 && Math.abs(dy) < 4000) {
        const c = maxWin.taxiPrev ? { x: b.x + dx, y: b.y + dy } : maxClamp(b.x + dx, b.y + dy); // jamais hors de l'écran
        maxWin.setPosition(c.x, c.y);
        // carte de roulage ouverte : la taille d'avant suit le déplacement (le copilote reste là où on l'a mis après le roulage)
        if (maxWin.taxiPrev) maxWin.taxiPrev = Object.assign({}, maxWin.taxiPrev, { x: maxWin.taxiPrev.x + dx, y: maxWin.taxiPrev.y + dy });
      }
      if (a.end) {
        if (maxWin.taxiPrev) { store.settings.maxPos = { v: 2, x: maxWin.taxiPrev.x, y: maxWin.taxiPrev.y }; saveStore(); } else maxWin.savePos();
      }
      return;
    }
    // carte de roulage à côté du copilote : la fenêtre grandit le temps du roulage (vers le haut et la gauche), puis reprend sa taille
    if (a.type === 'taxiSize' && maxWin && !maxWin.isDestroyed()) {
      const { screen } = require('electron');
      const b = maxWin.getBounds();
      if (a.on) {
        if (!maxWin.taxiPrev) maxWin.taxiPrev = b;
        const p = maxWin.taxiPrev, wa = screen.getDisplayMatching(b).workArea;
        const w = Math.min(wa.width - 20, a.big ? 1040 : 820), h = Math.min(wa.height - 20, a.big ? 760 : MAXH);
        const x = Math.min(Math.max(wa.x, p.x + p.width - w), wa.x + wa.width - w), y = Math.min(Math.max(wa.y, p.y + p.height - h), wa.y + wa.height - h);
        maxWin.setBounds({ x, y, width: w, height: h });
      } else if (maxWin.taxiPrev) {
        const p = maxWin.taxiPrev; maxWin.taxiPrev = null;
        maxWin.setBounds(p);
      }
      return;
    }
    send('max:action', a); // la check-list et la voix sont gérées par le tracker principal
  });

  // ---------- radar météo (RainViewer, dernière image disponible) ----------
  let radarCache = null;
  ipcMain.handle('radar:get', async () => {
    if (radarCache && Date.now() - radarCache.at < 5 * 60 * 1000) return radarCache.data;
    try {
      const r = await fetch('https://api.rainviewer.com/public/weather-maps.json', { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      const past = (j.radar && j.radar.past) || [];
      const last = past[past.length - 1];
      if (!last || !j.host) throw new Error('vide');
      radarCache = { at: Date.now(), data: { host: j.host, path: last.path, time: last.time * 1000 } };
      return radarCache.data;
    } catch (e) { return null; }
  });

  // ---------- vols de la compagnie Les Ailes Tricolores ----------
  const lat = require('./lat');
  const myDay = new lat.MyDay(path.join(dataDir(), 'planning'));
  let prog = { at: 0, list: lat.BUNDLED.flights, source: 'intégré', admin: false };
  async function program(force) {
    if (!force && Date.now() - prog.at < 10 * 60 * 1000) return prog;
    chatProfile();
    const r = await chat.flightsProgram();
    if (r.ok && r.list.length) { prog = { at: Date.now(), list: lat.fromRows(r.list), rows: r.list, source: 'serveur', admin: r.admin }; companyProgram = prog.list; }
    else prog = Object.assign({}, prog, { at: Date.now() - 8 * 60 * 1000, error: r.ok ? '' : r.error }); // nouvel essai dans 2 min
    return prog;
  }
  async function companyDay(force) {
    const p = await program(force);
    const now = Date.now();
    return { day: lat.dayKey(now), flights: lat.dayFlights(p.list, now), mine: myDay.get(now), airports: lat.BUNDLED.airports,
      source: { name: p.source === 'serveur' ? 'programme de la compagnie' : 'programme intégré au tracker', generatedAt: p.at || now }, admin: !!p.admin, error: p.error || '' };
  }
  ipcMain.handle('planning:get', (_e, refresh) => companyDay(!!refresh));
  ipcMain.handle('planning:toggle', async (_e, key) => { myDay.toggle(String(key || ''), Date.now()); return companyDay(false); });
  // direction : ajouter / modifier / retirer un vol du programme
  ipcMain.handle('flights:rows', async () => { const p = await program(true); return { admin: !!p.admin, rows: p.rows || [], source: p.source, error: p.error || '' }; });
  ipcMain.handle('flights:save', async (_e, f) => { const r = await chat.flightSave(f || {}); if (r.ok) await program(true); return r; });
  // statistiques de la compagnie : chaque vol terminé part dans le journal commun (file d'attente si pas de réseau)
  let logBusy = false;
  async function flushLog() {
    if (logBusy || store.settings.chat === false || !(store.flightLogQueue || []).length) return;
    logBusy = true;
    try {
      chatProfile();
      while ((store.flightLogQueue || []).length) {
        const r = await chat.logFlight(store.flightLogQueue[0]);
        if (!r.ok && !/aéroports inconnus|pilote inconnu|check constraint|violates/i.test(r.error || '')) break; // réseau : on réessaiera
        store.flightLogQueue.shift(); saveStore();
      }
    } finally { logBusy = false; }
  }
  onFlightDone = (rep) => {
    const keep = ['date', 'flightNumber', 'callsign', 'from', 'to', 'aircraft', 'planAircraft', 'blockMinutes', 'flightMinutes', 'landingRate', 'ponctualite'];
    store.flightLogQueue = (store.flightLogQueue || []).concat([Object.assign(Object.fromEntries(keep.map((k) => [k, rep[k]])), { discord: store.settings.discordFlights !== false })]).slice(-30);
    saveStore();
    setTimeout(flushLog, 3000);
  };
  setTimeout(flushLog, 20000);
  setInterval(flushLog, 15 * 60 * 1000);
  ipcMain.handle('stats:get', async () => { chatProfile(); flushLog(); return chat.companyStats(); });

  // générateur de vols du Planning du jour
  // Discord : la rotation du jour de chaque avion de la compagnie (court ou moyen-courrier selon l'avion et le jour),
  // envoyée par Planning du jour ; la journée choisie par le pilote remplace celle de son avion
  let genShown = null;
  const CAT_NAME = { court: 'Court-courrier', moyen: 'Moyen-courrier', long: 'Long-courrier' };
  const shown = (_o, r) => r;
  ipcMain.handle('gen:fleet', (_e, list) => {
    const ok = (x) => x && /^[A-Z0-9-]{3,10}$/.test(String(x.reg || '')) && CAT_NAME[x.cat] && /^[A-Z0-9]{3,4}$/.test(String(x.from || ''));
    store.genFleet = (Array.isArray(list) ? list : []).filter(ok).slice(0, 12).map((x) => ({ reg: x.reg, type: String(x.type || 'A320').slice(0, 6), cat: x.cat, from: x.from, seed: Number.isInteger(x.seed) ? x.seed : 0 }));
    saveStore(); regenShown(); return true;
  });
  async function regenShown() {
    const fleet = store.genFleet || []; if (!fleet.length) return;
    try {
      const p = await program(false);
      const flights = [];
      // chaque avion : une rotation du jour pour chaque catégorie qu'il peut faire (A320 : court et moyen ; 777 : moyen et long)
      const CATS = { A320: ['court', 'moyen'], B77W: ['moyen', 'long'] };
      for (const a of fleet) {
        for (const cat of CATS[a.type] || ['court', 'moyen']) {
          const r = generateur.day({ type: a.type, cat, from: a.from, seed: a.seed || 0, // même rotation que dans Planning du jour
            now: Date.now(), program: p.list, airports: lat.BUNDLED.airports, recent: recentRoutes(3), hub: myHub() });
          if (r && r.ok) for (const f of r.legs || []) flights.push(Object.assign({}, f, { reg: a.reg, cat, grp: a.reg + ' · ' + CAT_NAME[cat] }));
        }
      }
      genShown = { flights };
      onDayChanged();
    } catch (e) { /* rien : la liste reste celle d'avant */ }
  }
  setInterval(regenShown, 60 * 60 * 1000); // toutes les heures (et au changement de jour, nouvelles catégories)
  ipcMain.handle('gen:flights', async (_e, o) => { const p = await program(false); return shown(o, generateur.generate(Object.assign({}, o || {}, { now: Date.now(), program: p.list, airports: lat.BUNDLED.airports, recent: recentRoutes(3), hub: myHub() })), 'vol'); });
  ipcMain.handle('gen:day', async (_e, o) => { const p = await program(false); return shown(o, generateur.day(Object.assign({}, o || {}, { now: Date.now(), program: p.list, airports: lat.BUNDLED.airports, recent: recentRoutes(3), hub: myHub() })), 'jour'); });
  // date locale du PC (AAAA-MM-JJ)
  const localDate = (t) => { const d = t ? new Date(t) : new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  ipcMain.handle('scenes:status', () => {
    const community = scenes.communityDir();
    return { community, libs: community ? scenes.libraries(community, store.settings.scenesLib || []) : [], linked: (store.sceneLinks || []).map((l) => ({ icao: l.icao, name: l.name })) };
  });
  // vérification des conflits pour les aéroports de la journée (ou du vol) en cours
  ipcMain.handle('scenes:check', () => {
    const root = scenes.packagesRoot();
    if (!root) return { error: 'Je ne trouve pas le dossier des paquets de MSFS 2024.' };
    const icaos = store.genDay ? store.genDay.flatMap((f) => [f.from, f.to]) : store.genFlight ? [store.genFlight.from, store.genFlight.to] : [];
    if (!icaos.length) return { error: 'Choisis d’abord une journée ou un vol : je vérifie les scènes de ses aéroports.' };
    return { conflicts: scenes.conflicts(icaos, root), icaos: [...new Set(icaos)] };
  });
  ipcMain.handle('scenes:chooseLib', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Dossier de ta bibliothèque de scènes (celle d’Addons Linker)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.settings.scenesLib = [...new Set([...(store.settings.scenesLib || []), r.filePaths[0]])];
    saveStore();
    if (store.genDay) scenesApply(store.genDay.flatMap((f) => [f.from, f.to])); else if (store.genFlight && !store.genFlight.doneAt) scenesApply([store.genFlight.from, store.genFlight.to]);
    return store.settings.scenesLib;
  });
  ipcMain.handle('gen:get', () => ({ flight: store.genFlight || null, day: store.genDay || null, airports: lat.BUNDLED.airports, hub: myHub(), hubName: (hubs.byIcao(myHub()) || {}).short || myHub(),
    dayDate: store.genDayDate || (store.genDay && store.genFlight && store.genFlight.pickedAt ? localDate(store.genFlight.pickedAt) : null), today: localDate() }));
  // « Ma journée » sur Discord (#planning-du-jour) : les vols qui restent à faire, envoyés quand la journée change
  // ce qui s'affiche : les rotations du jour de chaque avion, une par catégorie (la journée choisie remplace celle de sa catégorie)
  let dayTimer = null; let daySent = '';
  function discordDayList() {
    if (store.settings.discordFlights === false) return { list: [], label: '' };
    const mine = Array.isArray(store.genDay) ? store.genDay.filter((f) => !f.doneAt) : store.genFlight && !store.genFlight.doneAt ? [store.genFlight] : [];
    const myReg = mine.length ? mine[0].reg || '' : '';
    const myCat = CAT_NAME[(mine[0] || {}).cat] ? ' · ' + CAT_NAME[mine[0].cat] : '';
    if (genShown && genShown.flights.length) {
      // rotations de tous les avions ; celle de l'avion du pilote remplacée par sa journée (vols restant à faire)
      const myCatKey = (mine[0] || {}).cat;
      const others = genShown.flights.filter((f) => !myReg || f.reg !== myReg || (myCatKey && f.cat !== myCatKey)); // l'autre catégorie de ton avion reste affichée
      const my = mine.map((f) => Object.assign({}, f, { grp: (myReg || 'Mon avion') + ' · ma journée' + myCat }));
      return { list: my.concat(others), label: 'Rotations du jour' };
    }
    if (Array.isArray(store.genDay)) return { list: mine, label: 'Ma journée' + myCat };
    if (mine.length) return { list: mine, label: 'Mon vol' + myCat };
    return { list: [], label: '' };
  }
  function discordDayPush() {
    clearTimeout(dayTimer);
    dayTimer = setTimeout(async () => {
      if (store.settings.chat === false) return;
      const d = discordDayList();
      const key = JSON.stringify([d.label, d.list.map((f) => [f.number, f.from, f.to, f.depEst, f.reg, f.grp])]);
      if (key === daySent) return; // rien n'a changé : pas de nouveau message
      try { chatProfile(); const r = await chat.discordDay(d.list, d.label); if (r.ok) daySent = key; } catch (e) { /* Discord indisponible : la liste se refera au prochain changement */ }
    }, 2500);
  }
  onDayChanged = discordDayPush;
  setTimeout(async () => { if (!genShown) await regenShown(); discordDayPush(); }, 15000); // au lancement : la liste Discord reprend la journée en cours (ou la dernière catégorie choisie)
  // journée complète : tous les vols sont gardés, le premier devient le vol en cours
  ipcMain.handle('gen:pickDay', (_e, legs) => {
    const k = ['key', 'number', 'from', 'to', 'fromName', 'toName', 'distKm', 'cat', 'type', 'model', 'blockMin', 'depEst', 'arrEst', 'dep', 'block', 'reg', 'toHub'];
    store.genDay = Array.isArray(legs) && legs.length ? legs.slice(0, 8).map((f) => Object.fromEntries(k.map((x) => [x, f[x]]))) : null;
    store.genFlight = store.genDay ? Object.assign({}, store.genDay[0], { pickedAt: Date.now() }) : null;
    store.genDayDate = store.genDay ? localDate() : null; // jour de la journée : le lendemain, une journée pas finie est remplacée
    saveStore();
    if (store.genDay) scenesApply(store.genDay.flatMap((f) => [f.from, f.to])); else scenesRelease();
    discordDayPush();
    return { flight: store.genFlight, day: store.genDay, dayDate: store.genDayDate };
  });
  ipcMain.handle('gen:pick', (_e, f) => {
    if (f && typeof f === 'object') {
      const k = ['key', 'number', 'from', 'to', 'fromName', 'toName', 'distKm', 'cat', 'type', 'model', 'blockMin', 'depEst', 'arrEst', 'dep', 'block', 'reg', 'toHub'];
      store.genFlight = Object.assign(Object.fromEntries(k.map((x) => [x, f[x]])), { pickedAt: Date.now() });
    } else store.genFlight = null;
    store.genDay = null; store.genDayDate = null; // un vol seul remplace une journée
    saveStore();
    if (store.genFlight) scenesApply([store.genFlight.from, store.genFlight.to]); else scenesRelease();
    discordDayPush();
    return store.genFlight;
  });

  // carnet de vol imprimable (PDF)
  ipcMain.handle('logbook:pdf', async () => {
    const reports = allReports().filter((r) => r.mode !== 'demo');
    let grade = ''; try { grade = careerState().gradeName || ''; } catch (e) { /* rien */ }
    let logo = ''; try { logo = 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '..', 'renderer', 'assets', 'icon.png')).toString('base64'); } catch (e) { /* sans logo */ }
    const pilot = (store.settings.pilot || '').trim();
    const html = carnet.html(reports, { pilot, grade, logo, program: companyProgram });
    const tmp = path.join(app.getPath('temp'), 'carnet-lat-' + Date.now() + '.html');
    fs.writeFileSync(tmp, html);
    const pw = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
    try {
      await pw.loadFile(tmp);
      const pdf = await pw.webContents.printToPDF({ landscape: true, pageSize: 'A4', printBackground: true, displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: '<div style="font-size:8px;color:#5B667D;width:100%;padding:0 12mm;display:flex;justify-content:space-between;font-family:Segoe UI,Arial"><span>Les Ailes Tricolores · carnet de vol de ' + pilot.replace(/[<>&"]/g, '') + '</span><span>Page <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
        margins: { top: 0.5, bottom: 0.6, left: 0.45, right: 0.45 } });
      const def = path.join(app.getPath('documents'), 'Carnet de vol LAT ' + new Date().toISOString().slice(0, 10) + '.pdf');
      const r = await dialog.showSaveDialog(win, { title: 'Enregistrer le carnet de vol', defaultPath: def, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(r.filePath, pdf);
      shell.openPath(r.filePath);
      return { ok: true, path: r.filePath, flights: reports.length };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    finally { try { pw.destroy(); } catch (e) { /* rien */ } try { fs.unlinkSync(tmp); } catch (e) { /* rien */ } }
  });
  ipcMain.handle('flights:remove', async (_e, n) => { const r = await chat.flightRemove(String(n || '')); if (r.ok) await program(true); return r; });

  // ---------- voix de Max ----------
  const voice = new MaxVoice(path.join(dataDir(), 'voix'));
  voice.on('status', (s) => send('voice:status', s));
  // Ancienne voix (Kokoro) installée : la nouvelle voix de Max (Pierre 25 ans) s'installe toute seule à sa place
  try { if (!voice.status().installed && fs.existsSync(path.join(dataDir(), 'voix', 'kokoro-v1.0.onnx'))) setTimeout(() => voice.download(), 8000); } catch (e) { /* rien */ }
  ipcMain.handle('voice:status', () => voice.status());
  ipcMain.handle('voice:download', () => voice.download());
  // La voix tourne dans son propre processus, fermé après 3 minutes sans parler : la mémoire est rendue à Windows.
  const voiceProc = new Proc(path.join(__dirname, 'voice-worker.js'), [path.join(dataDir(), 'voix')], 3 * 60000, 'Voix de Max');
  ipcMain.handle('voice:speak', async (_e, text, force) => {
    if (!force && !store.settings.maxVoice) return null;
    if (!voice.status().installed) return null;
    try { return await voiceProc.call({ text: String(text || '').slice(0, 600) }); } catch (e) {
      const msg = String((e && e.message) || e);
      try { fs.appendFileSync(path.join(app.getPath('userData'), 'erreurs.log'), new Date().toISOString() + ' v' + VERSION + ' voix de Max : ' + msg + '\n'); } catch (err) { /* rien */ }
      console.error('voix de Max :', e);
      return force ? { error: msg } : null; // l'essai « Écouter Max » affiche la cause
    }
  });
  ipcMain.handle('voice:preload', () => { if (store.settings.maxVoice && voice.status().installed) voiceProc.post({ warm: true }); return true; });
  ipcMain.handle('voice:remove', () => { voiceProc.stop(); return voice.remove(); });

  // ---------- pistes en service (trafic réel, NOTAM, vent) ----------
  const pistes = new Pistes(path.join(dataDir(), 'pistes'), (u, o) => require('electron').net.fetch(u, o));
  const pisteCache = new Map();
  // NOTAM réels d'un aéroport (site NOTAM de la FAA, sans compte), gardés 30 minutes ; null si indisponible
  const notamCache = new Map();
  const liveNotams = async (icao) => {
    icao = String(icao || '').toUpperCase(); if (!/^[A-Z0-9]{4}$/.test(icao)) return null;
    const c = notamCache.get(icao); if (c && Date.now() - c.at < 30 * 60000) return c.list;
    try {
      const r = await fetch('https://notams.aim.faa.gov/notamSearch/search', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LAT-Tracker' },
        body: 'searchType=0&designatorsForLocation=' + icao + '&offset=0&notamsOnly=false&radius=10', signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      if (!j || !Array.isArray(j.notamList)) throw new Error('réponse inattendue');
      const list = require('./pistes').parseFaaNotams(j);
      notamCache.set(icao, { at: Date.now(), list });
      return list;
    } catch (e) { return c ? c.list : null; }
  };
  ipcMain.handle('pistes:get', async (_e, plan, force) => {
    if (!plan || !plan.origin || !plan.destination) return null;
    const one = async (ap, metar, kind) => {
      const key = ap.icao + kind;
      const c = pisteCache.get(key);
      if (!force && c && Date.now() - c.at < 5 * 60000) return c;
      const live = await liveNotams(ap.icao);
      try { const d = await pistes.active(Object.assign({}, ap, { metar }, live ? { notams: live } : {}), kind); d.notamSource = live ? 'live' : 'simbrief'; pisteCache.set(key, d); return d; } catch (e) { return { icao: ap.icao, kind, rwy: null, error: String((e && e.message) || e) }; }
    };
    const [dep, arr] = await Promise.all([one(plan.origin, plan.metarDep, 'dep'), one(plan.destination, plan.metarArr, 'arr')]);
    return { dep, arr };
  });

  // Pistes fermées par NOTAM au départ, à l'arrivée et au dégagement : NOTAM réels (FAA), sinon ceux du dossier SimBrief
  ipcMain.handle('notams:closed', async (_e, plan) => {
    if (!plan || !plan.origin) return null;
    let csv = null; try { csv = await pistes.base(); } catch (e) { csv = null; }
    const { runwayEnds: ends, closedList } = require('./pistes');
    const one = async (ap) => {
      if (!ap || !ap.icao) return null;
      const live = await liveNotams(ap.icao);
      const list = live || ap.notams || [];
      return { icao: ap.icao, source: live ? 'live' : 'simbrief', list: closedList(list, csv ? ends(csv, ap.icao) : []), notams: list.length };
    };
    const [dep, arr, altn] = await Promise.all([one(plan.origin), one(plan.destination), one(plan.alternate)]);
    return { dep, arr, altn };
  });

  // ---------- carte de roulage de Max (OpenStreetMap) ----------
  const roulageMod = require('./roulage');
  const { runwayEnds } = require('./pistes');
  const roulage = new roulageMod.Roulage(path.join(dataDir(), 'roulage'), (u, o) => require('electron').net.fetch(u, o));
  depRunwaysLoad = (icao, lat, lon) => roulage.airport(icao, lat, lon); // pistes de départ, pour l'alignement sans BeyondATC
  // plans des aéroports de départ et d'arrivée chargés dès le début du vol (gardés 30 jours sur le PC) :
  // la carte de roulage est prête à l'arrivée même si OpenStreetMap est saturé à ce moment-là ; nouvel essai toutes les 3 minutes
  airportsPrefetch = (plan) => {
    const aps = [plan && plan.origin, plan && plan.destination].filter((a) => a && /^[A-Z0-9]{4}$/.test(a.icao || '') && isFinite(+a.lat) && isFinite(+a.lon));
    const fl = flight;
    const go = (a, n) => roulage.airport(a.icao, +a.lat, +a.lon).catch(() => { if (n < 20 && flight === fl && fl) setTimeout(() => go(a, n + 1), 180000); });
    aps.forEach((a, i) => setTimeout(() => go(a, 1), 2000 + i * 5000));
  };
  ipcMain.handle('app:show', () => { showMain(); return true; });
  // ap : { icao, lat, lon } ; rwy : piste de départ (ex. 27L) ; pos : position de l'avion (facultative)
  // opts.to = 'park' : roulage à l'arrivée jusqu'au parking (opts.park = place demandée, ex. « F23 »)
  ipcMain.handle('roulage:get', async (_e, ap, rwy, pos, opts) => {
    try {
      if (!ap || !ap.icao) return { ok: false, error: 'Charge d’abord ton plan SimBrief.' };
      const data = await roulage.airport(ap.icao, +ap.lat, +ap.lon);
      if (opts && opts.to === 'park') {
        const base = { ok: true, icao: ap.icao, rwy: '', thr: null, toPark: true, ways: data.ways.map((w) => ({ k: w.k, ref: w.ref, g: w.g })), center: { lat: +ap.lat, lon: +ap.lon } };
        if (opts.atc && opts.atc.kind === 'arr') {
          const park = opts.atc.stand ? roulageMod.findPark(data, opts.atc.stand, null) : null;
          if (park) park.gate = park.gate || !!opts.atc.gate;
          base.park = park || null;
          if (!pos || !isFinite(pos.lat)) return Object.assign(base, { route: null, say: 'Le contrôle te donne : via ' + opts.atc.via.join(', ') + ' jusqu’au ' + (opts.atc.gate ? 'gate ' : 'stand ') + opts.atc.stand + '.' });
          const r = roulageMod.routeVia(data, pos, { via: opts.atc.via, crossings: opts.atc.crossings, park: park || null });
          if (r.ok && !park) r.park = { ref: opts.atc.stand, gate: !!opts.atc.gate };
          if (r.ok) startTaxiGuide(r);
          return Object.assign(base, { route: r.ok ? r : null, atc: opts.atc, say: r.ok ? roulageMod.sentence(r, '') : 'Le contrôle te donne : via ' + opts.atc.via.join(', ') + ' jusqu’au stand ' + opts.atc.stand + '. ' + r.error });
        }
        const park = roulageMod.findPark(data, opts.park, { lat: +ap.lat, lon: +ap.lon });
        if (!park) return Object.assign(base, { route: null, say: opts.park ? 'Je ne trouve pas le parking ' + opts.park + ' sur le plan de ' + ap.icao + '.' : 'OpenStreetMap ne connaît pas les places de parking de ' + ap.icao + '. Voici le plan des taxiways.' });
        base.park = park;
        if (!pos || !isFinite(pos.lat) || roulageMod.distM(pos, { lat: +ap.lat, lon: +ap.lon }) > 6000) {
          return Object.assign(base, { route: null, say: 'Une fois posé à ' + ap.icao + ', je te montre le chemin jusqu’' + (park.gate ? 'à la porte ' : 'au parking ') + park.ref + '. En attendant, voici le plan de l’aéroport.' });
        }
        const r = roulageMod.route(data, pos, null, { park });
        if (r.ok) startTaxiGuide(r);
        return Object.assign(base, { route: r.ok ? r : null, say: roulageMod.sentence(r, '') });
      }
      rwy = String(rwy || '').toUpperCase().replace(/^RWY\s*/, '');
      let thr = null;
      try { const e = runwayEnds(await pistes.base(), ap.icao).find((x) => x.ident === rwy); if (e) thr = { ident: rwy, lat: e.lat, lon: e.lon }; } catch (e) { /* base des pistes indisponible */ }
      if (!thr && rwy) {
        // secours : l'extrémité de la piste OpenStreetMap d'où l'on décolle vers le cap de la piste
        const num = parseInt(rwy, 10);
        for (const w of data.ways.filter((x) => x.k === 'rwy' && x.ref.split('/').map((r) => r.trim()).includes(rwy))) {
          const A = { lat: w.g[0][0], lon: w.g[0][1] }, B = { lat: w.g[w.g.length - 1][0], lon: w.g[w.g.length - 1][1] };
          const brg = (Math.atan2(B.lon - A.lon, B.lat - A.lat) * 180 / Math.PI + 360) % 360;
          const d = Math.abs(((brg - num * 10) % 360 + 540) % 360 - 180);
          thr = Object.assign({ ident: rwy }, d < 90 ? A : B);
        }
      }
      const base = { ok: true, icao: ap.icao, rwy, thr, ways: data.ways.map((w) => ({ k: w.k, ref: w.ref, g: w.g })), center: { lat: +ap.lat, lon: +ap.lon } };
      if (opts && opts.atc && opts.atc.kind === 'dep') {
        const said = 'Le contrôle te donne : via ' + opts.atc.via.join(', ') + ' jusqu’au point d’arrêt ' + (opts.atc.holding || '') + ' de la piste ' + rwy + '.';
        if (!pos || !isFinite(pos.lat)) return Object.assign(base, { route: null, atc: opts.atc, say: said });
        const r = roulageMod.routeVia(data, pos, { via: opts.atc.via, crossings: opts.atc.crossings, holding: opts.atc.holding, thr });
        return Object.assign(base, { route: r.ok ? r : null, atc: opts.atc, say: r.ok ? roulageMod.sentence(r, rwy) : said + ' ' + r.error });
      }
      if (!rwy || !thr) return Object.assign(base, { route: null, say: rwy ? 'Je ne trouve pas la piste ' + rwy + ' sur le plan de ' + ap.icao + '.' : 'Je ne connais pas encore ta piste de départ.' });
      if (!pos || !isFinite(pos.lat) || roulageMod.distM(pos, { lat: +ap.lat, lon: +ap.lon }) > 6000) {
        return Object.assign(base, { route: null, say: 'Place l’avion au parking de ' + ap.icao + ' et je te montre le chemin jusqu’à la piste ' + rwy + '.' });
      }
      const r = roulageMod.route(data, pos, thr);
      return Object.assign(base, { route: r.ok ? r : null, say: roulageMod.sentence(r, rwy) });
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  // ---------- synchro BeyondATC : roulage donné par le contrôle ----------
  const batc = new (require('./beyondatc').BeyondAtc)();
  const batcApply = () => { if (store.settings.batcSync === false) batc.stop(); else batc.start(); };
  batc.on('taxi', (t) => send('batc:taxi', t));
  batc.on('push', (p) => send('batc:push', p));
  batc.on('clearance', (c) => send('batc:clearance', c)); // SID donnée par le contrôle
  // Transpondeur : dès que BeyondATC donne un code, Max l'affiche (XPNDR_SET), vérifie sur le Fenix et l'annonce
  let squawkDone = '', squawkAt = 0, squawkBusy = false;
  batc.on('squawk', (code) => {
    if ((code === squawkDone && Date.now() - squawkAt < 30 * 60000) || squawkBusy || !sim.handle) return; // collationnement du même code : déjà fait
    squawkBusy = true;
    const say = (text, level) => { send('auto:say', { text, level: level || '' }); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'copilote', text }); };
    const check = (left) => setTimeout(() => {
      const shown = sim.fenixSquawk();
      if (shown == null || shown === code) { squawkDone = code; squawkAt = Date.now(); squawkBusy = false; say('Squawk ' + code + ' set.'); return; }
      if (left > 0) { sim.setSquawk(code); check(left - 1); return; }
      squawkBusy = false; say('Je n’ai pas réussi à mettre le transpondeur sur ' + code + ', fais-le toi-même.', 'red');
    }, 2500);
    if (sim.setSquawk(code)) check(1); else squawkBusy = false;
  });
  batc.on('line', (l) => {
    if (flight && /^\[Instruction\]/.test(l)) auto.batcSeen = true; // le pilote vole avec BeyondATC : c'est lui qui règle les altitudes
    // alignement (« line up ») puis décollage autorisé (« cleared for takeoff ») donnés par BeyondATC
    if (/^\[Instruction\]\s*[^,]+,.*\b(line up|cleared for take-?off)\b/i.test(l)) copiloteLineup = true;
    if (/^\[Instruction\]\s*[^,]+,.*\bcleared for take-?off\b/i.test(l)) copiloteTakeoff = true;
    // montée donnée par le contrôle : Max la règle au FCU ; descente : il demande d'abord au pilote
    if (flight && flight.mode !== 'demo') { const c = parseAtcAltitude(l); if (c) auto.onAtc(c); const v = parseAtcSpeed(l); if (v) auto.onAtcSpeed(v); }
  });
  // Max aux commandes du FCU : réglage, messages, essai de la liaison avec le Fenix (lecture seule)
  const autoApply = () => { auto.setEnabled(store.settings.autoFcu === true); approche.setEnabled(store.settings.autoApproach === true); copilote.setEnabled(store.settings.autoApproach === true); approche.opts.autobrake = ['LO', 'MED'].includes(store.settings.autobrake) ? store.settings.autobrake : 'AUTO'; };
  // autobrake conseillé : calculé ici d'après la piste choisie et le METAR d'arrivée envoyés par le tracker
  ipcMain.handle('approche:advice', (_e, x) => { const a = require('./approche').autobrakeAdvice(x || {}); approche.setAdvice(a); return a; });
  copilote.on('say', (m) => { send('auto:say', m); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'copilote', text: m.text }); });
  // Approche conseillée à l'arrivée (ILS / RNAV / VOR), STAR vers la piste et QNH réel
  ipcMain.handle('approche:conseil', async (_e, x) => {
    x = x || {};
    const A = require('./approches');
    let procs = null; try { procs = await sim.procedures(x.icao); } catch (e) { procs = null; }
    const adv = A.advise({ procs, rwy: x.rwy, metar: x.metar, plan: { star: x.star, route_points: x.route_points } });
    // altitude d'approche finale (FAF) de l'approche conseillée, pour la descente de Max sous le FL100
    lastArrAdv = { icao: String(x.icao || '').toUpperCase(), adv };
    applyFinal();
    return { adv, text: A.phrase(adv, x.say || x.icao), body: A.phrase(adv, '', { body: true }), sim: !!procs };
  });
  ipcMain.handle('auto:appr', () => auto.armAppr());
  auto.on('ask', (q) => send('auto:askDescent', q));
  ipcMain.handle('auto:descent', (_e, alt) => { auto.atcDescent(+alt); return true; });
  ipcMain.handle('auto:todPush', () => { auto.todPush(); return true; });
  ipcMain.handle('auto:climb', (_e, alt) => { auto.cruiseClimb(+alt); return true; });
  // Départ : SID qui part de la piste conseillée, QNH réel
  ipcMain.handle('depart:conseil', async (_e, x) => {
    x = x || {};
    const A = require('./approches');
    let procs = null; try { procs = await sim.procedures(x.icao); } catch (e) { procs = null; }
    const adv = A.adviseDep({ procs, rwy: x.rwy, metar: x.metar, plan: { sid: x.sid, route_points: x.route_points } });
    return { adv, body: A.phraseDep(adv), sim: !!procs };
  });
  ipcMain.handle('copilote:metarArr', (_e, m) => { metarArrLive = String(m || '').slice(0, 400); return true; });
  ipcMain.handle('mcdu:appr', () => mcduEnter());
  ipcMain.handle('copilote:qnh', (_e, q) => { copiloteQnh = Number.isFinite(+q) && +q > 900 && +q < 1100 ? Math.round(+q) : null; return true; });
  approche.on('say', (m) => { send('auto:say', m); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'approche', text: m.text }); });
  auto.on('say', (m) => { send('auto:say', m); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'auto', text: m.text }); });
  ipcMain.handle('auto:test', () => {
    const f = sim.fenix();
    let apuWait = null; try { if (f) apuWait = copilote.apuWait(f, copiloteCtx(), store.settings.autoApproach === true); } catch (e) { /* rien */ }
    return { apuWait, connected: sim.connected, title: sim.title || '', dataAge: sim.dataAge(), fenix: f ? { fcuAlt: Math.round(f.fcuAlt), ap: f.ap, managed: f.managed, alt: Math.round(f.alt), counters: [f.eAlt, f.sAlt], flaps: f.flaps, gearDown: f.gearDown, spoilersArmed: f.spoilersArmed, landingLights: f.landingLights, autobrake: f.autobrake, seatbelts: f.seatbelts, beacon: f.beacon, strobe: f.strobe, nose: f.nose, tcas: f.tcas, apu: f.apuAvail, baro: f.baroStd ? 'STD' : f.baroQnh ? 'QNH ' + f.qnh1 : 'mixte', parkBrake: f.parkBrake } : null, on: store.settings.autoFcu === true };
  });
  autoApply();
  ipcMain.handle('batc:status', () => ({ on: store.settings.batcSync !== false, found: batc.exists(), last: batc.last }));
  batcApply();

  // ---------- écoute de Max (micro) ----------
  const ecoute = new MaxEcoute(path.join(dataDir(), 'ecoute'));
  // le panneau de Max (fenêtre à part) suit aussi le téléchargement
  ecoute.on('status', (s) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('ecoute:status', s); });
  ipcMain.handle('ecoute:status', () => ecoute.status());
  ipcMain.handle('ecoute:download', () => ecoute.download());
  ipcMain.handle('ecoute:remove', () => ecoute.remove());
  ipcMain.handle('ecoute:warm', () => { ecoute.warm(); return true; });
  ipcMain.handle('ecoute:text', async (_e, samples, rate) => {
    try { return { text: await ecoute.recognize(samples, rate) }; } catch (e) { return { error: String((e && e.message) || e) }; }
  });
  app.on('will-quit', () => { ecoute.stop(); voiceProc.stop(); });
  app.on('before-quit', () => saveFlightState(true));

  ipcMain.handle('app:init', () => {
    refreshFleet();
    return { version: VERSION, showNews: !!store.lastSeenVersion && store.lastSeenVersion !== VERSION, firstRun: !store.lastSeenVersion, store, reports: listReports(), sim: { connected: sim.connected }, flight: flight ? { phase: flight.engine.phase, plan: flight.plan, mode: flight.mode, aircraft: flight.aircraft, missionId: flight.missionId, resumed: !!flight.resumed } : null };
  });
  ipcMain.handle('update:get', () => upd);
  ipcMain.handle('update:check', () => { if (app.isPackaged) autoUpdater.checkForUpdates().catch(() => {}); return upd; });
  ipcMain.handle('update:install', () => {
    if (upd.state === 'ready') {
      stopFlight(true); updInstalling = true;
      setImmediate(() => { try { autoUpdater.quitAndInstall(true, true); } catch (e) { updInstalling = false; upd.state = 'blocked'; upd.failed = { version: upd.version }; upd.error = String((e && e.message) || e).slice(0, 300); updSend(); } });
    }
    return true;
  });
  ipcMain.handle('update:manual', () => { shell.openExternal(upd.direct); return true; });
  ipcMain.handle('update:failedSeen', () => { upd.failed = null; return true; });
  ipcMain.handle('changelog:get', () => CHANGELOG);
  ipcMain.handle('changelog:seen', () => { store.lastSeenVersion = VERSION; saveStore(); return true; });
  // fond d'écran : un fond intégré, ou la photo choisie par le pilote (copiée dans le dossier du tracker)
  const WALL_EXT = ['jpg', 'jpeg', 'png', 'webp'];
  const wallFile = () => { for (const x of WALL_EXT) { const f = path.join(app.getPath('userData'), 'fond-perso.' + x); if (fs.existsSync(f)) return f; } return null; };
  const wallData = () => { const f = wallFile(); if (!f) return null; const x = path.extname(f).slice(1).replace('jpg', 'jpeg'); return 'data:image/' + x + ';base64,' + fs.readFileSync(f).toString('base64'); };
  ipcMain.handle('wall:get', () => { const w = store.settings.wallpaper || { kind: 'cockpit', veil: 0.88 }; return Object.assign({}, w, { photo: w.kind === 'photo' ? wallData() : null, hasPhoto: !!wallFile() }); });
  ipcMain.handle('wall:set', (_e, w) => {
    const kinds = ['cockpit', 'ciel', 'tricolore', 'nuit', 'uni', 'photo'];
    const cur = store.settings.wallpaper || { kind: 'cockpit', veil: 0.88 };
    const next = { kind: kinds.includes(w && w.kind) ? w.kind : cur.kind, veil: Math.max(0.4, Math.min(0.97, +((w && w.veil) != null ? w.veil : cur.veil) || 0.88)) };
    if (next.kind === 'photo' && !wallFile()) next.kind = cur.kind === 'photo' ? 'cockpit' : cur.kind;
    store.settings.wallpaper = next; saveStore();
    return Object.assign({}, next, { photo: next.kind === 'photo' ? wallData() : null, hasPhoto: !!wallFile() });
  });
  ipcMain.handle('wall:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir une photo pour le fond d’écran', properties: ['openFile'], filters: [{ name: 'Images', extensions: WALL_EXT }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const src = r.filePaths[0], ext = path.extname(src).slice(1).toLowerCase();
    if (!fs.existsSync(src)) return { ok: false, error: 'Image introuvable.' };
    if (!WALL_EXT.includes(ext)) return { ok: false, error: 'Choisis une image JPG, PNG ou WebP.' };
    if (fs.statSync(src).size > 15 * 1024 * 1024) return { ok: false, error: 'Image trop lourde (15 Mo maximum).' };
    for (const x of WALL_EXT) { try { fs.unlinkSync(path.join(app.getPath('userData'), 'fond-perso.' + x)); } catch (e) { /* rien */ } }
    fs.copyFileSync(src, path.join(app.getPath('userData'), 'fond-perso.' + ext));
    store.settings.wallpaper = { kind: 'photo', veil: (store.settings.wallpaper || {}).veil || 0.8 }; saveStore();
    return Object.assign({ ok: true }, store.settings.wallpaper, { photo: wallData(), hasPhoto: true });
  });
  ipcMain.handle('settings:set', (_e, s) => { const df = store.settings.discordFlights; store.settings = Object.assign({}, store.settings, s); saveStore(); if (store.settings.discordFlights !== df) onDayChanged(); discordApply(); trayRefresh(); chatUpdate(); try { batcApply(); autoApply(); } catch (e) { /* pas encore prêt */ } return store.settings; });
  ipcMain.handle('fleet:set', (_e, fleet) => { store.fleet = Array.isArray(fleet) ? fleet : []; saveStore(); return store.fleet; });
  ipcMain.handle('simbrief:load', async () => fetchOfp(store.settings.simbrief));
  // vol de démonstration : réservé à la direction (admin du tracker), vérifié auprès du serveur
  const adminNow = async () => { try { chatProfile(); await chat.session(); return !!(chat.me && chat.me.admin); } catch (e) { return false; } };
  ipcMain.handle('app:isAdmin', () => adminNow());
  ipcMain.handle('demo:plan', async () => ((await adminNow()) ? demoPlan() : null));

  ipcMain.handle('flight:start', async (_e, o) => {
    if (o && o.mode === 'demo' && !(await adminNow())) return { ok: false, error: 'Le vol de démonstration est réservé à la direction.' };
    stopFlight();
    const plan = o.plan || null;
    flight = {
      mode: o.mode, plan, aircraft: o.aircraft || '', log: [], missionId: o.missionId || null,
      engine: new FlightEngine({ plan, hardLanding: store.settings.hard1, veryHardLanding: store.settings.hard2 })
    };
    if (o.mode !== 'demo') try { airportsPrefetch(plan); } catch (e) { /* rien */ }
    if (o.mode === 'demo') {
      const demo = new DemoFlight({ hardLanding: !!o.demoHard });
      const speed = Math.max(1, Math.min(60, o.speed || 20));
      flight.title = 'Vol de démonstration';
      flight.timer = setInterval(() => {
        for (let i = 0; i < Math.ceil(speed / 10); i++) {
          if (!flight || demo.done) break;
          handleTelemetry(demo.step());
        }
        if (demo.done && flight) { clearInterval(flight.timer); flight.timer = null; }
      }, 100);
    }
    return { ok: true };
  });
  ipcMain.handle('flight:stop', () => { stopFlight(); return { ok: true }; });

  ipcMain.handle('feedback:save', (_e, f) => {
    const item = Object.assign({ date: new Date().toISOString(), version: VERSION, pilot: store.settings.pilot }, f);
    store.feedback.unshift(item);
    store.feedback = store.feedback.slice(0, 100);
    saveStore();
    return store.feedback;
  });
  ipcMain.handle('reports:list', () => listReports());
  ipcMain.handle('ach:get', () => {
    const list = achievements.compute(allReports(), careerState());
    // premier lancement : les succès déjà gagnés avant cette version ne déclenchent pas d'annonce
    if (!store.achSeen) { store.achSeen = list.filter((a) => a.done).map((a) => a.id); saveStore(); }
    return list;
  });
  // ---------- Universal Announcer ----------
  const uaState = { dir: null, auto: false, running: false };
  async function uaRefresh() {
    const manual = store.settings.uaDir && fs.existsSync(store.settings.uaDir) ? store.settings.uaDir : null;
    const auto = manual ? null : ua.findAnnouncements();
    const running = await ua.isRunning();
    const next = { dir: manual || auto, auto: !!auto, running };
    const changed = JSON.stringify(next) !== JSON.stringify(uaState);
    Object.assign(uaState, next);
    if (changed) send('ua:status', uaState);
    return uaState;
  }
  uaRefresh(); setInterval(uaRefresh, 30000);
  ipcMain.handle('ua:get', () => uaRefresh());
  ipcMain.handle('ua:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir le dossier « Announcements » d’Universal Announcer', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return uaRefresh();
    store.settings.uaDir = r.filePaths[0]; saveStore(); return uaRefresh();
  });
  ipcMain.handle('ua:reset', () => { store.settings.uaDir = ''; saveStore(); return uaRefresh(); });
  ipcMain.handle('ua:file', (_e, key, aircraft) => (uaState.dir ? ua.fileFor(uaState.dir, ua.MAP[String(key || '')], aircraft) : null));
  ipcMain.handle('ua:files', (_e, aircraft) => {
    const out = {};
    for (const [key, name] of Object.entries(ua.MAP)) {
      const f = uaState.dir ? ua.fileFor(uaState.dir, name, aircraft) : null;
      out[key] = { ua: name, file: f, name: f ? path.basename(f) : '', folder: f ? path.basename(path.dirname(f)) : '' };
    }
    return out;
  });
  ipcMain.handle('ua:open', () => (uaState.dir ? shell.openPath(uaState.dir) : ''));

  // ---------- livrées de la compagnie ----------
  const liv = new Liveries({
    bundled: (() => { try { return require('./data/livrees.json').livrees || []; } catch (e) { return []; } })(),
    tmpDir: path.join(dataDir(), 'telechargements'),
    getCommunity: () => (store.settings.community && fs.existsSync(store.settings.community) ? store.settings.community : null),
    fetch: (u, o) => require('electron').net.fetch(u, o),
    perso: new (require('./livperso').Perso)(dataDir(), require('./liveries')),
    shared: () => (store.settings.chat === false ? { ok: false } : (chatProfile(), chat.sharedLiveries()))
  });
  // direction : partager une livrée perso avec tous les pilotes (envoi sur le serveur de la compagnie)
  ipcMain.handle('livrees:share', async (_e, id) => {
    id = String(id || '');
    try {
      chatProfile();
      const b = liv.perso.bundle(id);
      const sid = 'partage-' + require('./livperso').slug(b.entry.folder).slice(0, 50);
      const version = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      liv.setJob(id, { state: 'upload', percent: 0, total: b.zip.length });
      const r = await chat.shareLivery({ id: sid, name: b.entry.name, type: b.entry.type, creator: b.entry.creator, folder: b.entry.folder, version }, b.zip, b.image,
        (pc) => liv.setJob(id, { state: 'upload', percent: pc, total: b.zip.length }));
      liv.setJob(id, r.ok ? { state: 'shared', percent: 100 } : { state: 'error', error: r.error });
      liv.sharedAt = 0;
      return Object.assign(r, { sharedId: sid });
    } catch (err) {
      const msg = String((err && err.message) || err);
      liv.setJob(id, { state: 'error', error: msg });
      return { ok: false, error: msg };
    }
  });
  ipcMain.handle('livrees:unshare', async (_e, sid) => { chatProfile(); const r = await chat.unshareLivery(String(sid || '')); liv.sharedAt = 0; return r; });
  liv.on('job', (j) => send('livrees:job', j));
  // livrée perso depuis le PC : un .zip ou un dossier, installée tout de suite dans Community
  ipcMain.handle('livrees:addPerso', async (_e, kind) => {
    const r = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: 'Choisir le dossier de la livrée', properties: ['openDirectory'] }
      : { title: 'Choisir le fichier .zip de la livrée', properties: ['openFile'], filters: [{ name: 'Livrée (.zip)', extensions: ['zip'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    try {
      const e = liv.perso.add(r.filePaths[0]);
      if (liv.community()) await liv.installPerso(Object.assign({ perso: true }, e));
      return { ok: true, id: e.id, name: e.name, type: e.type, installed: !!liv.community() };
    } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('livrees:persoType', (_e, id, type) => liv.perso.setType(String(id || ''), String(type || '')));
  ipcMain.handle('livrees:forgetPerso', (_e, id) => { id = String(id || ''); try { liv.remove(id, liv.perso.list()); } catch (err) { /* pas installée par le tracker */ } return liv.perso.forget(id); });
  // livrées que le pilote ne veut plus voir (supprimées de sa liste) : le tracker les cache, on peut les réafficher
  const hiddenLiv = () => (store.settings.hiddenLiveries = Array.isArray(store.settings.hiddenLiveries) ? store.settings.hiddenLiveries : []);
  ipcMain.handle('livrees:list', async (_e, force) => {
    const r = await liv.list(!!force);
    // supprimées définitivement : elles ne reviennent plus du tout dans la liste
    const gone = Array.isArray(store.settings.deletedLiveries) ? store.settings.deletedLiveries : [];
    // (elles restent connues du tracker, sans être affichées : une livrée par défaut définit aussi l'avion de la flotte)
    const h = hiddenLiv();
    r.livrees.forEach((l) => { l.deleted = gone.includes(l.id); l.hidden = l.deleted || h.includes(l.id); });
    r.hiddenCount = r.livrees.filter((l) => l.hidden && !l.deleted).length;
    return r;
  });
  // « Supprimer » : désinstalle de MSFS (si le tracker l'a installée) et retire la livrée de la liste
  // statut de direction, vérifié auprès du serveur de la compagnie
  const isAdmin = async () => { try { chatProfile(); await chat.session(); return !!(chat.me && chat.me.admin); } catch (e) { return false; } };
  ipcMain.handle('livrees:delete', async (_e, id, definitive) => {
    if (!(await isAdmin())) return { ok: false, error: 'Réservé à la direction.' };
    id = String(id || '');
    const cat = await liv.catalogue(false);
    const l = cat.find((x) => x.id === id);
    if (!l) return { ok: false, error: 'Livrée introuvable.' };
    let uninstalled = false, manual = false;
    const com = liv.community();
    const dir = com && l.folder ? path.join(com, l.folder) : null;
    if (dir && fs.existsSync(dir)) {
      let mark = null;
      try { mark = JSON.parse(fs.readFileSync(path.join(dir, require('./liveries').MARK), 'utf8')); } catch (e) { /* pas de marque */ }
      if (!mark) manual = true;                                  // installée à la main : on ne touche pas à ses fichiers
      else if (!mark.id || mark.id === id) uninstalled = liv.remove(id, cat);
      // sinon le dossier contient une AUTRE livrée (ex. A320 Oiseau / Ruban, même dossier) : on n'y touche pas
    }
    if (l.perso) liv.perso.forget(id);
    else if (definitive) {
      const g = store.settings.deletedLiveries = Array.isArray(store.settings.deletedLiveries) ? store.settings.deletedLiveries : [];
      if (!g.includes(id)) g.push(id);
      store.settings.hiddenLiveries = hiddenLiv().filter((x) => x !== id);
      saveStore();
    } else { const h = hiddenLiv(); if (!h.includes(id)) h.push(id); saveStore(); }
    return { ok: true, uninstalled, manual, definitive: !!definitive || !!l.perso };
  });
  // l'admin peut remettre une livrée supprimée définitivement (une par une)
  ipcMain.handle('livrees:restore', async (_e, id) => {
    if (!(await isAdmin())) return false;
    id = String(id || '');
    store.settings.deletedLiveries = (store.settings.deletedLiveries || []).filter((x) => x !== id);
    store.settings.hiddenLiveries = hiddenLiv().filter((x) => x !== id);
    saveStore(); return true;
  });
  ipcMain.handle('livrees:unhideAll', async () => {
    if (!(await isAdmin())) return false;
    store.settings.hiddenLiveries = []; saveStore(); return true;
  });
  ipcMain.handle('livrees:install', (_e, id) => { liv.install(String(id || '')); return true; });
  ipcMain.handle('livrees:remove', async (_e, id) => liv.remove(String(id || ''), await liv.catalogue(false)));
  ipcMain.handle('livrees:pickCommunity', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir le dossier Community de MSFS 2024', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.settings.community = r.filePaths[0]; saveStore();
    return liv.list(false);
  });
  ipcMain.handle('livrees:resetCommunity', () => { store.settings.community = ''; saveStore(); return liv.list(false); });
  ipcMain.handle('livrees:openCommunity', () => { const c = liv.community(); return c ? shell.openPath(c) : ''; });

  ipcMain.handle('folder:open', (_e, which) => {
    const dir = which === 'rapports' ? reportsDir() : dataDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });

  // ---------- lancer Microsoft Flight Simulator 2024 (Steam ou Microsoft Store / Xbox) ----------
  const MSFS_STEAM = '2537590', MSFS_STORE = 'Microsoft.Limitless_8wekyb3d8bbwe';
  const msfsVersions = () => {
    const out = [];
    try { if (fs.existsSync(path.join(process.env.LOCALAPPDATA || '', 'Packages', MSFS_STORE))) out.push('store'); } catch (e) { /* rien */ }
    try {
      let steam = 'C:\\Program Files (x86)\\Steam';
      try { const r = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true, timeout: 3000 }); const m = /SteamPath\s+REG_SZ\s+(.+)/.exec(r); if (m) steam = m[1].trim().replace(/\//g, '\\'); } catch (e) { /* Steam absent */ }
      const libs = [steam];
      try { const vdf = fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8'); for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.push(m[1].replace(/\\\\/g, '\\')); } catch (e) { /* une seule bibliothèque */ }
      if (libs.some((l) => fs.existsSync(path.join(l, 'steamapps', 'appmanifest_' + MSFS_STEAM + '.acf')))) out.push('steam');
    } catch (e) { /* rien */ }
    return out;
  };
  ipcMain.handle('sim:launch', async () => {
    if (sim.connected) return { ok: false, already: true };
    const found = msfsVersions();
    const pref = store.settings.simLaunch;
    const via = pref === 'steam' || pref === 'store' ? pref : found.includes('steam') ? 'steam' : found.includes('store') ? 'store' : null;
    if (!via) return { ok: false, error: 'Je ne trouve pas Microsoft Flight Simulator 2024 sur ce PC (ni Steam, ni Microsoft Store).' };
    try {
      if (via === 'steam') await shell.openExternal('steam://rungameid/' + MSFS_STEAM);
      else require('child_process').spawn('explorer.exe', ['shell:AppsFolder\\' + MSFS_STORE + '!App'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return { ok: true, via };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  sim.on('status', (s) => send('sim:status', s));
  sim.on('log', (m) => console.warn(m));
  // photo de l'état de l'avion toutes les 30 s pendant un vol (journal de bugs)
  setInterval(() => {
    try {
      if (!flight || flight.mode === 'demo') return;
      const t = sim.lastData, f = sim.fenix(), g = sim.gsx(), r = (n) => (Number.isFinite(n) ? Math.round(n) : n);
      jlog('état', JSON.stringify({ phase: PHASES[flight.engine.phase], pause: flightPaused, auMenu: sim.inSim === false, simu: sim.connected,
        avion: t ? { alt: r(t.alt), agl: r(t.agl), ias: r(t.ias), gs: r(t.gs), vs: r(t.vs), sol: t.onGround, moteurs: t.engOn } : null,
        fenix: f ? { volets: f.flaps, train: f.gearDown, spoilers: f.spoilersArmed, phares: f.landingLights, nez: f.nose, turnoff: f.turnoff, strobe: f.strobe, beacon: f.beacon, apuMaster: f.apuMaster, apuDispo: f.apuAvail, fcuAlt: r(f.fcuAlt), ap: f.ap } : null,
        gsx: g ? { emb: g.boarding, plein: g.refuel, bagages: g.cargoPct, depart: g.departure, push: g.pushStatus } : null,
        tod: flight.engine.todInfo || null }));
    } catch (e) { /* rien */ }
  }, 30000);
  // export du journal de bugs : un fichier texte à envoyer
  ipcMain.on('journal:add', (_e, kind, text) => jlog(String(kind || 'écran').slice(0, 20), text));
  ipcMain.handle('journal:export', async () => {
    try {
      const st = store.settings || {};
      const head = 'Simulateur ' + (sim.connected ? 'connecté' : 'non connecté') + (sim.title ? ' · avion : ' + sim.title : '') + ' · vol ' + (flight ? (flight.mode || '') + ' ' + ((flight.plan && flight.plan.origin && flight.plan.origin.icao) || '') + '→' + ((flight.plan && flight.plan.destination && flight.plan.destination.icao) || '') : 'aucun') +
        ' · aide au pilotage ' + (st.autoApproach === true ? 'oui' : 'non') + ' · Max au FCU ' + (st.autoFcu === true ? 'oui' : 'non') + ' · voix ' + (st.maxVoice ? 'oui' : 'non') + ' · BeyondATC ' + (st.batcSync !== false ? 'oui' : 'non');
      const text = (journal || new (require('./journal').Journal)(app.getPath('userData'), VERSION)).export(head);
      const def = path.join(app.getPath('desktop'), 'journal-tracker-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt');
      const r = await dialog.showSaveDialog(win, { title: 'Enregistrer le journal de bugs', defaultPath: def, filters: [{ name: 'Texte', extensions: ['txt'] }] });
      if (r.canceled || !r.filePath) return { ok: false };
      fs.writeFileSync(r.filePath, text);
      shell.showItemInFolder(r.filePath);
      return { ok: true, file: r.filePath };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  sim.on('data', (t) => { if (flight && flight.mode === 'demo') return; if (flight) flight.title = t.title; handleTelemetry(t); });
  sim.start();

  ipcMain.on('tray:status', (_e, st) => { trayState = Object.assign({}, trayState, st || {}); trayRefresh(); discordUpdate(); chatUpdate(); });
  sim.on('status', () => trayRefresh());
  const hidden = process.argv.includes('--cache');
  createWindow(hidden);
  createTray();
  discordApply();
  setupUpdater();
});

app.on('window-all-closed', () => { sim.stop(); discordStop(); app.quit(); });
