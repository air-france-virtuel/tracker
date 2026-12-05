'use strict';
// Copilote de Max sur le Fenix A320 : les gestes du pilote qui ne vole pas, phase par phase.
// Chaque geste n'est fait qu'une fois par vol (si le pilote le défait, Max ne revient pas dessus),
// il est vérifié dans le cockpit, et Max prévient si une commande ne répond pas.
// Les volets et le train à l'approche, les phares et l'autobrake d'arrivée sont dans approche.js.
//
// Fenix : signes ceinture S_OH_SIGNS (0/1), beacon S_OH_EXT_LT_BEACON (0/1), strobes S_OH_EXT_LT_STROBE (0 off, 1 auto, 2 on),
// feu de nez S_OH_EXT_LT_NOSE (0 off, 1 taxi, 2 TO), turnoff S_OH_EXT_LT_RWY_TURNOFF (0/1), phares S_OH_EXT_LT_LANDING_L/R (0 rentrés, 2 allumés),
// TCAS S_XPDR_MODE (0 STBY, 1 TA, 2 TA/RA), transpondeur S_XPDR_OPERATION (0 STBY, 1 AUTO), APU S_OH_ELEC_APU_MASTER / S_OH_ELEC_APU_START (bouton),
// APU bleed S_OH_PNEUMATIC_APU_BLEED, spoilers A_FC_SPEEDBRAKE (0 armés, 1 rentrés), autobrake MAX (bouton),
// altimètres : boutons STD S_FCU_EFISn_BARO_STD (compteurs : +1 STD, −1 QNH), bouton de calage E_FCU_EFISn_BARO (compteur, 1 hPa par cran en hPa).

const { EventEmitter } = require('events');

const P = { BOARDING: 0, TAXI: 1, TAKEOFF: 2, CLIMB: 3, CRUISE: 4, DESCENT: 5, APPROACH: 6, LANDING: 7, PARKING: 8 };
const GAP_MS = 3000; // entre deux gestes
const CHECK_MS = 3500; // un geste doit se voir dans le cockpit dans ce délai

class Copilote extends EventEmitter {
  // sim : { fenix(), set(name, v), press(name), step(name, delta) }
  constructor(sim, opts) {
    super();
    this.sim = sim;
    this.opts = Object.assign({ gap: GAP_MS, check: CHECK_MS }, opts || {});
    this.on_ = false;
    this.reset();
  }
  setEnabled(on) { this.on_ = !!on; }
  reset() { this.did = new Set(); this.failed = new Set(); this.pending = null; this.last = 0; this.since = {}; this.phase = null; this.retries = {}; }
  say(text, level) { this.emit('say', { text, level: level || '' }); }

  // depuis combien de temps (ms) une condition est vraie
  held(key, cond, now) { if (!cond) { delete this.since[key]; return 0; } if (this.since[key] == null) this.since[key] = now; return now - this.since[key]; }

