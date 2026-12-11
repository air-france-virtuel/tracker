'use strict';
// Connexion à Microsoft Flight Simulator (2020 / 2024) par SimConnect.
// Se reconnecte tout seul si le simulateur est fermé ou pas encore lancé.

const { EventEmitter } = require('events');
const { open, Protocol, SimConnectDataType, SimConnectPeriod, SimConnectConstants, RawBuffer } = require('node-simconnect');
const EV_SIM = 801; // événement système « Sim » : 1 en vol, 0 au menu de MSFS (vol quitté)
const EV_XPNDR = 800; // événement XPNDR_SET (code transpondeur, n'importe quel avion, Fenix compris)

const DEF = 1;
const REQ = 1;
// Données des check-lists de Max (volets, feux, altimètre…) : demande à part, une fois par seconde,
// pour qu'un souci sur l'une d'elles ne gêne jamais le suivi du vol.
const DEF2 = 2;
const REQ2 = 2;
const XVARS = [
  ['FLAPS HANDLE INDEX', 'number'],
  ['LIGHT LANDING', 'bool'],
  ['LIGHT BEACON', 'bool'],
  ['LIGHT STROBE', 'bool'],
  ['KOHLSMAN SETTING MB', 'millibars'],
  ['SPOILERS HANDLE POSITION', 'percent'],
  ['AUTOPILOT MASTER', 'bool'],
  // altitude comme sur l'écran de vol : barométrique (calage de l'altimètre) et niveau de vol standard
  ['PLANE ALTITUDE', 'feet'],
  ['INDICATED ALTITUDE', 'feet'],
  ['PRESSURE ALTITUDE', 'feet'],
  // repoussage (tracteur du simulateur ou de GSX) : 0, 1, 2 = en cours, 3 = aucun
  ['PUSHBACK STATE:0', 'enum'],
  // déclinaison magnétique (cap vrai − cap magnétique) : vent magnétique pour le MCDU
  ['PLANE HEADING DEGREES TRUE', 'degrees'],
  ['PLANE HEADING DEGREES MAGNETIC', 'degrees'],
  // heure UTC du simulateur (secondes depuis 0 h) : temps restant avant le TOD lu dans le F-PLN du Fenix
  ['ZULU TIME', 'seconds'],
  // masse de l'avion : vitesses green dot et S pour sortir les volets comme en vrai
  ['TOTAL WEIGHT', 'pounds']
];

