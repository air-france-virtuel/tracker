'use strict';
// Copilote d'approche de Max sur le Fenix A320 (réglage « Max copilote d'approche ») : comme le pilote qui ne vole pas,
// il allume les phares d'atterrissage et arme l'autobrake sous le FL100, puis à l'approche sort les volets
// cran par cran aux bonnes vitesses, sort le train et arme les spoilers. Le pilote reste aux commandes :
// il arme l'approche (APPR), surveille et atterrit. Max ne rentre jamais rien et s'arrête à la remise des gaz.

const { EventEmitter } = require('events');

// vitesses maximales volets sortis de l'A320 (VFE) moins une marge, et vitesse maxi train sorti
const FLAP_SPEED = { 1: 215, 2: 190, 3: 176, 4: 168 };
const GEAR_SPEED = 240;
const GAP_MS = 6000; // au moins 6 s entre deux actions, comme un vrai copilote
const CHECK_MS = 3000; // une action doit se voir dans le cockpit dans ce délai
const FLAP_NAME = { 1: 'volets 1', 2: 'volets 2', 3: 'volets 3', 4: 'volets FULL' };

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
    this.opts = Object.assign({ gap: GAP_MS, check: CHECK_MS, autobrake: 'LO' }, opts || {});
    this.on_ = false;
    this.reset();
  }
  setEnabled(on) { this.on_ = !!on; }
  reset() { this.last = 0; this.pending = null; this.failed = new Set(); this.stopped = false; this.said = new Set(); }
  say(text, level) { this.emit('say', { text, level: level || '' }); }

  // Ce qu'il faut faire maintenant (une seule action), d'après l'état de l'avion
  next(f, ctx) {
    const below100 = f.alt < 10000 && ctx.phase >= 5;
    if (below100 && !f.landingLights && !this.failed.has('lights')) return { key: 'lights', text: 'Phares d’atterrissage allumés.', act: () => { this.sim.set('S_OH_EXT_LT_LANDING_L', 2); this.sim.set('S_OH_EXT_LT_LANDING_R', 2); }, done: (g) => g.landingLights };
    if (below100 && !f.autobrake && !this.failed.has('autobrake')) {
      const ab = this.opts.autobrake === 'MED' ? 'MED' : 'LO';
      return { key: 'autobrake', text: 'Autobrake ' + (ab === 'MED' ? 'MEDIUM' : 'LOW') + ' armé.', act: () => this.sim.press('S_MIP_AUTOBRAKE_' + ab), done: (g) => !!g.autobrake };
    }
    const near = ctx.distNm != null && ctx.distNm < 20 && f.agl < 6000 && ctx.phase >= 5;
    if (!near) return null;
    const flap = (n, cond) => cond && f.flaps === n - 1 && f.ias < FLAP_SPEED[n] && !this.failed.has('flaps' + n)
      ? { key: 'flaps' + n, text: FLAP_NAME[n] + '.', act: () => this.sim.set('S_FC_FLAPS', n), done: (g) => g.flaps >= n } : null;
    return flap(1, true) ||
      flap(2, ctx.distNm < 12 || f.agl < 3500) ||
      (!f.gearDown && f.flaps >= 2 && f.ias < GEAR_SPEED && !this.failed.has('gear') ? { key: 'gear', text: 'Train sorti.', act: () => this.sim.set('S_MIP_GEAR', 1), done: (g) => g.gearDown } : null) ||
      (f.gearDown && !f.spoilersArmed && !this.failed.has('spoilers') ? { key: 'spoilers', text: 'Spoilers armés.', act: () => this.sim.set('A_FC_SPEEDBRAKE', 0), done: (g) => g.spoilersArmed } : null) ||
      flap(3, f.gearDown) ||
      flap(4, f.gearDown && f.agl < 2500) ||
      null;
  }

  // À chaque paquet du simulateur pendant le vol. ctx : { phase, dest: { lat, lon } }
  tick(ctx, now) {
    now = now || Date.now();
    if (!this.on_ || this.stopped) return;
    const f = this.sim.fenix();
    if (!f || f.onGround || !ctx || ctx.phase == null || ctx.phase < 5) return;
    const c = Object.assign({}, ctx, { distNm: ctx.dest && ctx.dest.lat != null ? distNm(f, ctx.dest) : null });
    // remise des gaz : on ne touche plus à rien
    if (f.flaps >= 2 && f.vs > 800 && f.agl > 100) {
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
    const a = this.next(f, c);
    if (!a) return;
    a.act();
    this.pending = Object.assign(a, { at: now });
  }
}

module.exports = { Approche, FLAP_SPEED, distNm };
