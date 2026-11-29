'use strict';
// Connexion à Microsoft Flight Simulator (2020 / 2024) par SimConnect.
// Se reconnecte tout seul si le simulateur est fermé ou pas encore lancé.

const { EventEmitter } = require('events');
const { open, Protocol, SimConnectDataType, SimConnectPeriod, SimConnectConstants, RawBuffer } = require('node-simconnect');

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
  ['PRESSURE ALTITUDE', 'feet']
];

// FCU du Fenix A320 (variables « L: » de l'avion, lues une fois par seconde ; sur un autre avion elles valent 0)
const DEF3 = 3;
const REQ3 = 3;
const FENIX = ['L:N_FCU_ALTITUDE', 'L:I_FCU_ALTITUDE_MANAGED', 'L:E_FCU_ALTITUDE', 'L:S_FCU_ALTITUDE', 'L:I_FCU_AP1', 'L:I_FCU_AP2',
  // copilote d'approche : volets (0 à 4 = FULL), train (0 rentré, 1 sorti), spoilers (0 armés, 1 rentrés), phares d'atterrissage (2 allumés), autobrake (voyants)
  'L:S_FC_FLAPS', 'L:S_MIP_GEAR', 'L:A_FC_SPEEDBRAKE', 'L:S_OH_EXT_LT_LANDING_L', 'L:S_OH_EXT_LT_LANDING_R', 'L:I_MIP_AUTOBRAKE_LO_L', 'L:I_MIP_AUTOBRAKE_MED_L',
  // frein de parking du Fenix (le frein « standard » de MSFS ne le voit pas toujours)
  'L:S_MIP_PARKING_BRAKE'];
// boutons du FCU que Max peut tourner, tirer ou pousser (un compteur par bouton, une définition chacun)
const FENIX_WRITE = { E_FCU_ALTITUDE: 10, S_FCU_ALTITUDE: 11, S_FC_FLAPS: 12, S_MIP_GEAR: 13, A_FC_SPEEDBRAKE: 14, S_OH_EXT_LT_LANDING_L: 15, S_OH_EXT_LT_LANDING_R: 16, S_MIP_AUTOBRAKE_LO: 17, S_MIP_AUTOBRAKE_MED: 18 };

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
      handle.on('simObjectData', (r) => {
        if (r.requestID === REQ2) {
          try {
            const d = r.data; const v = XVARS.map(() => d.readFloat64());
            if (v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
              this.extra = { flapsIdx: Math.round(v[0]), landLt: v[1] > 0.5, beacon: v[2] > 0.5, strobe: v[3] > 0.5, baroMb: v[4], spoilers: v[5], ap: v[6] > 0.5 };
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
        this.lastData = { alt: v[2] + (this.altCorr || 0), vs: v[6], ias: v[4], agl: v[3], lat: v[0], lon: v[1], onGround: v[8] > 0.5, at: Date.now() };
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
  const [fcuAlt, managed, eAlt, sAlt, ap1, ap2, flaps, gear, spoil, llL, llR, abLo, abMed, pkb] = x.v;
  return { at: x.at, fcuAlt, managed: managed > 0.5, eAlt, sAlt, ap: ap1 > 0.5 || ap2 > 0.5, alt: d.alt, vs: d.vs, ias: d.ias, agl: d.agl, lat: d.lat, lon: d.lon, onGround: d.onGround,
    flaps: Math.round(flaps), gearDown: gear > 0.5, spoilersArmed: Math.round(spoil) === 0, landingLights: llL > 1.5 && llR > 1.5, autobrake: abMed > 0.5 ? 'MED' : abLo > 0.5 ? 'LO' : '', parkBrake: pkb > 0.5 };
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

module.exports = { SimLink, FENIX };