// FCU du Fenix A320 (variables « L: » de l'avion, lues une fois par seconde ; sur un autre avion elles valent 0)
const DEF3 = 3;
const REQ3 = 3;
const FENIX = ['L:N_FCU_ALTITUDE', 'L:I_FCU_ALTITUDE_MANAGED', 'L:E_FCU_ALTITUDE', 'L:S_FCU_ALTITUDE', 'L:I_FCU_AP1', 'L:I_FCU_AP2',
  // copilote d'approche : volets (0 à 4 = FULL), train (0 rentré, 1 sorti), spoilers (0 armés, 1 rentrés), phares d'atterrissage (0 rentrés, 1 éteints, 2 allumés), autobrake (voyants)
  'L:S_FC_FLAPS', 'L:S_MIP_GEAR', 'L:A_FC_SPEEDBRAKE', 'L:S_OH_EXT_LT_LANDING_L', 'L:S_OH_EXT_LT_LANDING_R', 'L:I_MIP_AUTOBRAKE_LO_L', 'L:I_MIP_AUTOBRAKE_MED_L',
  // frein de parking du Fenix (le frein « standard » de MSFS ne le voit pas toujours)
  'L:S_MIP_PARKING_BRAKE',
  // copilote complet : signes ceinture (0/1), beacon (0/1), strobes (0 off, 1 auto, 2 on), feu de nez (0 off, 1 taxi, 2 TO), turnoff (0/1),
  // TCAS (0 STBY, 1 TA, 2 TA/RA), transpondeur (0 STBY, 1 AUTO, 2 ON), APU (master, AVAIL, bleed), autobrake MAX,
  // altimètres : mode STD/QNH (voyant), boutons STD (compteurs), bouton de calage (compteur, 1 hPa par cran), calage affiché, unité (1 = hPa)
  'L:S_OH_SIGNS', 'L:S_OH_EXT_LT_BEACON', 'L:S_OH_EXT_LT_STROBE', 'L:S_OH_EXT_LT_NOSE', 'L:S_OH_EXT_LT_RWY_TURNOFF',
  'L:S_XPDR_MODE', 'L:S_XPDR_OPERATION', 'L:S_OH_ELEC_APU_MASTER', 'L:I_OH_ELEC_APU_START_U', 'L:S_OH_PNEUMATIC_APU_BLEED', 'L:I_MIP_AUTOBRAKE_MAX_L',
  'L:I_FCU_EFIS1_QNH', 'L:I_FCU_EFIS2_QNH', 'L:S_FCU_EFIS1_BARO_STD', 'L:S_FCU_EFIS2_BARO_STD', 'L:E_FCU_EFIS1_BARO', 'L:E_FCU_EFIS2_BARO',
  'L:N_FCU_EFIS1_BARO_HPA', 'L:N_FCU_EFIS2_BARO_HPA', 'L:S_FCU_EFIS1_BARO_MODE',
  // GSX : état des services (4 demandé, 5 en cours, 6 terminé), passagers, passerelle (voir gsx.js)
  ...require('./gsx').VARS.map((n) => 'L:' + n),
  // code transpondeur affiché sur le panneau ATC du Fenix (pour vérifier le code mis par Max)
  'L:N_FREQ_XPDR_SELECTED',
  // mode approche (APPR) armé : voyant du bouton
  'L:I_FCU_APPR',
  // vitesse du FCU : bouton (compteurs tourné / tiré-poussé), vitesse affichée, voyant vitesse gérée, mode Mach
  'L:E_FCU_SPEED', 'L:S_FCU_SPEED', 'L:N_FCU_SPEED', 'L:I_FCU_SPEED_MANAGED', 'L:I_FCU_MACH_MODE',
  // embarquement GSX (6 = terminé) et bagages chargés (%) : le copilote démarre l'APU
  'L:FSDT_GSX_BOARDING_STATE', 'L:FSDT_GSX_BOARDING_CARGO_PERCENT'];
// commandes que Max peut actionner (une définition chacune) : positions écrites telles quelles, ou compteurs (boutons tournés / tirés)
const FENIX_WRITE = {};
['E_FCU_ALTITUDE', 'S_FCU_ALTITUDE', 'S_FC_FLAPS', 'S_MIP_GEAR', 'A_FC_SPEEDBRAKE', 'S_OH_EXT_LT_LANDING_L', 'S_OH_EXT_LT_LANDING_R', 'S_MIP_AUTOBRAKE_LO', 'S_MIP_AUTOBRAKE_MED',
  'S_OH_SIGNS', 'S_OH_EXT_LT_BEACON', 'S_OH_EXT_LT_STROBE', 'S_OH_EXT_LT_NOSE', 'S_OH_EXT_LT_RWY_TURNOFF', 'S_XPDR_MODE', 'S_XPDR_OPERATION',
  'S_OH_ELEC_APU_MASTER', 'S_OH_ELEC_APU_START', 'S_OH_PNEUMATIC_APU_BLEED', 'S_MIP_AUTOBRAKE_MAX',
  'S_FCU_EFIS1_BARO_STD', 'S_FCU_EFIS2_BARO_STD', 'E_FCU_EFIS1_BARO', 'E_FCU_EFIS2_BARO', 'S_FCU_APPR', 'E_FCU_SPEED', 'S_FCU_SPEED'].forEach((n, i) => { FENIX_WRITE[n] = 10 + i; });

