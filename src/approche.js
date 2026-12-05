'use strict';
// Autobrake conseillé pour l'atterrissage, comme un équipage : MEDIUM si la piste est courte (moins de 2 500 m),
// mouillée ou glissante (pluie, neige, orage…), avec du vent arrière, des rafales fortes ou peu de visibilité ; sinon LOW.
// lengthM : longueur de la piste choisie ; met : METAR décodé { raw, windDir, windKt, gust } ; rwyHdg : cap de la piste
function autobrakeAdvice(o) {
  const why = [];
  const raw = String((o && o.metar) || '');
  if (o && o.lengthM && o.lengthM < 2500) why.push('piste courte, ' + Math.round(o.lengthM) + ' m');
  if (/(^|\s)[-+]?(VC)?(TS|SH)?(RA|DZ|SN|SG|PL|GR|GS|UP)\b|(^|\s)[-+]?(TS|FZ)[A-Z]*/.test(raw)) why.push(/SN|SG|PL|FZ/.test(raw) ? 'piste glissante' : 'piste mouillée');
  const w = /\b(\d{3})(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(raw);
  if (w && o.rwyHdg != null) { const head = Math.round(+w[2] * Math.cos((+w[1] - o.rwyHdg) * Math.PI / 180)); if (head <= -5) why.push('vent arrière ' + (-head) + ' kt'); }
  if (w && w[3] && +w[3] >= 25) why.push('rafales ' + +w[3] + ' kt');
  const vis = /\s(\d{4})\s/.exec(' ' + raw + ' ');
  if (vis && +vis[1] < 1500) why.push('visibilité ' + +vis[1] + ' m');
  return why.length ? { level: 'MED', why: why.join(', ') } : { level: 'LO', why: 'piste longue et sèche' };
}

// Copilote de Max sur le Fenix A320 (réglage « Max copilote d'approche ») : au départ il rentre les volets en montée ;
// à l'arrivée, comme le pilote qui ne vole pas,
// il allume les phares d'atterrissage et arme l'autobrake sous le FL100, puis à l'approche sort les volets
// cran par cran aux bonnes vitesses, sort le train et arme les spoilers. Le pilote reste aux commandes :
// il arme l'approche (APPR), surveille et atterrit. Max ne rentre jamais rien et s'arrête à la remise des gaz.

const { EventEmitter } = require('events');

// vitesses maximales volets sortis de l'A320 (VFE) moins une marge, et vitesse maxi train sorti
// VFE de l'A320 : 1+F 215, CONF 2 200, CONF 3 185, FULL 177 kt ; Max sort chaque cran 3 kt sous la VFE
const FLAP_SPEED = { 1: 227, 2: 197, 3: 182, 4: 174 }; // en approche, volets 1 = CONF 1 (becs seuls, VFE 230 kt)
// Comme en vrai (procédure Airbus) : volets 1 quand la vitesse arrive à green dot, volets 2 à la vitesse S.
// green dot ≈ 2 × masse (t) + 85 kt sous le FL200 ; S ≈ green dot − 25 kt. Sans la masse : A320 moyen (62 t).
function approachSpeeds(weightKg) {
  const t = Number.isFinite(weightKg) && weightKg > 35000 && weightKg < 90000 ? weightKg / 1000 : 62;
  const gd = Math.round(Math.min(235, Math.max(185, 2 * t + 85)));
  return { gd, s: Math.min(195, Math.max(160, gd - 25)) };
}
const SLOW_HINT_MS = 15000; // volets attendus mais vitesse trop haute depuis 15 s : Max dit au pilote de réduire
const GEAR_SPEED = 240;
// rentrée des volets après le décollage : volets 1 au-dessus de la vitesse F, volets 0 au-dessus de la vitesse S
// (marges prises pour un A320 lourd, toujours sous les vitesses maxi volets sortis : 185 kt en 3, 200 en 2, 215 en 1+F)
const RETRACT = { to1: 175, to0: 210 };
const GAP_MS = 6000; // au moins 6 s entre deux actions, comme un vrai copilote
const CHECK_MS = 3000; // une action doit se voir dans le cockpit dans ce délai
const FLAP_NAME = { 1: 'volets 1', 2: 'volets 2', 3: 'volets 3', 4: 'volets FULL' };
const FLAP_CALL = { 1: 'Flaps one', 2: 'Flaps two', 3: 'Flaps three', 4: 'Flaps full' }; // annonces en anglais, comme dans le cockpit

function distNm(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}

class Approche extends EventEmitter {
  // sim : { fenix(), set(name, v), press(name) }
  constructor(sim, opts) {
    super();
    this.sim = sim;
    this.opts = Object.assign({ gap: GAP_MS, check: CHECK_MS, autobrake: 'AUTO' }, opts || {});
    this.on_ = false;
    this.reset();
  }
  setEnabled(on) { this.on_ = !!on; }
  setAdvice(a) { this.advice = a && (a.level === 'MED' || a.level === 'LO') ? { level: a.level, why: String(a.why || '').slice(0, 120) } : null; }
  reset() { this.last = 0; this.pending = null; this.failed = new Set(); this.stopped = false; this.said = new Set(); this.fastSince = {}; }
  say(text, level) { this.emit('say', { text, level: level || '' }); }

  // Après le décollage : volets rentrés comme un vrai copilote, en montée au-dessus de 1 000 ft sol,
  // d'abord volets 1 (au-dessus de la vitesse F), puis volets 0 (au-dessus de la vitesse S). Jamais l'inverse.
  nextDep(f) {
    if (f.agl < 1000 || f.vs < 300 || !f.flaps) return null;
    if (f.flaps >= 2 && f.ias >= RETRACT.to1 && !this.failed.has('up1')) return { key: 'up1', text: 'Flaps one.', act: () => this.sim.set('S_FC_FLAPS', 1), done: (g) => g.flaps <= 1 };
    if (f.flaps === 1 && f.ias >= RETRACT.to0 && !this.failed.has('up0')) return { key: 'up0', text: 'Flaps zero.', act: () => this.sim.set('S_FC_FLAPS', 0), done: (g) => g.flaps === 0 };
    return null;
  }

  // Ce qu'il faut faire maintenant (une seule action), d'après l'état de l'avion
  next(f, ctx) {
    const below100 = f.alt < 10000 && ctx.phase >= 5;
    if (below100 && !f.landingLights && !this.failed.has('lights')) return { key: 'lights', text: 'Landing lights on.', act: () => { this.sim.set('S_OH_EXT_LT_LANDING_L', 2); this.sim.set('S_OH_EXT_LT_LANDING_R', 2); }, done: (g) => g.landingLights };
    if (below100 && !f.autobrake && !this.failed.has('autobrake')) {
      // Automatique : choix du tracker d'après la piste et la météo (this.advice), LOW par défaut
      const auto = this.opts.autobrake === 'AUTO';
      const ab = auto ? (this.advice && this.advice.level === 'MED' ? 'MED' : 'LO') : this.opts.autobrake === 'MED' ? 'MED' : 'LO';
      return { key: 'autobrake', text: 'Autobrake ' + (ab === 'MED' ? 'medium' : 'low') + '.', /* sans la raison, à la demande de la direction */ act: () => this.sim.press('S_MIP_AUTOBRAKE_' + ab), done: (g) => !!g.autobrake };
    }
    // approche : à moins de 25 NM de l'arrivée, sous 8 000 ft sol (là où l'avion décélère, au point DECEL)
    const near = ctx.distNm != null && ctx.distNm < 25 && f.agl < 8000 && ctx.phase >= 5;
    if (!near) return null;
    const V = approachSpeeds(ctx.weightKg);
    const lim = { 1: Math.min(FLAP_SPEED[1], V.gd + 5), 2: Math.min(FLAP_SPEED[2], V.s + 5), 3: FLAP_SPEED[3], 4: FLAP_SPEED[4] };
    const flap = (n, cond) => {
      if (!cond || f.flaps !== n - 1 || this.failed.has('flaps' + n)) return null;
      if (f.ias >= lim[n]) { this.tooFast(n, f.ias, lim[n]); return null; }
      return { key: 'flaps' + n, text: FLAP_CALL[n] + '.', act: () => this.sim.set('S_FC_FLAPS', n), done: (g) => g.flaps >= n };
    };
    return flap(1, true) ||
      flap(2, ctx.distNm < 12 || f.agl < 3500) ||
      // train comme en vrai : en volets 2, vers 2 000 ft sol (environ 6 NM de la piste), pas dès les volets 2
      (!f.gearDown && f.flaps >= 2 && (f.agl < 2200 || ctx.distNm < 6.5) && f.ias < GEAR_SPEED && !this.failed.has('gear') ? { key: 'gear', text: 'Gear down.', act: () => this.sim.set('S_MIP_GEAR', 1), done: (g) => g.gearDown } : null) ||
      (f.gearDown && !f.spoilersArmed && !this.failed.has('spoilers') ? { key: 'spoilers', text: 'Ground spoilers armed.', act: () => this.sim.set('A_FC_SPEEDBRAKE', 0), done: (g) => g.spoilersArmed } : null) ||
      flap(3, f.gearDown) ||
      flap(4, f.gearDown && f.agl < 2500) ||
      null;
  }

  // Volets attendus mais avion trop rapide (vitesse gérée bloquée à S ou F, phase d'approche pas activée…) : Max le dit une fois
  tooFast(n, ias, lim) {
    const k = 'slow' + n, now = Date.now();
    this.fastSince = this.fastSince || {};
    if (this.said.has(k)) return;
    if (!this.fastSince[k]) { this.fastSince[k] = now; return; }
    if (now - this.fastSince[k] < (this.opts.slowHint != null ? this.opts.slowHint : SLOW_HINT_MS)) return;
    this.said.add(k);
    this.say('Je veux sortir les ' + FLAP_NAME[n] + ', mais tu es à ' + Math.round(ias) + ' kt : réduis sous ' + (lim || FLAP_SPEED[n]) + ' kt (vitesse sélectionnée, ou active la phase d’approche au MCDU).', 'red');
  }
  // À chaque paquet du simulateur pendant le vol. ctx : { phase, dest: { lat, lon } }
  tick(ctx, now) {
    now = now || Date.now();
    if (!this.on_ || this.stopped) return;
    const f = this.sim.fenix();
    if (!f || f.onGround || !ctx || ctx.phase == null || ctx.phase < 2) return;
    const dep = ctx.phase <= 3; // décollage et montée : rentrée des volets
    const c = Object.assign({}, ctx, { distNm: ctx.dest && ctx.dest.lat != null ? distNm(f, ctx.dest) : null });
    // remise des gaz (à l'approche seulement) : on ne touche plus à rien
    if (!dep && f.flaps >= 2 && f.vs > 800 && f.agl > 100) {
      this.stopped = true;
      this.say('Remise des gaz : je ne touche plus aux volets ni au train, c’est à toi.', 'red');
      return;
    }
    // action en cours : vérifiée dans le cockpit
    if (this.pending) {
      if (this.pending.done(f)) { this.say(this.pending.text); this.pending = null; this.last = now; return; }
      if (now - this.pending.at > this.opts.check) {
        this.failed.add(this.pending.key);
        this.say('Je n’arrive pas à faire « ' + this.pending.text.replace(/\.$/, '') + ' » : fais-le toi-même.', 'red');
        this.pending = null; this.last = now;
      }
      return;
    }
    if (now - this.last < this.opts.gap) return;
    const a = dep ? this.nextDep(f) : this.next(f, c);
    if (!a) return;
    a.act();
    this.pending = Object.assign(a, { at: now });
  }
}

module.exports = { Approche, FLAP_SPEED, approachSpeeds, RETRACT, distNm, autobrakeAdvice };
