'use strict';
// Max aux commandes du FCU du Fenix A320 : paliers de montée et descente, pilote automatique engagé.
// - cible : l'altitude donnée par le contrôle BeyondATC (si la synchro est active et que le contrôle a parlé),
//   sinon le plan SimBrief (palier au point prévu, descente au TOD)
// - il règle l'altitude du FCU (bouton tourné cran par cran, 100 ft par cran), puis tire le bouton (montée)
//   ou le pousse (descente gérée), et vérifie que l'avion part bien vers la cible
// - il ne descend jamais sous le FL100 tout seul et rend la main au moindre doute (pilote automatique coupé…)
// Fenix : les boutons sont des compteurs (L:E_FCU_ALTITUDE +1 = un cran vers le haut, L:S_FCU_ALTITUDE +1 = tirer,
// −1 = pousser), l'altitude affichée se lit dans L:N_FCU_ALTITUDE.

const { EventEmitter } = require('events');

const MIN_ALT = 10000; // en dessous : approche, c'est au pilote
const MAX_ALT = 41000;
const CHUNK = 20; // crans par écriture au plus (accélération du bouton du Fenix)
const WAIT = 600; // ms entre deux écritures
const START_MS = 45000; // la montée ou la descente doit avoir démarré dans ce délai

const fl = (a) => 'FL' + String(Math.round(a / 100)).padStart(3, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Altitude autorisée par le contrôle dans une ligne du journal BeyondATC (phrase du contrôleur seulement).
// « LFV 2211, descend FL235, increase speed 280 kts. » → 23500 ; « …, cross BJ563 at or above FL125, then descend to altitude 9,000 » → 9000
function parseAtcAltitude(line) {
  const m = /^\[Instruction\]\s*(.+)$/.exec(String(line || '').trim());
  if (!m) return null;
  const txt = m[1];
  // collationnement (« Climb FL180, LFV 2211. ») ou message du pilote (« …, passing FL202 climbing to FL370 »)
  if (/^(climb|descend|cross|cleared|maintain|expect)\b/i.test(txt) || /\bpassing\b|\bclimbing to\b|\bdescending to\b/i.test(txt)) return null;
  const re = /\b(climb|descend)(?:\s+and\s+maintain)?(?:\s+to)?\s+(?:FL\s?(\d{2,3})|altitude\s+([\d,]{3,6}))/gi;
  let r, last = null;
  while ((r = re.exec(txt))) last = r;
  if (!last) return null;
  const alt = last[2] ? +last[2] * 100 : +last[3].replace(/,/g, '');
  if (!Number.isFinite(alt) || alt < 1000 || alt > 60000) return null;
  return { kind: /climb/i.test(last[1]) ? 'climb' : 'descend', alt, text: txt };
}

// Altitude de descente sans contrôle : celle du plan SimBrief au premier point après le TOD, jamais sous le FL100
function planDescentTarget(plan) {
  const pts = (plan && plan.route_points) || [];
  const i = pts.findIndex((p) => p.ident === 'TOD');
  const next = i >= 0 ? pts.slice(i + 1).find((p) => p.alt && p.alt < (plan.cruiseAlt || 99999)) : null;
  const a = next ? Math.floor(next.alt / 1000) * 1000 : MIN_ALT;
  return Math.max(MIN_ALT, Math.min(a, (plan && plan.cruiseAlt) || a));
}

class AutoFcu extends EventEmitter {
  // sim : { fenix() → { fcuAlt, managed, alt, vs, ap, onGround } | null, step(name, delta) }
  constructor(sim, opts) {
    super();
    this.sim = sim;
    this.on_ = false;
    this.busy = null;
    this.atcSeen = false;
    this.done = new Set();
    this.opts = Object.assign({ wait: WAIT, startMs: START_MS }, opts || {});
  }
  setEnabled(on) { this.on_ = !!on; if (!on) this.cancel = true; }
  reset() { this.atcSeen = false; this.done.clear(); this.cancel = true; }
  say(text, level) { this.emit('say', { text, level: level || '' }); }

  // attend une lecture du FCU faite après « t » (le Fenix est relu une fois par seconde)
  async fresh(t) {
    await sleep(this.opts.wait);
    for (let i = 0; i < 8 && !this.cancel; i++) { const f = this.sim.fenix(); if (f && (f.at == null || f.at > t + 100)) return; await sleep(this.opts.wait / 2); }
  }

  // ok pour agir ? (Fenix A320, en vol, pilote automatique engagé)
  check(f) {
    if (!this.on_) return 'off';
    if (!f) return 'Je ne lis pas le FCU du Fenix : je te laisse faire.';
    if (f.onGround) return 'Au sol : je ne touche à rien.';
    if (!f.ap) return 'Pilote automatique coupé : je ne touche pas au FCU.';
    return '';
  }

  // Évènements du vol
  onAtc(c) { // { kind, alt } d'après BeyondATC
    if (!this.on_ || !c) return;
    this.atcSeen = true;
    this.go(c.alt, 'contrôle');
  }
  onStep(st, phase) { // palier SimBrief atteint
    if (!this.on_ || this.atcSeen || !st || this.done.has('step-' + st.ident)) return;
    this.done.add('step-' + st.ident);
    this.go(st.alt, 'palier SimBrief à ' + st.ident, phase);
  }
  onTod(plan) { // TOD atteint
    if (!this.on_ || this.atcSeen || this.done.has('tod')) return;
    this.done.add('tod');
    this.go(planDescentTarget(plan), 'TOD');
  }

  go(target, why) {
    target = Math.round(target / 100) * 100;
    const prev = this.busy;
    this.cancel = true;
    const run = (async () => {
      if (prev) { try { await prev; } catch (e) { /* rien */ } }
      this.cancel = false;
      return this.run(target, why);
    })();
    const b = run.finally(() => { if (this.busy === b) this.busy = null; });
    this.busy = b;
    return b;
  }

  async run(target, why) {
    let f = this.sim.fenix();
    const no = this.check(f);
    if (no) { if (no !== 'off') this.say(no); return { ok: false, reason: no }; }
    if (target < MIN_ALT) { this.say('Le contrôle demande ' + target.toLocaleString('fr-FR') + ' pieds : sous le FL100, c’est à toi. Règle-le au FCU.', 'red'); return { ok: false, reason: 'bas' }; }
    if (target > MAX_ALT) return { ok: false, reason: 'haut' };
    const up = target > f.alt + 200, down = target < f.alt - 200;
    // 1) altitude du FCU, cran par cran (100 ft), vérifiée à chaque fois
    for (let i = 0; i < 15 && !this.cancel; i++) {
      f = this.sim.fenix();
      if (!f || this.check(f)) break;
      const clicks = Math.round((target - f.fcuAlt) / 100);
      if (!clicks) break;
      const tw = Date.now();
      this.sim.step('E_FCU_ALTITUDE', Math.max(-CHUNK, Math.min(CHUNK, clicks)));
      await this.fresh(tw); // relecture du FCU postérieure à l'écriture, sinon on tournerait trop
    }
    if (this.cancel) return { ok: false, reason: 'annulé' };
    f = this.sim.fenix();
    if (!f || Math.abs(f.fcuAlt - target) > 50) {
      this.say('Je n’arrive pas à régler l’altitude du FCU sur ' + fl(target) + ' : je te rends la main.', 'red');
      return { ok: false, reason: 'fcu' };
    }
    if (!up && !down) { this.say('FCU réglé sur ' + fl(target) + ' (' + why + ').'); return { ok: true, level: true }; }
    // 2) montée : bouton tiré (OP CLB) ; descente : bouton poussé (descente gérée), tiré si elle ne démarre pas
    this.sim.step('S_FCU_ALTITUDE', up ? 1 : -1);
    this.say((up ? 'Je monte au ' : 'Je descends au ') + fl(target) + ' (' + why + ').');
    const t0 = Date.now();
    let pulled = up;
    while (!this.cancel && Date.now() - t0 < this.opts.startMs) {
      await sleep(this.opts.wait * 2);
      f = this.sim.fenix();
      if (!f || this.check(f)) { this.say('Pilote automatique coupé : je te rends la main.', 'red'); return { ok: false, reason: 'ap' }; }
      if (up ? f.vs > 400 : f.vs < -400) return { ok: true };
      if (!pulled && Date.now() - t0 > this.opts.startMs / 2) { this.sim.step('S_FCU_ALTITUDE', 1); pulled = true; } // descente sélectionnée (OP DES)
    }
    if (this.cancel) return { ok: false, reason: 'annulé' };
    this.say((up ? 'La montée' : 'La descente') + ' n’a pas démarré : vérifie le FCU, je te rends la main.', 'red');
    return { ok: false, reason: 'pas parti' };
  }
}

module.exports = { AutoFcu, parseAtcAltitude, planDescentTarget, MIN_ALT };