  // Pourquoi Max n'a pas (encore) démarré l'APU au départ : liste de ce qu'il attend (vide = il va le faire), pour le test du Fenix
  apuWait(f, ctx, enabled) {
    const w = [], ph = ctx.phase;
    if (!enabled) w.push('l’aide au pilotage de Max est coupée dans les réglages');
    if (ph == null) w.push('le suivi du vol n’est pas démarré');
    else if (ph > P.TAXI) w.push('le vol a déjà décollé');
    if (f.apuMaster || f.apuAvail) return ['rien : l’APU est déjà en route'];
    if (f.engOn) w.push('les moteurs tournent déjà');
    if (!f.onGround) w.push('l’avion n’est pas au sol');
    if (!ctx.gsxReady) {
      if (!(ctx.gsxBoarded || f.gsxBoarding === 6 || f.gsxBoarding === 7)) w.push('la fin de l’embarquement GSX (état lu : ' + f.gsxBoarding + ')');
      if (!ctx.gsxBagsDone && f.gsxCargo > 0 && f.gsxCargo < 100) w.push('la fin des bagages GSX (' + f.gsxCargo + ' %)');
      const fuelReady = ctx.gsxFuelDone || f.gsxRefuel === 6 || f.gsxRefuel === 7 || (f.gsxRefuel !== 5 && ctx.planFuel && f.fuelKg >= ctx.planFuel * 0.97);
      if (!fuelReady) w.push('la fin du plein (état GSX : ' + f.gsxRefuel + ', ' + Math.round(f.fuelKg) + ' kg à bord' + (ctx.planFuel ? ' sur ' + Math.round(ctx.planFuel) + ' kg prévus' : '') + ')');
    }
    if (ph === P.TAXI && (f.gs >= 1 || f.pushback || ctx.gsxPush)) w.push('l’avion n’est plus à la porte');
    if (this.did.has('apu-master-dep')) return ['rien : il l’a déjà demandé une fois'];
    return w;
  }
  // Gestes possibles maintenant. ctx : { phase, transAlt, transLevel, qnh (QNH réel à l'arrivée), lineup }
  actions(f, ctx, now) {
    const ph = ctx.phase, A = [];
    const add = (key, when, done, act, text, fail) => { if (when && !this.did.has(key) && !this.failed.has(key)) A.push({ key, done, act, text, fail }); };
    const set = (n, v) => () => this.sim.set(n, v);
    const ground = f.onGround;
    // --- avant le départ et roulage
    if (ph != null && ph <= P.TAXI && ground) {
      // ceintures : seulement une fois le plein fait (GSX terminé, ou carburant prévu à bord), sinon au démarrage des moteurs
      const fuelDone = f.gsxRefuel === 6 || (f.gsxRefuel !== 5 && ctx.planFuel && f.fuelKg >= ctx.planFuel * 0.97);
      const fuelOk = fuelDone || f.engOn;
      // plein fait, passagers à bord et bagages chargés (GSX), moteurs coupés : APU master puis APU start (si l'APU n'est pas déjà en route)
      // bagages : pourcentage de GSX à 100 % (0 = pas d'information de GSX : on se fie à la fin de l'embarquement)
      // GSX : 6 = terminé, 7 = en train de finir ; ou le « point avant le départ » de GSX déjà fait (ctx.gsxReady)
      // ctx.gsxBoarded / gsxFuelDone / gsxBagsDone : fins déjà annoncées par Max (GSX repasse parfois à un autre état juste après)
      const fuelReady = ctx.gsxFuelDone || f.gsxRefuel === 6 || f.gsxRefuel === 7 || (f.gsxRefuel !== 5 && ctx.planFuel && f.fuelKg >= ctx.planFuel * 0.97);
      const bagsReady = ctx.gsxBagsDone || !(f.gsxCargo > 0 && f.gsxCargo < 100);
      const boarded = ctx.gsxBoarded || f.gsxBoarding === 6 || f.gsxBoarding === 7;
      const atGate = ph === P.BOARDING || (ph === P.TAXI && f.gs < 1 && !f.pushback && !ctx.gsxPush); // à la porte, pas encore repoussé
      if ((ctx.gsxReady || (boarded && bagsReady && fuelReady)) && !f.engOn && atGate) {
        add('apu-master-dep', !f.apuMaster && !f.apuAvail, (g) => g.apuMaster, set('S_OH_ELEC_APU_MASTER', 1), 'Refueling, boarding and baggage complete, APU master on.');
        add('apu-start-dep', this.did.has('apu-master-dep') && f.apuMaster && !f.apuAvail, () => true, () => this.sim.press('S_OH_ELEC_APU_START'), 'APU start.');
      }
      add('belts-on', fuelOk, (g) => g.seatbelts, set('S_OH_SIGNS', 1), fuelDone ? 'Refueling complete, seat belts on.' : 'Seat belts on.', 'allumer les ceintures pour les passagers');
      add('beacon-on', !f.parkBrake || f.engOn || ctx.gsxPush, (g) => g.beacon, set('S_OH_EXT_LT_BEACON', 1), 'Beacon on.'); // aussi dès le repoussage GSX
      const both = this.held('engBoth', f.engBoth, now);
      add('apu-bleed-off', both > 30000 && f.apuBleed, (g) => !g.apuBleed, set('S_OH_PNEUMATIC_APU_BLEED', 0), 'APU bleed off.');
      add('apu-off', both > 60000 && !f.apuBleed && f.apuMaster, (g) => !g.apuMaster, set('S_OH_ELEC_APU_MASTER', 0), 'APU off.');
      // roulage : l'avion avance par ses moteurs ; pas pendant le repoussage (tracteur du simulateur ou de GSX)
      const pushing = f.pushback || ctx.gsxPush;
      const taxiing = !pushing && f.engOn && (ph === P.TAXI || f.gs > 3);
      add('xpdr-auto', taxiing && f.xpdr === 0, (g) => g.xpdr >= 1, set('S_XPDR_OPERATION', 1), 'Transponder auto.');
      // feux de roulage : dès que GSX est parti (repoussage terminé, tracteur parti), sinon au début du roulage
      const taxiLights = taxiing || (ctx.gsxPushDone && !pushing); // GSX parti : tout de suite, même avant le démarrage des moteurs
      add('nose-taxi', taxiLights && f.nose < 1, (g) => g.nose >= 1, set('S_OH_EXT_LT_NOSE', 1), ctx.gsxPushDone && !taxiing ? 'Pushback complete, nose light taxi.' : 'Nose light taxi.');
      add('turnoff-on', taxiLights && !f.turnoff, (g) => g.turnoff, set('S_OH_EXT_LT_RWY_TURNOFF', 1), 'Runway turn off lights on.');
      add('spoilers-arm', taxiing && f.engOn && !f.spoilersArmed, (g) => g.spoilersArmed, set('A_FC_SPEEDBRAKE', 0), 'Ground spoilers armed.');
      // autobrake MAX : une fois les deux moteurs démarrés (et stables 5 s), jamais avant, ni pendant le repoussage
      add('ab-max', both > 5000 && f.engBoth && !pushing && f.autobrake !== 'MAX', (g) => g.autobrake === 'MAX', () => this.sim.press('S_MIP_AUTOBRAKE_MAX'), 'Autobrake max.');
    }
    // --- alignement / décollage. Jamais pendant le roulage, même rapide :
    //  • alignement (« line up » ou « cleared for takeoff » de BeyondATC) : strobes, feu de nez TO, TCAS TA/RA
    //  • décollage (« cleared for takeoff », course au décollage au-dessus de 40 kt, ou phase décollage) : phares
    const takeoff = ph === P.TAKEOFF || (ph === P.TAXI && (ctx.takeoffClr || f.gs > 40));
    const lineup = takeoff || (ph === P.TAXI && ctx.lineup);
    if (lineup) {
      add('strobe-on', f.strobe < 2, (g) => g.strobe === 2, set('S_OH_EXT_LT_STROBE', 2), 'Strobes on.');
      add('tcas-tara', f.tcas < 2, (g) => g.tcas === 2, set('S_XPDR_MODE', 2), 'TCAS TA/RA.');
    }
    // feu de nez T.O. en même temps que les phares (procédure Airbus : à l'autorisation de décollage)
    if (takeoff) add('nose-to', f.nose < 2, (g) => g.nose === 2, set('S_OH_EXT_LT_NOSE', 2), 'Nose light T.O.');
    if (takeoff) add('landing-on-to', !f.landingLights, (g) => g.landingLights, () => { this.sim.set('S_OH_EXT_LT_LANDING_L', 2); this.sim.set('S_OH_EXT_LT_LANDING_R', 2); }, 'Landing lights on.');
    // --- après le décollage et en montée
    if (!ground && ph >= P.CLIMB && ph <= P.CRUISE) {
      add('nose-off', f.agl > 1500 && f.nose > 0, (g) => g.nose === 0, set('S_OH_EXT_LT_NOSE', 0), 'Nose light off.');
      add('turnoff-off', f.agl > 1500 && f.turnoff, (g) => !g.turnoff, set('S_OH_EXT_LT_RWY_TURNOFF', 0), 'Runway turn off lights off.');
      if (ctx.transAlt) add('baro-std', f.vs > 0 && f.alt >= ctx.transAlt - 100 && !f.baroStd, (g) => g.baroStd, () => { this.sim.step('S_FCU_EFIS1_BARO_STD', 1); this.sim.step('S_FCU_EFIS2_BARO_STD', 1); }, 'Standard set.');
      // après le décollage : ground spoilers désarmés (comme dans la check-list après décollage)
      add('spoilers-disarm-to', f.agl > 1500 && f.spoilersArmed, (g) => !g.spoilersArmed, set('A_FC_SPEEDBRAKE', 1), 'Ground spoilers disarmed.');
      // ceintures éteintes une fois le FL100 passé en montée (au bout d'une minute), sinon en croisière
      add('belts-off', ph === P.CLIMB && f.vs > 0 && this.held('climb100', f.alt > 10300, now) > 60000 && f.seatbelts, (g) => !g.seatbelts, set('S_OH_SIGNS', 0), 'Seat belts off.', 'éteindre les ceintures pour les passagers');
      add('landing-off', ph === P.CLIMB && f.vs > 0 && f.alt > 10300 && !f.landingOff, (g) => g.landingOff, () => { this.sim.set('S_OH_EXT_LT_LANDING_L', 0); this.sim.set('S_OH_EXT_LT_LANDING_R', 0); }, 'Landing lights off.');
    }
    if (ph === P.CRUISE) add('belts-off', this.held('cruise', true, now) > 5 * 60000 && f.seatbelts, (g) => !g.seatbelts, set('S_OH_SIGNS', 0), 'Seat belts off.', 'éteindre les ceintures pour les passagers');
    // --- descente : ceintures, niveau de transition (QNH réel de l'arrivée)
    if (!ground && ph >= P.DESCENT && ph <= P.APPROACH) {
      // ceintures en descente : en passant le FL100 (comme la plupart des compagnies), pas au début de la descente
      add('belts-on-desc', !f.seatbelts && (f.alt < 10300 || ph === P.APPROACH), (g) => g.seatbelts, set('S_OH_SIGNS', 1), 'Seat belts on.', 'rallumer les ceintures pour les passagers');
      const tl = ctx.transLevel || 0;
      if (tl && f.vs < 0 && f.alt <= tl + 100) {
        add('baro-qnh', !f.baroQnh, (g) => g.baroQnh, () => { this.sim.step('S_FCU_EFIS1_BARO_STD', -1); this.sim.step('S_FCU_EFIS2_BARO_STD', -1); }, 'QNH set.');
        const q = ctx.qnh;
        if (q && f.baroHpa && f.baroQnh && this.did.has('baro-qnh')) {
          // bouton de calage tourné de la différence (1 hPa par cran), vérifié ; un essai de plus tant qu'il avance
          const step = (n, cur) => () => { const d = Math.max(-30, Math.min(30, q - cur)); if (d) this.sim.step(n, d); };
          add('qnh1', f.qnh1 !== q, (g) => g.qnh1 === q, step('E_FCU_EFIS1_BARO', f.qnh1), 'QNH ' + q + ' set.');
          add('qnh2', f.qnh1 === q && f.qnh2 !== q, (g) => g.qnh2 === q, step('E_FCU_EFIS2_BARO', f.qnh2), 'QNH ' + q + ' set, both sides.');
        }
      }
    }
    // --- arrivée à la porte (alignement sur la place) : phares, feu de nez et turnoff éteints pour ne pas éblouir le personnel au sol
    if (ground && (ph === P.LANDING || ph === P.PARKING) && ctx.atGate) {
      add('landing-off-gate', !f.landingOff, (g) => g.landingOff, () => { this.sim.set('S_OH_EXT_LT_LANDING_L', 0); this.sim.set('S_OH_EXT_LT_LANDING_R', 0); }, 'Landing lights off.');
      add('nose-off-gate', f.nose > 0, (g) => g.nose === 0, set('S_OH_EXT_LT_NOSE', 0), 'Approaching the gate, nose light off.');
      add('turnoff-off-gate', f.turnoff, (g) => !g.turnoff, set('S_OH_EXT_LT_RWY_TURNOFF', 0), 'Runway turn off lights off.');
    }
    // --- après l'atterrissage (piste dégagée : moins de 30 kt depuis 5 s)
    if (ground && ph === P.LANDING && this.held('slow', f.gs < 30, now) > 5000) {
      add('flaps-up', f.flaps > 0, (g) => g.flaps === 0, set('S_FC_FLAPS', 0), 'Flaps zero.');
      add('spoilers-disarm', f.spoilersArmed, (g) => !g.spoilersArmed, set('A_FC_SPEEDBRAKE', 1), 'Ground spoilers disarmed.');
      add('strobe-auto', f.strobe === 2, (g) => g.strobe === 1, set('S_OH_EXT_LT_STROBE', 1), 'Strobes auto.');
      add('landing-off-ld', !f.landingOff && !ctx.atGate, (g) => g.landingOff, () => { this.sim.set('S_OH_EXT_LT_LANDING_L', 0); this.sim.set('S_OH_EXT_LT_LANDING_R', 0); }, 'Landing lights off.');
      add('nose-taxi-in', f.nose !== 1 && !ctx.atGate, (g) => g.nose === 1, set('S_OH_EXT_LT_NOSE', 1), 'Nose light taxi.');
      add('turnoff-on-in', !f.turnoff && !ctx.atGate, (g) => g.turnoff, set('S_OH_EXT_LT_RWY_TURNOFF', 1), 'Runway turn off lights on.');
      add('tcas-stby', f.tcas !== 0, (g) => g.tcas === 0, set('S_XPDR_MODE', 0), 'TCAS standby.');
      add('apu-master', !f.apuMaster && !f.apuAvail, (g) => g.apuMaster, set('S_OH_ELEC_APU_MASTER', 1), 'APU master on.');
      add('apu-start', this.did.has('apu-master') && f.apuMaster && !f.apuAvail, () => true, () => this.sim.press('S_OH_ELEC_APU_START'), 'APU start.');
    }
    // --- à la porte, moteurs coupés depuis 10 s
    if (ground && (ph === P.LANDING || ph === P.PARKING) && this.held('engOff', !f.engOn && f.gs < 1, now) > 10000) {
      add('beacon-off', f.beacon, (g) => !g.beacon, set('S_OH_EXT_LT_BEACON', 0), 'Beacon off.');
      add('belts-off-gate', f.seatbelts, (g) => !g.seatbelts, set('S_OH_SIGNS', 0), 'Seat belts off.', 'éteindre les ceintures pour les passagers');
      add('nose-off-gate', f.nose > 0, (g) => g.nose === 0, set('S_OH_EXT_LT_NOSE', 0), 'Nose light off.');
      add('turnoff-off-gate', f.turnoff, (g) => !g.turnoff, set('S_OH_EXT_LT_RWY_TURNOFF', 0), 'Runway turn off lights off.');
    }
    return A;
  }