const VARS = [
  ['PLANE LATITUDE', 'degrees'],
  ['PLANE LONGITUDE', 'degrees'],
  ['PLANE ALTITUDE', 'feet'],
  ['PLANE ALT ABOVE GROUND', 'feet'],
  ['AIRSPEED INDICATED', 'knots'],
  ['GROUND VELOCITY', 'knots'],
  ['VERTICAL SPEED', 'feet per minute'],
  ['PLANE HEADING DEGREES MAGNETIC', 'degrees'],
  ['SIM ON GROUND', 'bool'],
  ['FUEL TOTAL QUANTITY WEIGHT', 'pounds'],
  ['GENERAL ENG COMBUSTION:1', 'bool'],
  ['GENERAL ENG COMBUSTION:2', 'bool'],
  ['BRAKE PARKING POSITION', 'bool'],
  ['GEAR HANDLE POSITION', 'bool'],
  ['PLANE TOUCHDOWN NORMAL VELOCITY', 'feet per second'],
  ['SIM RATE', 'number'],
  ['AMBIENT WIND DIRECTION', 'degrees'],
  ['AMBIENT WIND VELOCITY', 'knots']
];

class SimLink extends EventEmitter {
  constructor() {
    super();
    this.handle = null;
    this.connected = false;
    this.stopped = false;
    this.title = '';
    this.timer = null;
  }

