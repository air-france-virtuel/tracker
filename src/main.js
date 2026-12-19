'use strict';
// Processus principal : fenêtre, connexion au simulateur, moteur du vol et sauvegardes.

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage } = require('electron');
const { SimLink } = require('./sim');
const { FlightEngine, PHASES } = require('./flight');
const { advisory } = require('./paliers');
const { fetchOfp } = require('./simbrief');
const { DemoFlight, demoPlan } = require('./demo');
const { autoUpdater } = require('electron-updater');
const { MaxVoice } = require('./voice');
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
const getJournal = () => journal || (journal = new (require('./journal').Journal)(app.getPath('userData'), VERSION));
const { runwayDecision, taxiDecision } = require('./diagnostics');
const jlog = (kind, text) => { try { getJournal().add(kind, text); } catch (e) { /* rien */ } };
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
// GSX (n'importe quel avion) : étapes annoncées par Max, durées et passagers dans le rapport
const { GsxWatch } = require('./gsx');
const gsxWatch = new GsxWatch(); // QNH réel à l'arrivée (envoyé par le tracker), alignement autorisé par BeyondATC
// Guidage du départ et de l'arrivée. L'identifiant associe les consignes au bon itinéraire.
const { TaxiGuide } = require('./guidage');
let taxiGuide = null, taxiGuideAt = 0, taxiGuideId = 0;
function guideSnapshot() {
  return taxiGuide ? { id: taxiGuide.id, info: taxiGuide.nextInfo() } : null;
}
function startTaxiGuide(route, runway = '', holding = '') {
  if (!route?.ok || route.approx || route.missing?.length || route.path.length < 2) {
    taxiGuide = null;
    return null;
  }
  const g = new TaxiGuide({ ...route, runway, holding: holding || route.holding });
  if (taxiGuide?.key !== g.key) {
    taxiGuide = g;
    taxiGuide.id = ++taxiGuideId;
  }
  return guideSnapshot();
}
function taxiGuideTick(t) {
  if (!taxiGuide || !t) return;
  if (!t.onGround) { taxiGuideOut({ id: taxiGuide.id, info: null }); taxiGuide = null; return; }
  const now = Date.now(); if (now - taxiGuideAt < 1000) return; taxiGuideAt = now;
  const lines = taxiGuide.update(t);
  for (const text of lines) { send('auto:say', { text, level: '' }); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'roulage', text }); }
  taxiGuideOut(guideSnapshot());
}
let taxiGuideOut = () => {};
let airportsPrefetch = () => {};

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

// Simulateur fermé ou retour au menu de MSFS : le vol en cours est annulé (pas de rapport).
// Déjà posé et arrêté à l'arrivée : c'est la fin normale du vol (rapport enregistré).
// Une simple pause de MSFS (Échap) n'annule rien : seulement la vraie fermeture ou le retour au menu.
function cancelFlight(why) {
  if (!flight || flight.mode === 'demo' || flight.finished) return;
  const e = flight.engine, last = e && e.last;
  if (e && e.phase === PHASES.length - 2 && last && last.onGround && (last.gs || 0) < 5) { finishOnGround(why + ' après l’arrivée : vol terminé'); return; }
  jlog('vol', 'Vol annulé : ' + why);
  stopFlight();
  send('flight:cancelled', { why });
}

function handleTelemetry(t) {
  lastTelemetry = Date.now();
  if (flight && flight.mode !== 'demo') { const fx = sim.fenix(); if (fx && fx.parkBrake) t.parkBrake = true; } // frein de parking du Fenix
  if (flightPaused) setPaused(false);
  const gx = sim.gsx();
  if (gx && !(flight && flight.mode === 'demo')) for (const e of gsxWatch.update(gx, Date.now(), { planFuel: flight && flight.plan && flight.plan.fuelPlanKg })) { send('gsx:event', e); if (flight) flight.log.push({ time: new Date().toISOString(), type: 'gsx', text: e.text }); }
  if (!(flight && flight.mode === 'demo')) taxiGuideTick(t);
  if (!flight) {
    const now = Date.now();
    if (now - lastSent > 500) { lastSent = now; send('flight:tick', { t, phase: null }); }
    return;
  }
  const evs = flight.engine.update(t, t.time);
  for (const e of evs) {
    flight.log.push({ time: new Date().toISOString(), ...e });
    if (e.type === 'step' || e.type === 'stepSoon') {
      const current = flight;
      const liveFlight = current.mode !== 'demo' && !current.demo;
      advisory(e, current.plan, t.zuluSec, liveFlight && store.settings.batcSync !== false,
        liveFlight && !!sim.fenix()).then(note => {
        if (note && current === flight && !flightPaused && current.engine.phase === 4 &&
            current.engine.last?.alt < e.alt - 300) send('flight:event', { ...e, note });
      }).catch(() => jlog('vol', 'Rappel de palier indisponible'));
      continue;
    }
    if (e.type === 'landing') onLanding(e);
    send('flight:event', e);
    if (e.type === 'phase' && e.phase === PHASES.length - 1) finishFlight();
    if (e.type === 'phase' && e.phase === 2) discordTakeoff(); // décollage : message sur le Discord de la compagnie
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
  if (taxiGuide) taxiGuideOut({ id: taxiGuide.id, info: null });
  taxiGuide = null;
  if (flight && flight.timer) clearInterval(flight.timer);
  if (keep) saveFlightState(true); else clearFlightState();
  if (live) live.update(null);
  flight = null;
}

// ---------- mises à jour automatiques (GitHub : air-france-virtuel/tracker) ----------
const upd = { state: 'idle', version: null, percent: 0, notes: '', error: '', failed: null, direct: 'https://github.com/air-france-virtuel/tracker/releases/latest/download/LesAilesTricolores-Tracker-Setup.exe' };
let updInstalling = false;
const channels = require('./channels');
let checkUpdateNow = () => {};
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
  upd.direct = channels.configure(autoUpdater);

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
  function check() {
    if (channels.busy(upd.state) || updInstalling) return;
    clearTimeout(retryTimer);
    upd.state = 'checking';
    upd.error = '';
    updSend();
    autoUpdater.checkForUpdates().catch(e => {
      if (upd.state === 'checking') {
        upd.state = 'error';
        upd.error = String(e.message || e).slice(0, 300);
        updSend();
      }
    });
  }
  checkUpdateNow = check;
  setTimeout(check, 5000);
  setInterval(check, 4 * 60 * 60 * 1000);
}