  // À chaque paquet du simulateur. ctx : { phase, transAlt, transLevel, qnh, lineup }
  tick(ctx, now) {
    now = now || Date.now();
    if (!this.on_ || !ctx || ctx.phase == null) return;
    const f = this.sim.fenix();
    if (!f) return;
    if (ctx.phase !== this.phase) { this.phase = ctx.phase; delete this.since.cruise; }
    if (this.pending) {
      const p = this.pending;
      if (p.done(f)) { this.did.add(p.key); this.say(p.text); this.pending = null; this.last = now; return; }
      if (now - p.at > this.opts.check) {
        this.pending = null; this.last = now;
        this.retries[p.key] = (this.retries[p.key] || 0) + 1;
        if (this.retries[p.key] >= (/^qnh/.test(p.key) ? 4 : 1)) { this.failed.add(p.key); this.say(p.fail ? 'Je n’arrive pas à ' + p.fail + ' : fais-le toi-même.' : 'Je n’arrive pas à faire « ' + p.text.replace(/\.$/, '') + ' » : fais-le toi-même.', 'red'); }
      }
      return;
    }
    if (now - this.last < this.opts.gap) return;
    const list = this.actions(f, ctx, now);
    // déjà dans le bon état : rien à faire, le geste est considéré comme fait
    for (const a of list) if (a.done(f) && !a.key.startsWith('apu-start')) this.did.add(a.key);
    const a = list.find((x) => !this.did.has(x.key) && !this.failed.has(x.key));
    if (!a) return;
    a.act();
    this.pending = Object.assign(a, { at: now });
    if (a.key.startsWith('apu-start')) { this.did.add(a.key); this.say(a.text); this.pending = null; this.last = now; }
  }
}

module.exports = { Copilote, P };