  start() {
    this.stopped = false;
    this.tryConnect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.handle) { try { this.handle.close(); } catch (e) { /* déjà fermé */ } }
    this.handle = null;
    this.setConnected(false);
  }

  setConnected(v, name) {
    if (this.connected === v) return;
    this.connected = v;
    this.emit('status', { connected: v, simulator: name || '' });
  }

  retryLater() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tryConnect(), 5000);
  }

  async tryConnect() {
    if (this.stopped || this.handle) return;
    try {
      const { recvOpen, handle } = await open('Les Ailes Tricolores Tracker', Protocol.KittyHawk);
      this.handle = handle;
      this.setConnected(true, recvOpen.applicationName);
      VARS.forEach(([name, unit]) => handle.addToDataDefinition(DEF, name, unit, SimConnectDataType.FLOAT64));
      handle.addToDataDefinition(DEF, 'TITLE', null, SimConnectDataType.STRING256);
      // Toutes les 6 images du simulateur : assez fin pour mesurer le taux d'atterrissage.
      handle.requestDataOnSimObject(REQ, DEF, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SIM_FRAME, 0, 0, 5, 0);
      try {
        XVARS.forEach(([name, unit]) => handle.addToDataDefinition(DEF2, name, unit, SimConnectDataType.FLOAT64));
        handle.requestDataOnSimObject(REQ2, DEF2, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);
      } catch (e) { /* les check-lists resteront à cocher à la main */ }
      // vol quitté (menu de MSFS) : plus de données transmises, Max ne touche plus à rien (sinon il réglerait l'avion du menu)
      this.inSim = true;
      try {
        handle.subscribeToSystemEvent(EV_SIM, 'Sim');
        handle.on('event', (e) => { if (e && e.clientEventId === EV_SIM) { this.inSim = e.data === 1; this.emit('insim', this.inSim); this.emit('log', 'MSFS : ' + (this.inSim ? 'vol chargé' : 'vol quitté (menu)')); if (!this.inSim) { this.lastData = null; this.fx = null; } } });
      } catch (e) { /* ancienne version de SimConnect : on se fie aux données */ }
      handle.on('simObjectData', (r) => {
        if (r.requestID === REQ2) {
          try {
            const d = r.data; const v = XVARS.map(() => d.readFloat64());
            if (v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
              this.extra = { flapsIdx: Math.round(v[0]), landLt: v[1] > 0.5, beacon: v[2] > 0.5, strobe: v[3] > 0.5, baroMb: v[4], spoilers: v[5], ap: v[6] > 0.5, pushback: v[10] < 2.5, magVar: ((v[11] - v[12] + 540) % 360) - 180, zuluSec: v[13], weightKg: v[14] * 0.45359237 };
              // Écart entre l'altitude affichée par l'avion et l'altitude géométrique : au-dessus de 18 000 ft on montre
              // le niveau de vol (altitude pression, 1013), en dessous l'altitude indiquée (calage du pilote).
              const shown = v[9] >= 18000 ? v[9] : v[8];
              this.altCorr = Math.abs(shown - v[7]) < 5000 ? shown - v[7] : 0;
            }
          } catch (e) { /* paquet incomplet : on garde les valeurs précédentes */ }
          return;
        }
        if (r.requestID === REQ3) {
          try { const d = r.data; const v = FENIX.map(() => d.readFloat64()); if (v.every(Number.isFinite)) this.fx = { v, at: Date.now() }; } catch (e) { /* paquet incomplet */ }
          return;
        }
        if (r.requestID !== REQ) return;
        // Un paquet incomplet du simulateur (fréquent pendant le chargement d'un vol avec MSFS 2024)
        // ne doit jamais faire planter le tracker : on l'ignore et on attend le suivant.
        let v, title;
        try {
          const d = r.data;
          v = VARS.map(() => d.readFloat64());
          try { title = d.readString256(); this.title = title; } catch (e) { title = this.title; } // nom de l'avion tronqué : on garde le précédent
        } catch (e) { return; }
        if (v.some((x) => typeof x !== 'number' || Number.isNaN(x))) return;
        if (this.inSim === false) return; // au menu de MSFS
        // avion « téléporté » (vol quitté, nouveau vol chargé, retour au menu) : plus de 10 NM en moins de 5 s → 30 s sans données
        const now = Date.now(), prev = this.lastData;
        if (prev && now - prev.at < 5000 && Math.abs(v[0]) <= 90 && Math.abs(prev.lat) <= 90 && Math.abs(v[0] - prev.lat) + Math.abs(v[1] - prev.lon) * Math.cos(v[0] * Math.PI / 180) > 10 / 60) { this.jumpUntil = now + 30000; this.lastData = null; this.fx = null; this.emit('log', 'Avion déplacé d’un coup (nouveau vol ou menu) : données ignorées 30 s'); }
        if (this.jumpUntil && now < this.jumpUntil) return;
        this.lastData = { hdg: v[7], fuelKg: v[9] * 0.4536, alt: v[2] + (this.altCorr || 0), vs: v[6], ias: v[4], agl: v[3], gs: v[5], lat: v[0], lon: v[1], onGround: v[8] > 0.5, engOn: v[10] > 0.5 || v[11] > 0.5, engBoth: v[10] > 0.5 && v[11] > 0.5, at: Date.now() };
        if (!this.fenixOn) this.watchFenix(); // le nom de l'avion n'est pas toujours donné par MSFS 2024 : on lit le FCU dans tous les cas
        this.emit('data', {
          lat: v[0], lon: v[1], alt: v[2] + (this.altCorr || 0), altTrue: v[2], agl: v[3], ias: v[4], gs: v[5], vs: v[6], hdg: v[7],
          onGround: v[8] > 0.5, fuelKg: v[9] * 0.4536, engOn: v[10] > 0.5 || v[11] > 0.5,
          parkBrake: v[12] > 0.5, gearDown: v[13] > 0.5, tdVel: v[14], simRate: v[15], windDir: v[16], windKt: v[17], title,
          time: Date.now() / 1000, ...(this.extra || {})
        });
      });
      handle.on('exception', (e) => this.emit('log', 'SimConnect : exception ' + JSON.stringify(e)));
      const lost = () => {
        this.handle = null; this.fenixOn = false; this.fx = null;
        this.setConnected(false);
        this.retryLater();
      };
      handle.on('quit', lost);
      handle.on('close', lost);
      handle.on('error', lost);
    } catch (err) {
      this.handle = null;
      this.setConnected(false);
      this.retryLater();
    }
  }
}