// ---------- icône près de l'horloge de Windows (zone de notification) ----------
let tray = null;
let quitting = false;
let pilotAccess = null, accessWindow = null;
const handlePilot = (name, handler) => ipcMain.handle(name, (event, ...args) => {
  if (!pilotAccess?.allowed) throw new Error('Une autorisation pilote est requise.');
  return handler(event, ...args);
});
const listenPilot = (name, handler) => ipcMain.on(name, (event, ...args) => {
  if (pilotAccess?.allowed) handler(event, ...args);
});
function showPilotAccess() {
  if (accessWindow && !accessWindow.isDestroyed()) {
    if (accessWindow.isMinimized()) accessWindow.restore();
    accessWindow.show();
    accessWindow.focus();
    return;
  }
  accessWindow = new BrowserWindow({
    width: 520, height: 420, minWidth: 420, minHeight: 380, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'pilot-access-preload.js'), contextIsolation: true, sandbox: true }
  });
  accessWindow.on('closed', () => { accessWindow = null; });
  accessWindow.loadFile(path.join(__dirname, '..', 'renderer', 'pilot-access.html'));
}
let chatUpdate = () => {};
let chatRef = null; // chat Supabase, pour les messages Discord de la compagnie
let live = null; // pilotes en vol (positions partagées entre pilotes de la compagnie)
let trayState = { flying: false, callsign: '', route: '', phase: '', remaining: '', alt: '', aircraft: '', startedAt: 0, grade: '', plan: false, compact: false };
app.on('before-quit', () => { quitting = true; });
function showMain(tab, action) {
  if (!pilotAccess?.allowed) { if (pilotAccess) showPilotAccess(); return; }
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
    { label: 'Rechercher une mise à jour', click: () => { showMain('maj'); checkUpdateNow(); } },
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
function discordApply() { discord.configure(discordCfg().clientId, !!pilotAccess?.allowed && store.settings.discord); discordUpdate(); }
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
  const mainWindow = win;
  win.on('closed', () => {
    if (win !== mainWindow) return;
    win = null;
    for (const w of BrowserWindow.getAllWindows()) if (w !== accessWindow) w.close();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => showMain());

app.whenReady().then(() => {
  jlog('démarrage', 'Tracker ' + VERSION + ' · ' + process.platform + ' ' + process.arch);
  loadStore();
  checkPendingUpdate();
  refreshFleet();

  // ---------- carrière ----------
  careerData = new career.CareerData(path.join(dataDir(), 'carriere'));
  handlePilot('career:get', () => careerState());
  handlePilot('career:accept', (_e, id) => {
    const m = careerState().missions.find((x) => x.id === id);
    if (!m || m.locked) return careerState();
    if (!store.career.accepted.includes(id)) store.career.accepted.push(id);
    store.career.active = id;
    saveStore();
    return careerState();
  });
  handlePilot('career:drop', (_e, id) => {
    store.career.accepted = store.career.accepted.filter((x) => x !== id);
    if (store.career.active === id) store.career.active = null;
    saveStore();
    return careerState();
  });
  handlePilot('career:active', (_e, id) => { store.career.active = id || null; saveStore(); return careerState(); });
  handlePilot('infos:get', () => careerData.get('infos.json'));
  handlePilot('metar:get', async (_e, ids) => {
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
  const { PilotAccess } = require('./pilot-access');
  pilotAccess = new PilotAccess(chat);
  const chatProfile = () => {
    let grade = ''; try { grade = careerState().gradeName || ''; } catch (e) { /* rien */ }
    chat.setProfile({ pseudo: store.settings.pilot || '', grade, flight: trayState.flying ? [trayState.callsign, trayState.route].filter(Boolean).join(' · ') : '' });
  };
  const { Live } = require('./live');
  live = new Live(chat);
  live.setShare(store.settings.liveShare !== false);
  live.on('list', (l) => send('live:list', l));
  const liveStart = () => { if (pilotAccess.allowed && (store.settings.pilot || '').trim().length >= 2 && chatCfgOk()) live.start(); };
  setInterval(() => { if (live.ready) live.sync(); }, 30000); // retire les vols sans nouvelles
  chatUpdate = () => { chatProfile(); live.setShare(store.settings.liveShare !== false); liveStart(); if (chat.state === 'nopseudo' && (store.settings.pilot || '').trim().length >= 2) chat.start(); };
  chat.on('status', (st) => send('chat:status', st));
  chat.on('history', (list) => send('chat:history', list));
  chat.on('message', (m) => send('chat:message', m));
  chat.on('removed', (id) => send('chat:removed', id));
  const chatCfg = () => Object.assign({ rules: '' }, careerData.get('chat.json').data || {});
  const chatCfgOk = () => !!chat.cfg;
  const startCommunity = () => { if (pilotAccess.allowed && store.settings.chat !== false) chat.start(); liveStart(); };
  const chatInit = () => {
    const old = chat.cfg;
    chat.configure(chatCfg());
    chatProfile();
    if (old && old !== chat.cfg) pilotAccess.setState('checking');
    return pilotAccess.check();
  };
  const allowAccessWindow = event => {
    if (!accessWindow || event.sender !== accessWindow.webContents) throw new Error('Fenêtre d’accès requise.');
  };
  ipcMain.handle('tracker-access:state', event => { allowAccessWindow(event); return pilotAccess.state; });
  ipcMain.handle('tracker-access:check', (event, name) => {
    allowAccessWindow(event);
    if (pilotAccess.state.status === 'needsName' && typeof name === 'string') {
      const pseudo = name.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 32);
      if (pseudo.length < 2) return pilotAccess.state;
      store.settings.pilot = pseudo;
      saveStore();
      chatProfile();
    }
    return pilotAccess.check();
  });
  handlePilot('tracker-access:mine', () => pilotAccess.state);
  handlePilot('tracker-access:manage', (_event, code, active) => pilotAccess.manage(code, active));
  handlePilot('live:get', () => { liveStart(); return live.status(); });
  handlePilot('chat:get', () => ({ status: chat.status(), messages: chat.visible(), rules: chatCfg().rules || '' }));
  handlePilot('chat:start', () => { chatProfile(); return chat.start(); });
  handlePilot('chat:send', (_e, t) => chat.send(String(t || '')));
  handlePilot('chat:report', (_e, id, why) => chat.report(+id, String(why || '')));
  handlePilot('chat:hide', (_e, id) => chat.hide(+id));
  handlePilot('chat:ban', (_e, uid) => chat.ban(String(uid || '')));
  handlePilot('chat:reports', () => chat.reports());
  // avions de la compagnie (réservation partagée entre pilotes)
  handlePilot('fleet:bookings', () => { chatProfile(); return chat.aircraftList(); });
  handlePilot('fleet:take', (_e, reg, until) => { chatProfile(); return chat.aircraftTake(String(reg || ''), +until || 0); });
  handlePilot('hangar:get', () => { chatProfile(); return chat.hangarGet(); });
  handlePilot('hangar:finish', (_e, o) => { chatProfile(); return chat.finishFlight(o || {}); });
  handlePilot('hangar:admin', (_e, a, reg, v, t) => { chatProfile(); return chat.hangarAdmin(String(a || ''), String(reg || ''), v, t); });
  handlePilot('fleet:release', (_e, reg, maint) => { chatProfile(); return chat.aircraftRelease(String(reg || ''), +maint || 0); });
  Promise.all([careerData.refresh('missions.json'), careerData.refresh('infos.json')])
    .then(() => { send('career:changed', careerState()); send('infos:changed', careerData.get('infos.json')); });

  // ---------- panneau compact (second écran) ----------
  let compact = null;
  handlePilot('compact:open', () => {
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
  handlePilot('compact:close', () => { if (compact && !compact.isDestroyed()) compact.close(); return true; });
  handlePilot('compact:pin', (_e, on) => { if (compact && !compact.isDestroyed()) compact.setAlwaysOnTop(!!on); return !!on; });
  listenPilot('compact:push', (_e, d) => { if (compact && !compact.isDestroyed()) compact.webContents.send('compact:data', d); });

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
  handlePilot('max:reset', () => {
    const { screen } = require('electron'); const wa = screen.getPrimaryDisplay().workArea;
    store.settings.maxPos = null; saveStore();
    if (maxWin && !maxWin.isDestroyed()) { maxWin.setBounds({ x: wa.x + wa.width - MAXW - 8, y: wa.y + wa.height - MAXH - 8, width: MAXW, height: MAXH }); maxWin.showInactive(); }
    return true;
  });
  handlePilot('max:open', () => {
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
    maxWin.savePos = () => { if (maxWin && !maxWin.isDestroyed()) { const b = maxWin.getBounds(); store.settings.maxPos = { v: 2, x: b.x, y: b.y }; saveStore(); } };
    maxWin.on('moved', maxWin.savePos);
    maxWin.on('closed', () => { maxWin = null; send('max:state', false); try { taxiUpdate(null); } catch (e) { /* rien */ } });
    send('max:state', true);
    return true;
  });
  handlePilot('max:close', () => { if (maxWin && !maxWin.isDestroyed()) maxWin.close(); return true; });
  // carte de roulage : dans sa propre fenêtre (déplaçable et redimensionnable, séparée du petit Max)
  let taxiWin = null, taxiLast = null;
  function taxiUpdate(t) {
    taxiLast = t || null;
    if (!taxiLast) { if (taxiWin && !taxiWin.isDestroyed()) taxiWin.close(); return; }
    if (taxiWin && !taxiWin.isDestroyed()) { taxiWin.webContents.send('taxi:data', taxiLast); return; }
    const { screen } = require('electron');
    const wa = screen.getPrimaryDisplay().workArea, p = store.settings.taxiPos || {};
    const inside = p.x != null && screen.getAllDisplays().some((d) => p.x >= d.bounds.x - 50 && p.x < d.bounds.x + d.bounds.width - 50 && p.y >= d.bounds.y - 10 && p.y < d.bounds.y + d.bounds.height - 50);
    const w = Math.max(310, Math.min(1600, p.w || 560)), h = Math.max(340, Math.min(1400, p.h || 520));
    taxiWin = new BrowserWindow({
      width: w, height: h, x: inside ? p.x : wa.x + 20, y: inside ? p.y : wa.y + wa.height - h - 20, minWidth: 310, minHeight: 340,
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
  taxiGuideOut = (g) => {
    send('taxi:guide', g);
    if (taxiWin && !taxiWin.isDestroyed()) taxiWin.webContents.send('taxi:guide', g);
  };
  listenPilot('max:push', (_e, d) => {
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
  listenPilot('brief:open', (_e, kind) => openBrief(kind));
  listenPilot('brief:push', (_e, d) => {
    if (!d || typeof d.html !== 'string') return;
    const kind = detKind(d.kind), win = detWins[kind];
    detLast[kind] = { sub: String(d.sub || '').slice(0, 200), html: d.html.slice(0, 200000), talking: !!d.talking };
    if (win && !win.isDestroyed()) win.webContents.send('brief:data', detLast[kind]);
  });
  listenPilot('brief:action', (_e, a) => {
    if (!a) return;
    const kind = detKind(a.kind), win = detWins[kind];
    if (!win || win.isDestroyed()) return;
    if (a.type === 'ready' && detLast[kind]) win.webContents.send('brief:data', detLast[kind]);
    if (a.type === 'close') win.close();
    if (a.type === 'listen' && kind === 'brief') send('brief:listen', true);
    if (a.type === 'opacity') win.setOpacity(Math.max(0.4, Math.min(1, +a.v || 1)));
  });
  listenPilot('max:action', (_e, a) => {
    if (!a || typeof a.type !== 'string') return;
    if (a.type === 'close') { if (maxWin && !maxWin.isDestroyed()) maxWin.close(); return; }
    if (a.type === 'taxiReady') { if (taxiWin && !taxiWin.isDestroyed() && taxiLast) {
      taxiWin.webContents.send('taxi:data', taxiLast);
      if (taxiGuide?.id === taxiLast.guide?.id) taxiWin.webContents.send('taxi:guide', guideSnapshot());
    } return; }
    if (a.type === 'taxiOpacity') { if (taxiWin && !taxiWin.isDestroyed()) taxiWin.setOpacity(Math.max(0.4, Math.min(1, +a.v || 1))); return; }
    // souris sur le copilote, ses bulles ou la carte : la fenêtre prend les clics ; ailleurs, ils passent au simulateur
    if (a.type === 'mouse' && maxWin && !maxWin.isDestroyed()) { maxWin.setIgnoreMouseEvents(!a.on, { forward: true }); return; }
    // le pilote déplace le copilote en le faisant glisser
    if (a.type === 'moveBy' && maxWin && !maxWin.isDestroyed()) {
      const b = maxWin.getBounds(); const dx = Math.round(+a.dx || 0), dy = Math.round(+a.dy || 0);
      if (Math.abs(dx) < 4000 && Math.abs(dy) < 4000) {
        const c = maxClamp(b.x + dx, b.y + dy); // jamais hors de l'écran
        maxWin.setPosition(c.x, c.y);
      }
      if (a.end) maxWin.savePos();
      return;
    }
    send('max:action', a); // la check-list et la voix sont gérées par le tracker principal
  });

  // ---------- radar météo (RainViewer, dernière image disponible) ----------
  let radarCache = null;
  handlePilot('radar:get', async () => {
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
  handlePilot('planning:get', (_e, refresh) => companyDay(!!refresh));
  handlePilot('planning:toggle', async (_e, key) => { myDay.toggle(String(key || ''), Date.now()); return companyDay(false); });
  // direction : ajouter / modifier / retirer un vol du programme
  handlePilot('flights:rows', async () => { const p = await program(true); return { admin: !!p.admin, rows: p.rows || [], source: p.source, error: p.error || '' }; });
  handlePilot('flights:save', async (_e, f) => { const r = await chat.flightSave(f || {}); if (r.ok) await program(true); return r; });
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
  handlePilot('stats:get', async () => { chatProfile(); flushLog(); return chat.companyStats(); });

  // générateur de vols du Planning du jour
  // Discord : la rotation du jour de chaque avion de la compagnie (court ou moyen-courrier selon l'avion et le jour),
  // envoyée par Planning du jour ; la journée choisie par le pilote remplace celle de son avion
  let genShown = null;
  const CAT_NAME = { court: 'Court-courrier', moyen: 'Moyen-courrier', long: 'Long-courrier' };
  const shown = (_o, r) => r;
  handlePilot('gen:fleet', (_e, list) => {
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
  handlePilot('gen:flights', async (_e, o) => { const p = await program(false); return shown(o, generateur.generate(Object.assign({}, o || {}, { now: Date.now(), program: p.list, airports: lat.BUNDLED.airports, recent: recentRoutes(3), hub: myHub() })), 'vol'); });
  handlePilot('gen:day', async (_e, o) => { const p = await program(false); return shown(o, generateur.day(Object.assign({}, o || {}, { now: Date.now(), program: p.list, airports: lat.BUNDLED.airports, recent: recentRoutes(3), hub: myHub() })), 'jour'); });
  // date locale du PC (AAAA-MM-JJ)
  const localDate = (t) => { const d = t ? new Date(t) : new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  handlePilot('scenes:status', () => {
    const community = scenes.communityDir();
    return { community, libs: community ? scenes.libraries(community, store.settings.scenesLib || []) : [], linked: (store.sceneLinks || []).map((l) => ({ icao: l.icao, name: l.name })) };
  });
  // vérification des conflits pour les aéroports de la journée (ou du vol) en cours
  handlePilot('scenes:check', () => {
    const root = scenes.packagesRoot();
    if (!root) return { error: 'Je ne trouve pas le dossier des paquets de MSFS 2024.' };
    const icaos = store.genDay ? store.genDay.flatMap((f) => [f.from, f.to]) : store.genFlight ? [store.genFlight.from, store.genFlight.to] : [];
    if (!icaos.length) return { error: 'Choisis d’abord une journée ou un vol : je vérifie les scènes de ses aéroports.' };
    return { conflicts: scenes.conflicts(icaos, root), icaos: [...new Set(icaos)] };
  });
  handlePilot('scenes:chooseLib', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Dossier de ta bibliothèque de scènes (celle d’Addons Linker)', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.settings.scenesLib = [...new Set([...(store.settings.scenesLib || []), r.filePaths[0]])];
    saveStore();
    if (store.genDay) scenesApply(store.genDay.flatMap((f) => [f.from, f.to])); else if (store.genFlight && !store.genFlight.doneAt) scenesApply([store.genFlight.from, store.genFlight.to]);
    return store.settings.scenesLib;
  });
  handlePilot('gen:get', () => ({ flight: store.genFlight || null, day: store.genDay || null, airports: lat.BUNDLED.airports, hub: myHub(), hubName: (hubs.byIcao(myHub()) || {}).short || myHub(),
    dayDate: store.genDayDate || (store.genDay && store.genFlight && store.genFlight.pickedAt ? localDate(store.genFlight.pickedAt) : null), today: localDate() }));
  // « Ma journée » sur Discord (#planning-du-jour) : les vols qui restent à faire, envoyés quand la journée change
  // ce qui s'affiche : les rotations du jour de chaque avion, une par catégorie (la journée choisie remplace celle de sa catégorie)
  let dayTimer = null; let daySent = '';
  function discordDayList() {
    if (store.settings.discordFlights === false) return { list: [], label: '' };
    const mine = Array.isArray(store.genDay) ? store.genDay.filter((f) => !f.doneAt) : store.genFlight && !store.genFlight.doneAt ? [store.genFlight] : [];
    if (mine.some(f => f.type === 'A359')) return { list: [], label: '' }; // planning A350 de test : pas d’annonce Discord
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
      if ((store.genFlight || {}).type === 'A359' || (store.genDay || []).some(f => f.type === 'A359')) return;
      const d = discordDayList();
      const key = JSON.stringify([d.label, d.list.map((f) => [f.number, f.from, f.to, f.depEst, f.reg, f.grp])]);
      if (key === daySent) return; // rien n'a changé : pas de nouveau message
      try { chatProfile(); const r = await chat.discordDay(d.list, d.label); if (r.ok) daySent = key; } catch (e) { /* Discord indisponible : la liste se refera au prochain changement */ }
    }, 2500);
  }
  onDayChanged = discordDayPush;
  setTimeout(async () => { if (!genShown) await regenShown(); discordDayPush(); }, 15000); // au lancement : la liste Discord reprend la journée en cours (ou la dernière catégorie choisie)
  // journée complète : tous les vols sont gardés, le premier devient le vol en cours
  handlePilot('gen:pickDay', (_e, legs) => {
    const k = ['key', 'number', 'from', 'to', 'fromName', 'toName', 'distKm', 'cat', 'type', 'model', 'blockMin', 'depEst', 'arrEst', 'dep', 'block', 'reg', 'toHub'];
    store.genDay = Array.isArray(legs) && legs.length ? legs.slice(0, 8).map((f) => Object.fromEntries(k.map((x) => [x, f[x]]))) : null;
    store.genFlight = store.genDay ? Object.assign({}, store.genDay[0], { pickedAt: Date.now() }) : null;
    store.genDayDate = store.genDay ? localDate() : null; // jour de la journée : le lendemain, une journée pas finie est remplacée
    saveStore();
    if (store.genDay) scenesApply(store.genDay.flatMap((f) => [f.from, f.to])); else scenesRelease();
    discordDayPush();
    return { flight: store.genFlight, day: store.genDay, dayDate: store.genDayDate };
  });
  handlePilot('gen:pick', (_e, f) => {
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
  handlePilot('logbook:pdf', async () => {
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
  handlePilot('flights:remove', async (_e, n) => { const r = await chat.flightRemove(String(n || '')); if (r.ok) await program(true); return r; });

  // ---------- voix de Max ----------
  const voice = new MaxVoice(path.join(dataDir(), 'voix'));
  voice.on('status', (s) => send('voice:status', s));
  // Ancienne voix (Kokoro) installée : la nouvelle voix de Max (Pierre 25 ans) s'installe toute seule à sa place
  try { if (!voice.status().installed && fs.existsSync(path.join(dataDir(), 'voix', 'kokoro-v1.0.onnx'))) setTimeout(() => voice.download(), 8000); } catch (e) { /* rien */ }
  handlePilot('voice:status', () => voice.status());
  handlePilot('voice:download', () => voice.download());
  // La voix tourne dans son propre processus, fermé après 3 minutes sans parler : la mémoire est rendue à Windows.
  const voiceProc = new Proc(path.join(__dirname, 'voice-worker.js'), [path.join(dataDir(), 'voix')], 3 * 60000, 'Voix de Max');
  // voix Azure (si une clé est réglée), sinon la voix installée sur le PC
  let azureVoice = null, azureFail = '';
  handlePilot('voice:speak', async (_e, text, force) => {
    if (!force && !store.settings.maxVoice) return null;
    const st = store.settings;
    if (st.azureKey && st.voiceEngine !== 'piper') {
      try {
        if (!azureVoice) azureVoice = new (require('./azure-voice').AzureVoice)(app.getPath('userData'));
        const r = await azureVoice.speak(require('./voice').speakable(String(text || '').slice(0, 600), true), { key: st.azureKey, region: st.azureRegion, voice: st.azureVoice });
        azureFail = '';
        return r;
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (msg !== azureFail) { azureFail = msg; jlog('alerte', 'voix Azure : ' + msg + ' (voix du PC à la place)'); }
        if (!voice.status().installed) return force ? { error: 'voix Azure : ' + msg } : null;
      }
    }
    if (!voice.status().installed) return null;
    try { return await voiceProc.call({ text: String(text || '').slice(0, 600) }); } catch (e) {
      const msg = String((e && e.message) || e);
      try { fs.appendFileSync(path.join(app.getPath('userData'), 'erreurs.log'), new Date().toISOString() + ' v' + VERSION + ' voix de Max : ' + msg + '\n'); } catch (err) { /* rien */ }
      console.error('voix de Max :', e);
      return force ? { error: msg } : null; // l'essai « Écouter Max » affiche la cause
    }
  });
  handlePilot('voice:preload', () => { if (store.settings.maxVoice && voice.status().installed) voiceProc.post({ warm: true }); return true; });
  handlePilot('voice:remove', () => { voiceProc.stop(); return voice.remove(); });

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
  handlePilot('pistes:get', async (_e, plan, force) => {
    if (!plan || !plan.origin || !plan.destination) return null;
    const one = async (ap, metar, kind) => {
      const key = ap.icao + kind;
      const c = pisteCache.get(key);
      if (!force && c && Date.now() - c.at < 5 * 60000) { jlog('pistes', runwayDecision(c, true)); return c; }
      const live = await liveNotams(ap.icao);
      try { const d = await pistes.active(Object.assign({}, ap, { metar }, live ? { notams: live } : {}), kind); d.notamSource = live ? 'live' : 'simbrief'; pisteCache.set(key, d); jlog('pistes', runwayDecision(d, false)); return d; } catch (e) { const result = { icao: ap.icao, kind, rwy: null, error: String((e && e.message) || e) }; jlog('pistes', runwayDecision(result, false)); return result; }
    };
    const [dep, arr] = await Promise.all([one(plan.origin, plan.metarDep, 'dep'), one(plan.destination, plan.metarArr, 'arr')]);
    // Partage local des observations de pistes avec ATC (pas une clairance).
    try {
      const dir = path.join(require('os').homedir(), 'AppData', 'Local', 'LesAilesTricolores');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'max-runways.json');
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), origin: plan.origin.icao, destination: plan.destination.icao, dep, arr }));
      fs.renameSync(tmp, file);
    } catch (e) { /* ATC facultatif */ }
    return { dep, arr };
  });

  // Pistes fermées par NOTAM au départ, à l'arrivée et au dégagement : NOTAM réels (FAA), sinon ceux du dossier SimBrief
  handlePilot('notams:closed', async (_e, plan) => {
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
  // plans des aéroports de départ et d'arrivée chargés dès le début du vol (gardés 30 jours sur le PC) :
  // la carte de roulage est prête à l'arrivée même si OpenStreetMap est saturé à ce moment-là ; nouvel essai toutes les 3 minutes
  airportsPrefetch = (plan) => {
    const aps = [plan && plan.origin, plan && plan.destination].filter((a) => a && /^[A-Z0-9]{4}$/.test(a.icao || '') && isFinite(+a.lat) && isFinite(+a.lon));
    const fl = flight;
    const go = (a, n) => roulage.airport(a.icao, +a.lat, +a.lon).catch(() => { if (n < 20 && flight === fl && fl) setTimeout(() => go(a, n + 1), 180000); });
    aps.forEach((a, i) => setTimeout(() => go(a, 1), 2000 + i * 5000));
  };
  handlePilot('app:show', () => { showMain(); return true; });
  // ap : { icao, lat, lon } ; rwy : piste de départ (ex. 27L) ; pos : position de l'avion (facultative)
  // opts.to = 'park' : roulage à l'arrivée jusqu'au parking (opts.park = place demandée, ex. « F23 »)
  let taxiRequest = 0;
  handlePilot('roulage:get', async (_e, ap, rwy, pos, opts) => {
    const finish = (status, r) => { jlog('roulage', taxiDecision(ap, rwy, opts, status, r)); return r; };
    const routed = (r, result) => finish(r.ok ? r.approx ? 'route-approximative' : 'route-calculée' : 'route-impossible', result);
    const request = ++taxiRequest;
    if (opts?.preview && taxiGuide) {
      taxiGuideOut({ id: taxiGuide.id, info: null });
      taxiGuide = null;
    }
    const guide = (...args) => request === taxiRequest ? startTaxiGuide(...args) : null;
    try {
      if (!ap || !ap.icao) return finish('sans-plan', { ok: false, error: 'Charge d’abord ton plan SimBrief.' });
      if (opts?.to === 'park' && opts.atc?.from === 'atc-lat' && opts.atc.stand && opts.ofp && store.settings.batcSync !== false) {
        const d = await require('./paliers').readTrackerTaxiArrival();
        const scene = require('./arrival-taxi').sceneArrivalRoute(d, opts.ofp, opts.atc.stand, ap, pos);
        if (scene) return finish('route-scène-msfs', { ...scene, atc: opts.atc, guide: guide(scene.route) });
      }
      const data = await roulage.airport(ap.icao, +ap.lat, +ap.lon);
      if (opts && opts.to === 'park') {
        const base = { ok: true, icao: ap.icao, rwy: '', thr: null, toPark: true, ways: data.ways.map((w) => ({ k: w.k, ref: w.ref, g: w.g })), center: { lat: +ap.lat, lon: +ap.lon } };
        if (opts.atc && opts.atc.kind === 'arr' && (opts.atc.via || []).length) {
          const park = opts.atc.stand ? roulageMod.findPark(data, opts.atc.stand, null) : roulageMod.findPark(data, opts.park, { lat: +ap.lat, lon: +ap.lon }); // « your gate via … » : place prévue
          if (park) park.gate = park.gate || !!opts.atc.gate;
          base.park = park || null;
          if (!pos || !isFinite(pos.lat)) return finish('position-manquante', Object.assign(base, { route: null, say: 'Le contrôle te donne : via ' + opts.atc.via.join(', ') + ' jusqu’' + (opts.atc.stand ? 'au ' + (opts.atc.gate ? 'gate ' : 'stand ') + opts.atc.stand : 'à ta place') + '.' }));
          const r = roulageMod.routeVia(data, pos, { via: opts.atc.via, crossings: opts.atc.crossings, park: park || null });
          if (r.ok && !park && opts.atc.stand) r.park = { ref: opts.atc.stand, gate: !!opts.atc.gate };
          // Un point OSM ou le bout d’une voie ne prouve pas l’emplacement du poste de la scène.
          if (r.ok) r.approx = true;
          return routed(r, Object.assign(base, { guide: guide(r), route: r.ok ? r : null, atc: opts.atc,
            say: 'Le contrôle te donne : via ' + opts.atc.via.join(', ') + '. ' +
              (r.ok ? 'Tracé indicatif jusqu’aux environs du poste ; suis le marquage de ta scène.' : r.error) }));
        }
        // contrôle sans chemin (« taxi to gate K45 », « taxi to your gate ») : plus court chemin jusqu'à cette place, sinon celle prévue
        const want = (opts.atc && opts.atc.kind === 'arr' && opts.atc.stand) || opts.park;
        const park = roulageMod.findPark(data, want, { lat: +ap.lat, lon: +ap.lon });
        if (park && opts.atc && opts.atc.gate) park.gate = true;
        if (!park) return finish('parking-inconnu', Object.assign(base, { route: null, say: opts.park ? 'Je ne trouve pas le parking ' + opts.park + ' sur le plan de ' + ap.icao + '.' : 'OpenStreetMap ne connaît pas les places de parking de ' + ap.icao + '. Voici le plan des taxiways.' }));
        base.park = park;
        if (!pos || !isFinite(pos.lat) || roulageMod.distM(pos, { lat: +ap.lat, lon: +ap.lon }) > 6000) {
          return finish('position-manquante', Object.assign(base, { route: null, say: 'Une fois posé à ' + ap.icao + ', je te montre le chemin jusqu’' + (park.gate ? 'à la porte ' : 'au parking ') + park.ref + '. En attendant, voici le plan de l’aéroport.' }));
        }
        const r = roulageMod.route(data, pos, null, { park });
        if (r.ok) r.approx = true;
        return routed(r, Object.assign(base, { guide: guide(r), route: r.ok ? r : null, atc: opts.atc || null,
          say: r.ok ? 'Tracé indicatif vers le poste ' + park.ref + ' (OpenStreetMap). Confirme ta place sur le marquage de ta scène.' : r.error }));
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
      if (opts && opts.atc && opts.atc.kind === 'dep' && (opts.atc.via || []).length) { // sans taxiways donnés : plus court chemin (plus bas)
        const said = 'Le contrôle te donne : via ' + opts.atc.via.join(', ') + ' jusqu’au point d’arrêt ' + (opts.atc.holding || '') + ' de la piste ' + rwy + '.';
        if (!pos || !isFinite(pos.lat)) return finish('position-manquante', Object.assign(base, { route: null, atc: opts.atc, say: said }));
        const r = roulageMod.routeVia(data, pos, { via: opts.atc.via, crossings: opts.atc.crossings, holding: opts.atc.holding, thr });
        return routed(r, Object.assign(base, { guide: guide(r, rwy, opts.atc.holding), route: r.ok ? r : null, atc: opts.atc, say: r.ok ? roulageMod.sentence(r, rwy) : said + ' ' + r.error }));
      }
      if (opts?.preview) return finish('aperçu-provisoire', Object.assign(base, { rwy: '', thr: null, route: null,
        say: 'Aperçu de l’aéroport. Attends la consigne de roulage du contrôle avant de suivre un itinéraire.' }));
      if (!rwy || !thr) return finish('seuil-inconnu', Object.assign(base, { route: null, say: rwy ? 'Je ne trouve pas la piste ' + rwy + ' sur le plan de ' + ap.icao + '.' : 'Je ne connais pas encore ta piste de départ.' }));
      if (!pos || !isFinite(pos.lat) || roulageMod.distM(pos, { lat: +ap.lat, lon: +ap.lon }) > 6000) {
        return finish('position-manquante', Object.assign(base, { route: null, say: 'Place l’avion au parking de ' + ap.icao + ' et je te montre le chemin jusqu’à la piste ' + rwy + '.' }));
      }
      const r = roulageMod.route(data, pos, thr);
      return routed(r, Object.assign(base, { guide: opts?.atc ? guide(r, rwy, opts.atc.holding) : null,
        atc: opts?.atc || null, route: r.ok ? r : null, say: roulageMod.sentence(r, rwy) }));
    } catch (e) { return finish('chargement-en-échec', { ok: false, error: String((e && e.message) || e) }); }
  });

  // ---------- synchro BeyondATC : roulage donné par le contrôle ----------
  const batc = new (require('./beyondatc').BeyondAtc)();
  // ATC Les Ailes Tricolores : même lecture, depuis son propre fichier de roulages
  const latAtc = new (require('./beyondatc').BeyondAtc)(require('./beyondatc').LAT_ATC_LOG);
  const batcApply = () => { if (!pilotAccess.allowed || store.settings.batcSync === false) { batc.stop(); latAtc.stop(); } else { batc.start(); latAtc.start(); } };
  batc.on('taxi', (t) => send('batc:taxi', t));
  latAtc.on('taxi', (t) => send('batc:taxi', Object.assign(t, { from: 'atc-lat' })));
  latAtc.on('push', (p) => send('batc:push', p)); // repoussage approuvé par l'ATC LAT : carte de roulage tout de suite
  // avions LAT du trafic de l'ATC Les Ailes Tricolores : position lue toutes les 5 s (fichier écrit par l'ATC)
  const ATC_TRAFFIC = path.join(require('os').homedir(), 'AppData', 'Local', 'LesAilesTricolores', 'atc-traffic.json');
  let atcTrafficSent = false;
  setInterval(() => {
    let list = [];
    try {
      const d = JSON.parse(fs.readFileSync(ATC_TRAFFIC, 'utf8'));
      if (d && Date.now() - d.at < 30000 && Array.isArray(d.aircraft)) list = d.aircraft.slice(0, 60);
    } catch (e) { /* ATC pas lancé */ }
    if (list.length || atcTrafficSent) send('atc:traffic', list);
    atcTrafficSent = list.length > 0;
  }, 5000);
  batc.on('push', (p) => send('batc:push', p));
  batc.on('clearance', (c) => send('batc:clearance', c)); // SID donnée par le contrôle
  // (Max ne règle plus le transpondeur : il ne touche plus à l'avion)
  // autobrake conseillé (briefing) : d'après la piste choisie et le METAR d'arrivée envoyés par le tracker
  handlePilot('approche:advice', (_e, x) => require('./approches').autobrakeAdvice(x || {}));
  // Approche conseillée à l'arrivée (ILS / RNAV / VOR), STAR vers la piste et QNH réel
  handlePilot('approche:conseil', async (_e, x) => {
    x = x || {};
    const A = require('./approches');
    let procs = null; try { procs = await sim.procedures(x.icao); } catch (e) { procs = null; }
    const adv = A.advise({ procs, rwy: x.rwy, metar: x.metar, plan: { star: x.star, route_points: x.route_points } });
    return { adv, text: A.phrase(adv, x.say || x.icao), body: A.phrase(adv, '', { body: true }), sim: !!procs };
  });
  // Départ : SID qui part de la piste conseillée, QNH réel
  handlePilot('depart:conseil', async (_e, x) => {
    x = x || {};
    const A = require('./approches');
    let procs = null; try { procs = await sim.procedures(x.icao); } catch (e) { procs = null; }
    const adv = A.adviseDep({ procs, rwy: x.rwy, metar: x.metar, plan: { sid: x.sid, route_points: x.route_points } });
    return { adv, body: A.phraseDep(adv), sim: !!procs };
  });
  handlePilot('atc:departure', () => store.settings.batcSync === false ? null : require('./paliers').readTrackerDeparture());
  handlePilot('batc:status', () => ({ on: store.settings.batcSync !== false, found: batc.exists(), last: batc.last }));

  app.on('will-quit', () => { voiceProc.stop(); });
  app.on('before-quit', () => saveFlightState(true));

  handlePilot('app:init', () => {
    refreshFleet();
    return { version: VERSION, showNews: !!store.lastSeenVersion && store.lastSeenVersion !== VERSION, firstRun: !store.lastSeenVersion, store, reports: listReports(), sim: { connected: sim.connected }, flight: flight ? { phase: flight.engine.phase, plan: flight.plan, mode: flight.mode, aircraft: flight.aircraft, missionId: flight.missionId, resumed: !!flight.resumed } : null };
  });
  ipcMain.handle('update:get', () => upd);
  ipcMain.handle('update:check', () => { checkUpdateNow(); return upd; });
  ipcMain.handle('update:install', () => {
    if (upd.state === 'ready') {
      stopFlight(true); updInstalling = true;
      setImmediate(() => { try { autoUpdater.quitAndInstall(true, true); } catch (e) { updInstalling = false; upd.state = 'blocked'; upd.failed = { version: upd.version }; upd.error = String((e && e.message) || e).slice(0, 300); updSend(); } });
    }
    return true;
  });
  ipcMain.handle('update:manual', () => { shell.openExternal(upd.direct); return true; });
  handlePilot('update:failedSeen', () => { upd.failed = null; return true; });
  handlePilot('changelog:get', () => CHANGELOG);
  handlePilot('changelog:seen', () => { store.lastSeenVersion = VERSION; saveStore(); return true; });
  // fond d'écran : un fond intégré, ou la photo choisie par le pilote (copiée dans le dossier du tracker)
  const WALL_EXT = ['jpg', 'jpeg', 'png', 'webp'];
  const wallFile = () => { for (const x of WALL_EXT) { const f = path.join(app.getPath('userData'), 'fond-perso.' + x); if (fs.existsSync(f)) return f; } return null; };
  const wallData = () => { const f = wallFile(); if (!f) return null; const x = path.extname(f).slice(1).replace('jpg', 'jpeg'); return 'data:image/' + x + ';base64,' + fs.readFileSync(f).toString('base64'); };
  handlePilot('wall:get', () => { const w = store.settings.wallpaper || { kind: 'cockpit', veil: 0.88 }; return Object.assign({}, w, { photo: w.kind === 'photo' ? wallData() : null, hasPhoto: !!wallFile() }); });
  handlePilot('wall:set', (_e, w) => {
    const kinds = ['cockpit', 'ciel', 'tricolore', 'nuit', 'uni', 'photo'];
    const cur = store.settings.wallpaper || { kind: 'cockpit', veil: 0.88 };
    const next = { kind: kinds.includes(w && w.kind) ? w.kind : cur.kind, veil: Math.max(0.4, Math.min(0.97, +((w && w.veil) != null ? w.veil : cur.veil) || 0.88)) };
    if (next.kind === 'photo' && !wallFile()) next.kind = cur.kind === 'photo' ? 'cockpit' : cur.kind;
    store.settings.wallpaper = next; saveStore();
    return Object.assign({}, next, { photo: next.kind === 'photo' ? wallData() : null, hasPhoto: !!wallFile() });
  });
  handlePilot('wall:pick', async () => {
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
  handlePilot('settings:set', (_e, s) => { const df = store.settings.discordFlights; store.settings = Object.assign({}, store.settings, s); saveStore(); if (store.settings.discordFlights !== df) onDayChanged(); discordApply(); trayRefresh(); chatUpdate(); try { batcApply(); } catch (e) { /* pas encore prêt */ } return store.settings; });
  handlePilot('fleet:set', (_e, fleet) => { store.fleet = Array.isArray(fleet) ? fleet : []; saveStore(); return store.fleet; });
  handlePilot('simbrief:load', async () => fetchOfp(store.settings.simbrief));
  // vol de démonstration : réservé à la direction (admin du tracker), vérifié auprès du serveur
  const adminNow = async () => { try { chatProfile(); await chat.session(); return !!(chat.me && chat.me.admin); } catch (e) { return false; } };
  handlePilot('app:isAdmin', () => adminNow());
  handlePilot('demo:plan', async () => ((await adminNow()) ? demoPlan() : null));

  handlePilot('flight:start', async (_e, o) => {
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
  handlePilot('flight:stop', () => { stopFlight(); return { ok: true }; });

  handlePilot('feedback:save', (_e, f) => {
    const item = Object.assign({ date: new Date().toISOString(), version: VERSION, pilot: store.settings.pilot }, f);
    store.feedback.unshift(item);
    store.feedback = store.feedback.slice(0, 100);
    saveStore();
    return store.feedback;
  });
  handlePilot('reports:list', () => listReports());
  handlePilot('ach:get', () => {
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
  handlePilot('ua:get', () => uaRefresh());
  handlePilot('ua:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir le dossier « Announcements » d’Universal Announcer', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return uaRefresh();
    store.settings.uaDir = r.filePaths[0]; saveStore(); return uaRefresh();
  });
  handlePilot('ua:reset', () => { store.settings.uaDir = ''; saveStore(); return uaRefresh(); });
  handlePilot('ua:file', (_e, key, aircraft) => (uaState.dir ? ua.fileFor(uaState.dir, ua.MAP[String(key || '')], aircraft) : null));
  handlePilot('ua:files', (_e, aircraft) => {
    const out = {};
    for (const [key, name] of Object.entries(ua.MAP)) {
      const f = uaState.dir ? ua.fileFor(uaState.dir, name, aircraft) : null;
      out[key] = { ua: name, file: f, name: f ? path.basename(f) : '', folder: f ? path.basename(path.dirname(f)) : '' };
    }
    return out;
  });
  handlePilot('ua:open', () => (uaState.dir ? shell.openPath(uaState.dir) : ''));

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
  handlePilot('livrees:share', async (_e, id) => {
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
  handlePilot('livrees:unshare', async (_e, sid) => { chatProfile(); const r = await chat.unshareLivery(String(sid || '')); liv.sharedAt = 0; return r; });
  liv.on('job', (j) => send('livrees:job', j));
  // livrée perso depuis le PC : un .zip ou un dossier, installée tout de suite dans Community
  handlePilot('livrees:addPerso', async (_e, kind) => {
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
  handlePilot('livrees:persoType', (_e, id, type) => liv.perso.setType(String(id || ''), String(type || '')));
  handlePilot('livrees:forgetPerso', (_e, id) => { id = String(id || ''); try { liv.remove(id, liv.perso.list()); } catch (err) { /* pas installée par le tracker */ } return liv.perso.forget(id); });
  // livrées que le pilote ne veut plus voir (supprimées de sa liste) : le tracker les cache, on peut les réafficher
  const hiddenLiv = () => (store.settings.hiddenLiveries = Array.isArray(store.settings.hiddenLiveries) ? store.settings.hiddenLiveries : []);
  handlePilot('livrees:list', async (_e, force) => {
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
  handlePilot('livrees:delete', async (_e, id, definitive) => {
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
  handlePilot('livrees:restore', async (_e, id) => {
    if (!(await isAdmin())) return false;
    id = String(id || '');
    store.settings.deletedLiveries = (store.settings.deletedLiveries || []).filter((x) => x !== id);
    store.settings.hiddenLiveries = hiddenLiv().filter((x) => x !== id);
    saveStore(); return true;
  });
  handlePilot('livrees:unhideAll', async () => {
    if (!(await isAdmin())) return false;
    store.settings.hiddenLiveries = []; saveStore(); return true;
  });
  handlePilot('livrees:install', (_e, id) => { liv.install(String(id || '')); return true; });
  handlePilot('livrees:remove', async (_e, id) => liv.remove(String(id || ''), await liv.catalogue(false)));
  handlePilot('livrees:pickCommunity', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choisir le dossier Community de MSFS 2024', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    store.settings.community = r.filePaths[0]; saveStore();
    return liv.list(false);
  });
  handlePilot('livrees:resetCommunity', () => { store.settings.community = ''; saveStore(); return liv.list(false); });
  handlePilot('livrees:openCommunity', () => { const c = liv.community(); return c ? shell.openPath(c) : ''; });

  handlePilot('folder:open', (_e, which) => {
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
  handlePilot('sim:launch', async () => {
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
  sim.on('status', (st) => { if (st && st.connected === false) cancelFlight('simulateur fermé'); });
  sim.on('insim', (v) => { if (v === false) cancelFlight('retour au menu de MSFS'); });
  // MSFS fermé : REX Atmos fermé aussi (réglage), une fois que MSFS n'est vraiment plus lancé
  let simWasUp = false;
  sim.on('status', (st) => {
    if (st && st.connected) { simWasUp = true; return; }
    if (!simWasUp || store.settings.closeRex === false) return;
    simWasUp = false;
    setTimeout(() => require('./rex').closeRexIfSimGone().then((r) => { if (r.done) jlog('simu', 'MSFS fermé : REX Atmos fermé (' + r.names.join(', ') + ')'); }).catch(() => {}), 8000); // MSFS met quelques secondes à se fermer
  });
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
  listenPilot('journal:add', (_e, kind, text) => jlog(String(kind || 'écran').slice(0, 20), text));
  handlePilot('journal:recent', () => ({ text: getJournal().recent() }));
  handlePilot('journal:export', async () => {
    try {
      const st = store.settings || {};
      const head = 'Simulateur ' + (sim.connected ? 'connecté' : 'non connecté') + ' · vol ' + (flight ? (flight.mode || '') + ' ' + ((flight.plan && flight.plan.origin && flight.plan.origin.icao) || '') + '→' + ((flight.plan && flight.plan.destination && flight.plan.destination.icao) || '') : 'aucun') +
        ' · aide au pilotage ' + (st.autoApproach === true ? 'oui' : 'non') + ' · Max au FCU ' + (st.autoFcu === true ? 'oui' : 'non') + ' · voix ' + (st.maxVoice ? 'oui' : 'non') + ' · BeyondATC ' + (st.batcSync !== false ? 'oui' : 'non');
      const text = getJournal().export(head);
      const def = path.join(app.getPath('desktop'), 'journal-tracker-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt');
      const r = await dialog.showSaveDialog(win, { title: 'Enregistrer le journal de bugs', defaultPath: def, filters: [{ name: 'Texte', extensions: ['txt'] }] });
      if (r.canceled || !r.filePath) return { ok: false };
      fs.writeFileSync(r.filePath, text);
      shell.showItemInFolder(r.filePath);
      return { ok: true, file: r.filePath };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  sim.on('data', (t) => { if (!pilotAccess.allowed || (flight && flight.mode === 'demo')) return; if (flight) flight.title = t.title; handleTelemetry(t); });

  listenPilot('tray:status', (_e, st) => { trayState = Object.assign({}, trayState, st || {}); trayRefresh(); discordUpdate(); chatUpdate(); });
  sim.on('status', () => trayRefresh());
  let running = false, startedOnce = false;
  pilotAccess.on('change', state => {
    if (accessWindow && !accessWindow.isDestroyed()) accessWindow.webContents.send('tracker-access:changed', state);
    if (pilotAccess.allowed === running) return;
    running = pilotAccess.allowed;
    if (running) {
      restoreFlightState();
      createWindow(!startedOnce && process.argv.includes('--cache') && !accessWindow);
      startedOnce = true;
      accessWindow?.close();
      if (!tray) createTray();
      startCommunity();
      batcApply();
      discordApply();
      sim.start();
      return;
    }

    showPilotAccess();
    stopFlight(true);
    sim.stop();
    batcApply();
    discordStop();
    voiceProc.stop();
    if (tray) { tray.destroy(); tray = null; }
    for (const window of BrowserWindow.getAllWindows()) if (window !== accessWindow) window.destroy();
  });
  showPilotAccess();
  setupUpdater();
  chatInit();
  pilotAccess.start();
  careerData.refresh('chat.json').then(chatInit).catch(() => {});
});

app.on('window-all-closed', () => { sim.stop(); discordStop(); app.quit(); });