// FCU du Fenix : lecture une fois par seconde, et écritures des boutons (compteurs)
SimLink.prototype.watchFenix = function () {
  const h = this.handle; if (!h || this.fenixOn) return;
  this.fenixOn = true;
  try {
    FENIX.forEach((n) => h.addToDataDefinition(DEF3, n, 'number', SimConnectDataType.FLOAT64));
    h.requestDataOnSimObject(REQ3, DEF3, SimConnectConstants.OBJECT_ID_USER, SimConnectPeriod.SECOND, 0, 0, 0, 0);
    for (const [name, def] of Object.entries(FENIX_WRITE)) h.addToDataDefinition(def, 'L:' + name, 'number', SimConnectDataType.FLOAT64);
  } catch (e) { this.emit('log', 'Fenix : lecture du FCU impossible (' + ((e && e.message) || e) + ')'); }
};
// État du FCU (null si pas de Fenix ou données trop vieilles)
SimLink.prototype.dataAge = function () { return this.lastData ? Date.now() - this.lastData.at : null; };
SimLink.prototype.fenix = function () {
  const x = this.fx, d = this.lastData;
  if (!x || !d || Date.now() - x.at > 4000 || Date.now() - d.at > 4000) return null;
  if (!(x.v[0] >= 100)) return null; // pas d'altitude au FCU : ce n'est pas le Fenix (ou il n'est pas chargé)
  const g = (n) => x.v[FENIX.indexOf('L:' + n)];
  const on = (n) => g(n) > 0.5;
  return { at: x.at, fcuAlt: g('N_FCU_ALTITUDE'), managed: on('I_FCU_ALTITUDE_MANAGED'), eAlt: g('E_FCU_ALTITUDE'), sAlt: g('S_FCU_ALTITUDE'), ap: on('I_FCU_AP1') || on('I_FCU_AP2'),
    alt: d.alt, vs: d.vs, ias: d.ias, agl: d.agl, gs: d.gs, pushback: !!d.pushback, lat: d.lat, lon: d.lon, onGround: d.onGround, engOn: d.engOn, engBoth: d.engBoth,
    flaps: Math.round(g('S_FC_FLAPS')), gearDown: on('S_MIP_GEAR'), spoilersArmed: Math.round(g('A_FC_SPEEDBRAKE')) === 0,
    landingLights: g('S_OH_EXT_LT_LANDING_L') > 1.5 && g('S_OH_EXT_LT_LANDING_R') > 1.5, landingOff: g('S_OH_EXT_LT_LANDING_L') < 1.5 && g('S_OH_EXT_LT_LANDING_R') < 1.5,
    autobrake: on('I_MIP_AUTOBRAKE_MAX_L') ? 'MAX' : on('I_MIP_AUTOBRAKE_MED_L') ? 'MED' : on('I_MIP_AUTOBRAKE_LO_L') ? 'LO' : '', parkBrake: on('S_MIP_PARKING_BRAKE'),
    seatbelts: on('S_OH_SIGNS'), beacon: on('S_OH_EXT_LT_BEACON'), strobe: Math.round(g('S_OH_EXT_LT_STROBE')), nose: Math.round(g('S_OH_EXT_LT_NOSE')), turnoff: on('S_OH_EXT_LT_RWY_TURNOFF'),
    tcas: Math.round(g('S_XPDR_MODE')), xpdr: Math.round(g('S_XPDR_OPERATION')), apuMaster: on('S_OH_ELEC_APU_MASTER'), apuAvail: on('I_OH_ELEC_APU_START_U'), apuBleed: on('S_OH_PNEUMATIC_APU_BLEED'),
    baroStd: !on('I_FCU_EFIS1_QNH') && !on('I_FCU_EFIS2_QNH'), baroQnh: on('I_FCU_EFIS1_QNH') && on('I_FCU_EFIS2_QNH'), baroHpa: on('S_FCU_EFIS1_BARO_MODE'),
    qnh1: Math.round(g('N_FCU_EFIS1_BARO_HPA')), qnh2: Math.round(g('N_FCU_EFIS2_BARO_HPA')), fuelKg: d.fuelKg, appr: on('I_FCU_APPR'), spd: g('N_FCU_SPEED'), spdManaged: on('I_FCU_SPEED_MANAGED'), mach: on('I_FCU_MACH_MODE'), gsxRefuel: Math.round(g('FSDT_GSX_REFUELING_STATE') || 0), gsxBoarding: Math.round(g('FSDT_GSX_BOARDING_STATE') || 0), gsxCargo: Math.round(g('FSDT_GSX_BOARDING_CARGO_PERCENT') || 0) };
};
// État de GSX (n'importe quel avion), null si GSX ne tourne pas ou données trop vieilles
SimLink.prototype.gsx = function () {
  const x = this.fx; if (!x || Date.now() - x.at > 4000) return null;
  const g = (n) => Math.round(x.v[FENIX.indexOf('L:FSDT_GSX_' + n)] || 0);
  const o = { boarding: g('BOARDING_STATE'), deboarding: g('DEBOARDING_STATE'), refuel: g('REFUELING_STATE'), catering: g('CATERING_STATE'), departure: g('DEPARTURE_STATE'),
    pushStatus: g('PUSHBACK_STATUS'), paxTarget: g('NUMPASSENGERS'), paxBoarded: g('NUMPASSENGERS_BOARDING_TOTAL'), paxDeboarded: g('NUMPASSENGERS_DEBOARDING_TOTAL'), jetway: g('JETWAY'), stairs: g('STAIRS'),
    cargoPct: g('BOARDING_CARGO_PERCENT'), fuelKg: this.lastData && this.lastData.fuelKg != null ? this.lastData.fuelKg : null };
  const on = g('COUATL_STARTED') > 0 || [o.boarding, o.deboarding, o.refuel, o.catering, o.departure].some((v) => v > 0);
  return on ? o : null;
};
// Un cran (ou plusieurs) sur un bouton du FCU : nouvelle valeur = dernière valeur lue + delta
SimLink.prototype.step = function (name, delta) {
  const h = this.handle, def = FENIX_WRITE[name]; if (!h || !def || !this.fx) return false;
  const i = FENIX.indexOf('L:' + name);
  const cur = this.fx.v[i];
  const next = cur + delta;
  const b = new RawBuffer(8); b.writeFloat64(next);
  h.setDataOnSimObject(def, SimConnectConstants.OBJECT_ID_USER, { buffer: b, arrayCount: 1, tagged: false });
  this.fx.v[i] = next; // la prochaine écriture part de là, même avant la relecture
  return true;
};

// Position d'une commande (volets, train, spoilers, phares) : valeur écrite telle quelle
SimLink.prototype.set = function (name, value) {
  const h = this.handle, def = FENIX_WRITE[name]; if (!h || !def) return false;
  const b = new RawBuffer(8); b.writeFloat64(value);
  h.setDataOnSimObject(def, SimConnectConstants.OBJECT_ID_USER, { buffer: b, arrayCount: 1, tagged: false });
  const i = FENIX.indexOf('L:' + name); if (i >= 0 && this.fx) this.fx.v[i] = value;
  return true;
};
// Bouton-poussoir (autobrake) : relâché, appuyé, relâché
SimLink.prototype.press = function (name) {
  if (!this.set(name, 0)) return false;
  setTimeout(() => { this.set(name, 1); setTimeout(() => this.set(name, 0), 250); }, 150);
  return true;
};

// Procédures d'un aéroport dans les données de navigation du simulateur (approches, STAR, ILS) : pour le conseil d'approche de Max.
// Renvoie null si le simulateur ne répond pas. Résultat gardé en mémoire par aéroport.
const DEF_APT = 900, DEF_ILS = 901;
SimLink.prototype.procedures = function (icao) {
  icao = String(icao || '').toUpperCase();
  const h = this.handle; if (!h || !/^[A-Z0-9]{3,4}$/.test(icao)) return Promise.resolve(null);
  this.procCache = this.procCache || {};
  const c = this.procCache[icao]; if (c && Date.now() - c.at < 6 * 3600000) return Promise.resolve(c.v);
  if (this.procBusy && this.procBusy[icao]) return this.procBusy[icao];
  const FacilityDataType = { RUNWAY: 1, APPROACH: 5, DEPARTURE: 10, ARRIVAL: 11, RUNWAY_TRANSITION: 12, ENROUTE_TRANSITION: 13, VOR: 19 }; // types du SDK
  const { rwyId } = require('./approches');
  try {
    if (this.facH !== h) {
      this.facH = h; this.facJobs = new Map();
      const A = (n) => h.addToFacilityDefinition(DEF_APT, n);
      ['OPEN AIRPORT', 'LATITUDE',
        'OPEN RUNWAY', 'ALTITUDE', 'PRIMARY_NUMBER', 'PRIMARY_DESIGNATOR', 'PRIMARY_ILS_ICAO', 'PRIMARY_ILS_REGION', 'SECONDARY_NUMBER', 'SECONDARY_DESIGNATOR', 'SECONDARY_ILS_ICAO', 'SECONDARY_ILS_REGION', 'CLOSE RUNWAY',
        'OPEN APPROACH', 'TYPE', 'SUFFIX', 'RUNWAY_NUMBER', 'RUNWAY_DESIGNATOR', 'FAF_ICAO', 'FAF_ALTITUDE', 'CLOSE APPROACH',
        'OPEN DEPARTURE', 'NAME', 'OPEN RUNWAY_TRANSITION', 'RUNWAY_NUMBER', 'RUNWAY_DESIGNATOR', 'CLOSE RUNWAY_TRANSITION', 'OPEN ENROUTE_TRANSITION', 'NAME', 'CLOSE ENROUTE_TRANSITION', 'CLOSE DEPARTURE',
        'OPEN ARRIVAL', 'NAME', 'OPEN RUNWAY_TRANSITION', 'RUNWAY_NUMBER', 'RUNWAY_DESIGNATOR', 'CLOSE RUNWAY_TRANSITION', 'OPEN ENROUTE_TRANSITION', 'NAME', 'CLOSE ENROUTE_TRANSITION', 'CLOSE ARRIVAL',
        'CLOSE AIRPORT'].forEach(A);
      ['OPEN VOR', 'FREQUENCY', 'LOCALIZER', 'CLOSE VOR'].forEach((n) => h.addToFacilityDefinition(DEF_ILS, n));
      h.on('facilityData', (r) => { const j = this.facJobs.get(r.userRequestId); if (j) { try { j.rec(r); } catch (e) { j.bad = true; } } });
      h.on('facilityDataEnd', (r) => { const j = this.facJobs.get(r.userRequestId); if (j) { this.facJobs.delete(r.userRequestId); j.end(); } });
    }
  } catch (e) { this.emit('log', 'Procédures : définition impossible (' + ((e && e.message) || e) + ')'); return Promise.resolve(null); }
  this.reqId = (this.reqId || 1000) + 1;
  const ask = (def, id, ident, region, type, rec) => new Promise((resolve) => {
    const job = { rec, end: () => { clearTimeout(t); resolve(!job.bad); } };
    const t = setTimeout(() => { this.facJobs.delete(id); resolve(false); }, 8000);
    this.facJobs.set(id, job);
    try { if (type) h.requestFacilityData(def, id, ident, region, type); else h.requestFacilityData(def, id, ident); } catch (e) { clearTimeout(t); this.facJobs.delete(id); resolve(false); }
  });
  const res = { approaches: [], arrivals: [], departures: [], ils: {}, rwyFt: {} }, ilsReq = [], arrById = {}; let lastProc = null;
  const p = ask(DEF_APT, this.reqId, icao, '', null, (r) => {
    const b = r.data;
    if (r.type === FacilityDataType.RUNWAY) {
      const altM = b.readFloat64(); // altitude de la piste (mètres) : BARO d'approche calculé par Max
      for (let k = 0; k < 2; k++) {
        const n = b.readInt32(), d = b.readInt32(), ic = b.readString8().trim(), rg = b.readString8().trim(), id = rwyId(n, d);
        if (id && ic) ilsReq.push({ id, ic, rg });
        if (id && Number.isFinite(altM) && altM > -500 && altM < 5000) res.rwyFt[id] = Math.round(altM * 3.28084);
      }
    } else if (r.type === FacilityDataType.APPROACH) {
      const type = b.readInt32(), suf = b.readInt32(), n = b.readInt32(), d = b.readInt32(), id = rwyId(n, d);
      const faf = b.readString8().trim(), fafM = b.readFloat32(); // point d'approche finale (FAF) et son altitude, en mètres
      res.approaches.push({ type, suffix: suf > 32 && suf < 127 ? String.fromCharCode(suf).trim() : '', rwy: id ? { r: id.slice(0, 2), d: id.slice(2) } : null,
        faf, fafFt: fafM > 100 && fafM < 6000 ? Math.round(fafM * 3.28084) : null });
    } else if (r.type === FacilityDataType.ARRIVAL || r.type === FacilityDataType.DEPARTURE) {
      const a = { name: b.readString8().trim(), rwys: [], trans: [] }; (r.type === FacilityDataType.ARRIVAL ? res.arrivals : res.departures).push(a); arrById[r.uniqueRequestId] = a; lastProc = a;
    } else if (r.type === FacilityDataType.RUNWAY_TRANSITION || r.type === FacilityDataType.ENROUTE_TRANSITION) {
      const a = arrById[r.parentUniqueRequestId] || lastProc; if (!a) return;
      if (r.type === FacilityDataType.ENROUTE_TRANSITION) { const n = b.readString8().trim(); if (n) a.trans.push(n); return; }
      const n = b.readInt32(), d = b.readInt32(), id = rwyId(n, d);
      if (id) a.rwys.push({ r: id.slice(0, 2), d: id.slice(2) }); else if (n >= 1 && n <= 36) a.rwys.push({ r: String(n).padStart(2, '0'), d: '' }); // « 05B » : toutes les 05
    }
  }).then(async (ok) => {
    if (!ok) return null;
    for (const x of ilsReq) {
      this.reqId++;
      await ask(DEF_ILS, this.reqId, x.ic, x.rg, 'V', (r) => { if (r.type === FacilityDataType.VOR) { const f = r.data.readUint32(), loc = r.data.readFloat32(); if (f > 1e8) res.ils[x.id] = { freq: f / 1e6, course: loc }; } });
    }
    this.procCache[icao] = { at: Date.now(), v: res };
    return res;
  }).catch(() => null).finally(() => { delete this.procBusy[icao]; });
  this.procBusy = this.procBusy || {}; this.procBusy[icao] = p;
  return p;
};

// Code transpondeur (« 4521 ») : événement standard XPNDR_SET, en BCD (0x4521). Le Fenix le suit aussi.
SimLink.prototype.setSquawk = function (code) {
  const h = this.handle; code = String(code || '');
  if (!h || !/^[0-7]{4}$/.test(code)) return false;
  try {
    if (this.xpH !== h) { h.mapClientEventToSimEvent(EV_XPNDR, 'XPNDR_SET'); this.xpH = h; }
    h.transmitClientEvent(SimConnectConstants.OBJECT_ID_USER, EV_XPNDR, parseInt(code, 16), 1, 16); // priorité la plus haute
    return true;
  } catch (e) { this.emit('log', 'Transpondeur : ' + ((e && e.message) || e)); return false; }
};
// Code affiché par le Fenix (null si autre avion ou pas lu)
SimLink.prototype.fenixSquawk = function () {
  const x = this.fx; if (!x || Date.now() - x.at > 4000 || !(x.v[0] >= 100)) return null;
  const v = x.v[FENIX.indexOf('L:N_FREQ_XPDR_SELECTED')];
  const c = Number.isFinite(v) && v > 0 ? String(Math.round(v)).padStart(4, '0') : '';
  return /^[0-7]{4}$/.test(c) ? c : null; // valeur qui ne ressemble pas à un code : on ne sait pas lire, pas d'alerte
};

module.exports = { SimLink, FENIX };
