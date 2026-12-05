'use strict';
// Max aux commandes du FCU du Fenix A320 : paliers de montée et descente, pilote automatique engagé.
// - montée : il ne règle pas les altitudes de BeyondATC (au sol ni pendant la montée) ; en croisière, pour un palier
//   SimBrief ou une montée du contrôle, il demande d'abord et monte après 30 s sans réponse ;
// - descente : au TOD, Max demande s'il appuie sur le bouton ALT (descente gérée par l'avion) et le fait tout seul
//   sans réponse après 30 secondes ; il ne règle pas les altitudes de descente (c'est le pilote, avec BeyondATC)
// - il règle l'altitude du FCU (bouton tourné cran par cran, 100 ft par cran), puis tire le bouton (montée)
//   ou le pousse (descente gérée), et vérifie que l'avion part bien vers la cible
// - sous le FL100, il ne continue la descente qu'en mode géré (le Fenix suit alors les contraintes de la STAR et de
//   l'approche entrées au MCDU), jusqu'à l'altitude du point d'approche finale (FAF) ; sinon il rend la main
// - à l'approche, il demande au pilote s'il doit armer APPR ; il rend la main au moindre doute (pilote automatique coupé…)
// - vitesse : quand BeyondATC donne une vitesse (« increase speed 280 kts »), il la règle au FCU et tire le bouton SPD ;
//   quand le contrôle libère la vitesse (« resume normal speed »), il pousse le bouton (vitesse gérée). Jamais en Mach.
// Fenix : les boutons sont des compteurs (L:E_FCU_ALTITUDE +1 = un cran vers le haut, L:S_FCU_ALTITUDE +1 = tirer,
// −1 = pousser), l'altitude affichée se lit dans L:N_FCU_ALTITUDE. Même chose pour la vitesse (E_/S_/N_FCU_SPEED, 1 kt par cran).

const { EventEmitter } = require('events');

const MIN_ALT = 10000; // en dessous : approche, c'est au pilote
const MAX_ALT = 41000;
const CHUNK = 20; // crans par écriture au plus (accélération du bouton du Fenix)
const WAIT = 600; // ms entre deux écritures
const START_MS = 45000; // la montée ou la descente doit avoir démarré dans ce délai
const TOD_ASK_MS = 30000; // TOD et montée en croisière : sans réponse du pilote, Max le fait après 30 secondes
const FINAL_MIN = 1500; // jamais d'altitude FCU plus basse, même si le FAF du simulateur l'est
const APPR_NM = 20; // Max propose d'armer APPR à moins de 20 NM de la piste…
const APPR_ALT = 8000; // … et sous 8 000 ft

const fl = (a) => 'FL' + String(Math.round(a / 100)).padStart(3, '0');
const fl0 = (a) => (a >= 10000 ? fl(a) : Math.round(a).toLocaleString('fr-FR') + ' pieds');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Altitude autorisée par le contrôle dans une ligne du journal BeyondATC (phrase du contrôleur seulement).
// « LFV 2211, descend FL235, increase speed 280 kts. » → 23500 ; « …, cross BJ563 at or above FL125, then descend to altitude 9,000 » → 9000
function parseAtcAltitude(line) {
  const m = /^\[Instruction\]\s*(.+)$/.exec(String(line || '').trim());
  if (!m) return null;
  const txt = m[1];
  // collationnement (« Climb FL180, LFV 2211. ») ou message du pilote (« …, passing FL202 climbing to FL370 »)
  if (/^(climb|descend|cross|cleared|maintain|expect)\b/i.test(txt) || /\bpassing\b|\bclimbing to\b|\bdescending to\b/i.test(txt)) return null;
  const re = /\b(climb|descend)(?:\s+and\s+maintain|\s+initially|\s+via\s+(?:the\s+)?SID)?(?:\s+to)?\s+(?:FL\s?(\d{2,3})|(?:altitude\s+)?([\d,]{4,6})(?:\s*(?:feet|ft))?(?![\d,]))/gi;
  let r, last = null;
  while ((r = re.exec(txt))) last = r;
  if (!last) return null;
  const alt = last[2] ? +last[2] * 100 : +last[3].replace(/,/g, '');
  if (!Number.isFinite(alt) || alt < 1000 || alt > 60000) return null;
  return { kind: /climb/i.test(last[1]) ? 'climb' : 'descend', alt, text: txt };
}

// Vitesse donnée par le contrôle dans une ligne du journal BeyondATC (phrase du contrôleur seulement).
// « LFV 2211, descend FL235, increase speed 280 kts. » → { kind: 'speed', kt: 280 } ; « …, resume normal speed. » → { kind: 'resume' }
function parseAtcSpeed(line) {
  const m = /^\[Instruction\]\s*(.+)$/.exec(String(line || '').trim());
  if (!m) return null;
  const txt = m[1];
  // collationnement du pilote (« Increase speed 280, LFV 2211. ») : ignoré
  if (/^(increase|reduce|maintain|resume|speed|no speed|climb|descend)\b/i.test(txt)) return null;
  if (/\b(resume\s+(normal|own|published)\s+speed|no\s+(atc\s+)?speed\s+restrictions?|cancel\s+speed\s+restrictions?|speed\s+(at\s+)?(your\s+)?discretion)\b/i.test(txt)) return { kind: 'resume', text: txt };
  const r = /\b(?:(?:increase|reduce)\s+speed\s+(?:to\s+)?(\d{3})(?!\d)|(?:maintain|speed)\s+(\d{3})\s*(?:kts|knots|kt)\b)/i.exec(txt);
  if (!r) return null;
  const kt = +(r[1] || r[2]);
  if (!(kt >= 140 && kt <= 350)) return null;
  return { kind: 'speed', kt, text: txt };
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
  reset() { this.atcSeen = false; this.batcSeen = false; this.done.clear(); this.cancel = true; this.final = null; this.todTarget = null; this.todWait = 0; }
  // Approche prévue à l'arrivée : { alt (FAF, pieds), fix, label, dest:{lat,lon,icao} }
  setFinal(x) { this.final = x && x.alt ? { alt: Math.max(FINAL_MIN, Math.ceil(x.alt / 100) * 100), fix: x.fix || '', label: x.label || '', dest: x.dest || null } : null; }
  say(text, level) { this.emit('say', { text, level: level || '' }); }

  // attend une lecture du FCU faite après « t » (le Fenix est relu une fois par seconde)
  async fresh(t) {
    await sleep(this.opts.wait);
    for (let i = 0; i < 8 && !this.cancel; i++) { const f = this.sim.fenix(); if (f && (f.at == null || f.at > t + 100)) return; await sleep(this.opts.wait / 2); }
  }

  // Tourne le bouton d'altitude du FCU jusqu'à « alt ». Le bouton du Fenix avance de 100 ft ou de 1 000 ft par cran
  // (sélecteur 100/1000 du FCU) : Max mesure de combien il a bougé et s'adapte, au lieu de supposer 100 ft.
  // Renvoie true (réglé), 'pas' (en 1 000 ft, impossible de tomber sur une altitude non ronde) ou false.
  async dial(alt, tries, ground) {
    for (let i = 0; i < tries && !this.cancel; i++) {
      const g = this.sim.fenix(); if (!g || (!ground && this.check(g))) return false;
      const diff = alt - g.fcuAlt;
      if (Math.abs(diff) < 50) return true;
      const per = this.perClick || 100;
      if (per === 1000 && Math.abs(diff) < 1000) return 'pas';
      const clicks = Math.round(diff / per) || Math.sign(diff);
      // pas encore mesuré : un seul cran pour voir de combien le bouton avance
      const n = this.perClick ? Math.max(-CHUNK, Math.min(CHUNK, clicks)) : Math.sign(clicks);
      const tw = Date.now();
      this.sim.step('E_FCU_ALTITUDE', n);
      await this.fresh(tw);
      const h = this.sim.fenix();
      const moved = h ? h.fcuAlt - g.fcuAlt : 0;
      if (moved && Math.sign(moved) === Math.sign(n)) {
        const r = Math.abs(moved) / Math.abs(n);
        if (r >= 500) this.perClick = 1000; else if (r >= 50) this.perClick = 100;
      }
    }
    const g = this.sim.fenix(); return !!g && Math.abs(g.fcuAlt - alt) < 50;
  }
  // message quand le FCU est en pas de 1 000 ft et que l'altitude n'est pas ronde
  stepMsg(alt) { return 'Ton FCU tourne de 1 000 pieds par cran : pour régler ' + (alt >= 10000 ? fl(alt) : alt.toLocaleString('fr-FR') + ' pieds') + ', passe le sélecteur sur 100 et redis-moi.'; }

  // ok pour agir ? (Fenix A320, en vol, pilote automatique engagé)
  check(f) {
    if (!this.on_) return 'off';
    if (!f) return 'Je ne lis pas le FCU du Fenix : je te laisse faire.';
    if (f.onGround) return 'Au sol : je ne touche à rien.';
    if (!f.ap) return 'Pilote automatique coupé : je ne touche pas au FCU.';
    return '';
  }

  // Évènements du vol
  // Montée autorisée par BeyondATC (« climb FL180 », « climb initially 6000 feet ») : Max règle le FCU et monte.
  // Les descentes restent celles du plan SimBrief (à la demande de la direction).
  onAtc(c) { // { kind, alt } d'après BeyondATC
    if (!this.on_ || !c) return;
    const f = this.sim.fenix();
    // descentes du contrôle : c'est le pilote qui règle l'altitude ; au TOD, Max propose seulement d'appuyer sur ALT
    if (c.kind === 'descend') return;
    if (c.kind !== 'climb') return;
    this.atcSeen = true;
    // altitudes de BeyondATC : c'est le pilote qui les règle (au sol et pendant la montée) ;
    // seule exception, une montée en croisière : Max demande d'abord, et monte après 30 s sans réponse
    if (!f || f.onGround || c.alt <= f.alt + 200 || !this.cruising(f)) return;
    this.askClimb(c.alt, 'Le contrôle autorise la montée');
  }
  // Le pilote a dit oui à la descente du contrôle. Sous le FL100 : seulement en descente gérée (contraintes du MCDU).
  atcDescent(alt) {
    if (!this.on_ || !(alt >= 1000)) return null;
    return alt >= MIN_ALT ? this.go(alt, 'contrôle') : this.go(Math.max(FINAL_MIN, alt), 'contrôle', { final: true });
  }
  // Au sol (clairance de départ) : seulement l'altitude du FCU, sans tirer ni pousser le bouton
  async setOnGround(alt) {
    alt = Math.round(alt / 100) * 100;
    if (alt < 1000 || alt > MAX_ALT) return false;
    const ok = await this.dial(alt, 20, true);
    if (ok === true) { this.say('Altitude initiale ' + (alt >= 10000 ? fl(alt) : alt.toLocaleString('fr-FR') + ' pieds') + ' réglée au FCU, comme le contrôle l’a demandé.'); return true; }
    if (ok === 'pas') { this.say(this.stepMsg(alt), 'red'); return false; }
    this.say('Je n’arrive pas à régler l’altitude initiale au FCU : règle-la toi-même.', 'red');
    return false;
  }
  onStep(st) { // palier SimBrief atteint : en croisière, Max demande d'abord (sans réponse : il monte après 30 s)
    if (!this.on_ || !st || this.done.has('step-' + st.ident)) return;
    this.done.add('step-' + st.ident);
    const f = this.sim.fenix();
    if (f && st.alt > f.alt + 200 && this.cruising(f)) return this.askClimb(st.alt, 'Palier SimBrief à ' + st.ident);
    this.go(st.alt, 'palier SimBrief à ' + st.ident);
  }
  // En croisière : en palier au-dessus du FL200 (plus de montée initiale en cours)
  cruising(f) { return !!f && !f.onGround && f.alt >= 20000 && Math.abs(f.vs || 0) < 500; }
  askClimb(alt, why) {
    if (this.askedClimb && this.askedClimb.alt === alt && Date.now() - this.askedClimb.at < 120000) return; // même montée (répétition, collationnement)
    this.askedClimb = { alt, at: Date.now() };
    this.emit('ask', { kind: 'climb', alt, timeout: TOD_ASK_MS, text: why + ' : je monte au ' + fl(alt) + ' ? Sans réponse, je le fais dans 30 secondes.' });
  }
  // Le pilote a dit oui (ou n'a pas répondu) : montée en croisière
  cruiseClimb(alt) {
    if (!this.on_ || !(alt >= MIN_ALT && alt <= MAX_ALT)) return null;
    const f = this.sim.fenix();
    if (f && alt <= f.alt + 200) return null; // déjà fait par le pilote
    return this.go(alt, 'montée en croisière');
  }
  // TOD atteint : Max demande s'il appuie sur le bouton ALT (descente gérée : l'avion suit lui-même son profil).
  // Le pilote répond oui, ou ne répond pas pendant 30 secondes : Max appuie. Il ne règle aucune altitude.
  // Sans BeyondATC (aucun contrôleur pour donner l'altitude) : Max règle aussi l'altitude de descente du plan SimBrief.
  onTod(plan) {
    if (!this.on_ || this.done.has('tod')) return;
    this.done.add('tod');
    const f = this.sim.fenix();
    if (!f || f.onGround || !f.ap) return;
    this.todTarget = !this.batcSeen && plan ? planDescentTarget(plan) : null;
    const t = this.todTarget && this.todTarget < f.alt - 1000 ? this.todTarget : null;
    this.todTarget = t;
    this.emit('ask', { kind: 'tod', timeout: TOD_ASK_MS, text: t
      ? 'On arrive au TOD. Je règle le ' + fl(t) + ' de ton plan SimBrief et j’appuie sur ALT pour que l’avion gère la descente ? Sans réponse, je le fais dans 30 secondes.'
      : 'On arrive au TOD. J’appuie sur le bouton ALT pour que l’avion gère la descente ? Sans réponse, je le fais dans 30 secondes.' });
  }
  // Oui (ou pas de réponse) : bouton ALT poussé, vérifié. FCU encore au niveau de croisière : Max attend que le pilote
  // règle l'altitude de descente (celle du contrôle), puis appuie tout seul.
  async todPush() {
    const f = this.sim.fenix();
    const no = this.check(f);
    if (no) { if (no !== 'off') this.say(no); return { ok: false, reason: no }; }
    // sans BeyondATC : altitude du plan réglée au FCU puis bouton poussé (descente gérée)
    if (this.todTarget && !(f.fcuAlt < f.alt - 300)) { const r = await this.go(this.todTarget, 'TOD'); return r || { ok: false, reason: 'busy' }; }
    if (!(f.fcuAlt < f.alt - 300)) {
      this.todWait = Date.now();
      this.say('Le FCU est encore au ' + fl(f.fcuAlt) + ' : règle l’altitude de descente donnée par le contrôle, j’appuie sur ALT dès que c’est fait.');
      return { ok: false, reason: 'fcu' };
    }
    this.todWait = 0;
    const alt0 = f.alt;
    this.sim.step('S_FCU_ALTITUDE', -1); // poussé : descente gérée
    for (let i = 0; i < Math.ceil(this.opts.startMs / this.opts.wait); i++) {
      await sleep(this.opts.wait);
      const g = this.sim.fenix();
      if (g && ((g.vs != null && g.vs < -300) || g.alt < alt0 - 200)) { this.say('J’ai appuyé sur ALT : descente gérée, l’avion suit son profil vers le ' + (g.fcuAlt >= 10000 ? fl(g.fcuAlt) : Math.round(g.fcuAlt).toLocaleString('fr-FR') + ' pieds') + '.'); return { ok: true }; }
    }
    this.say('J’ai appuyé sur ALT mais la descente n’a pas démarré : vérifie le FCU.', 'red');
    return { ok: false, reason: 'start' };
  }
  // Une fois par seconde (lecture du Fenix) : suite de la descente sous le FL100, puis question pour APPR.
  // Renvoie 'appr' quand il faut demander au pilote d'armer l'approche.
  tick(f) {
    if (!this.on_ || !f || f.onGround || !f.ap || !this.done.has('tod')) return null;
    const F = this.final;
    // au TOD, FCU encore au niveau de croisière : dès que le pilote règle l'altitude de descente, Max appuie sur ALT (10 min au plus)
    if (this.todWait) {
      if (Date.now() - this.todWait > 10 * 60000) this.todWait = 0;
      else if (f.fcuAlt < f.alt - 500 && !this.todBusy) { this.todBusy = true; this.todPush().finally(() => { this.todBusy = false; }); }
    }
    // APPR : près de la piste, assez bas, pas encore armé → Max demande (une seule fois)
    if (!this.done.has('appr') && !f.appr && F && F.dest && f.lat != null && f.alt < APPR_ALT) {
      const d = distNm(f.lat, f.lon, F.dest.lat, F.dest.lon);
      if (d <= APPR_NM) { this.done.add('appr'); return 'appr'; }
    }
    return null;
  }
  // Le pilote a dit oui : bouton APPR, vérifié sur le voyant
  async armAppr() {
    const f = this.sim.fenix();
    if (!f || !f.ap) { this.say('Pilote automatique coupé : je n’arme pas APPR.', 'red'); return false; }
    if (f.appr) { this.say('APPR déjà armé.'); return true; }
    this.sim.press('S_FCU_APPR');
    for (let i = 0; i < 6; i++) { await sleep(this.opts.wait); const g = this.sim.fenix(); if (g && g.appr) { this.say('APPR armé. Vérifie la capture de l’axe et du plan de descente.'); return true; } }
    this.say('APPR ne s’est pas armé : appuie toi-même sur APPR.', 'red');
    return false;
  }

  // Vitesse donnée ou libérée par le contrôle : une consigne à la fois, sans gêner l'altitude
  onAtcSpeed(c) {
    if (!this.on_ || !c) return null;
    const key = c.kind + (c.kt || '');
    if (this.lastSpd && this.lastSpd.key === key && Date.now() - this.lastSpd.at < 120000) return null; // même consigne répétée
    this.lastSpd = { key, at: Date.now() };
    const prev = this.spdBusy;
    const run = (async () => {
      if (prev) { try { await prev; } catch (e) { /* rien */ } }
      return c.kind === 'resume' ? this.resumeSpeed() : this.setSpeed(c.kt);
    })();
    this.spdBusy = run;
    run.finally(() => { if (this.spdBusy === run) this.spdBusy = null; });
    return run;
  }
  spdFail(kt) { this.say('Je n’arrive pas à régler la vitesse du FCU' + (kt ? ' sur ' + kt + ' nœuds' : '') + ' : règle-la toi-même.', 'red'); return { ok: false, reason: 'vitesse' }; }
  // FCU relu après une action (le Fenix est relu une fois par seconde : on attend une lecture plus récente que l'action)
  async waitFcu() {
    const t = Date.now();
    await sleep(this.opts.wait);
    for (let i = 0; i < 8; i++) { const f = this.sim.fenix(); if (f && (f.at == null || f.at > t + 100)) return f; await sleep(this.opts.wait / 2); }
    return this.sim.fenix();
  }
  // Tourne le bouton SPD jusqu'à « kt » (1 kt par cran), puis le tire (vitesse sélectée), vérifié sur le FCU
  async setSpeed(kt) {
    let f = this.sim.fenix();
    const no = this.check(f);
    if (no) { if (no !== 'off') this.say(no); return { ok: false, reason: no }; }
    if (f.mach) { this.say('Le contrôle demande ' + kt + ' nœuds, mais le FCU est en Mach : règle la vitesse toi-même.', 'red'); return { ok: false, reason: 'mach' }; }
    // vitesse gérée (tirets) : un premier cran fait apparaître la vitesse sur le FCU
    if (f.spdManaged || !(f.spd >= 100)) { this.sim.step('E_FCU_SPEED', kt >= (f.ias || 0) ? 1 : -1); f = await this.waitFcu(); }
    for (let i = 0; i < 20; i++) {
      if (!f || this.check(f) || !(f.spd >= 100)) return this.spdFail(kt);
      const diff = kt - Math.round(f.spd);
      if (!diff) break;
      this.sim.step('E_FCU_SPEED', Math.max(-CHUNK, Math.min(CHUNK, diff)));
      f = await this.waitFcu();
    }
    if (!f || Math.round(f.spd) !== kt) return this.spdFail(kt);
    // bouton tiré : la vitesse affichée devient la vitesse à tenir
    for (let i = 0; i < 2 && f && f.spdManaged; i++) {
      this.sim.step('S_FCU_SPEED', 1);
      for (let k = 0; k < 6; k++) { f = await this.waitFcu(); if (f && !f.spdManaged) break; }
    }
    if (!f || f.spdManaged) return this.spdFail(kt);
    this.say('Vitesse ' + kt + ' nœuds réglée au FCU, comme le contrôle l’a demandé.');
    return { ok: true };
  }
  // Le contrôle libère la vitesse : bouton SPD poussé (vitesse gérée)
  async resumeSpeed() {
    let f = this.sim.fenix();
    const no = this.check(f);
    if (no) { if (no !== 'off') this.say(no); return { ok: false, reason: no }; }
    if (f.spdManaged) return { ok: true, already: true };
    this.sim.step('S_FCU_SPEED', -1);
    for (let k = 0; k < 6; k++) { f = await this.waitFcu(); if (f && f.spdManaged) break; }
    if (!f || !f.spdManaged) { this.say('Le contrôle libère la vitesse, mais je n’arrive pas à repasser en vitesse gérée : pousse le bouton SPD.', 'red'); return { ok: false, reason: 'vitesse' }; }
    this.say('Le contrôle libère la vitesse : je repasse en vitesse gérée.');
    return { ok: true };
  }

  go(target, why, o) {
    target = Math.round(target / 100) * 100;
    const prev = this.busy;
    this.cancel = true;
    const run = (async () => {
      if (prev) { try { await prev; } catch (e) { /* rien */ } }
      this.cancel = false;
      return this.run(target, why, o);
    })();
    const b = run.finally(() => { if (this.busy === b) this.busy = null; });
    this.busy = b;
    return b;
  }

  async run(target, why, o) {
    let f = this.sim.fenix();
    const no = this.check(f);
    if (no) { if (no !== 'off') this.say(no); return { ok: false, reason: no }; }
    if (o && o.final) return this.runFinal(target, why);
    if (target < MIN_ALT && !(o && o.atcClimb)) { this.say('Le contrôle demande ' + target.toLocaleString('fr-FR') + ' pieds : sous le FL100, c’est à toi. Règle-le au FCU.', 'red'); return { ok: false, reason: 'bas' }; }
    if (target > MAX_ALT) return { ok: false, reason: 'haut' };
    const up = target > f.alt + 200, down = target < f.alt - 200;
    // 1) altitude du FCU, cran par cran (100 ou 1 000 ft selon le sélecteur), vérifiée à chaque fois
    const dialed = await this.dial(target, 20);
    if (dialed === 'pas') { this.say(this.stepMsg(target), 'red'); return { ok: false, reason: 'pas' }; }
    if (this.cancel) return { ok: false, reason: 'annulé' };
    f = this.sim.fenix();
    if (!f || Math.abs(f.fcuAlt - target) > 50) {
      this.say('Je n’arrive pas à régler l’altitude du FCU sur ' + fl(target) + ' : je te rends la main.', 'red');
      return { ok: false, reason: 'fcu' };
    }
    if (!up && !down) { this.say('FCU réglé sur ' + fl(target) + ' (' + why + ').'); return { ok: true, level: true }; }
    // 2) montée : bouton tiré (OP CLB) ; descente : bouton poussé (descente gérée), tiré si elle ne démarre pas
    // montée du contrôle : en mode géré (bouton poussé) pour garder les contraintes de la SID, tiré si elle ne part pas
    const managedUp = up && o && o.atcClimb;
    if (managedUp && f.managed && f.vs > 400) { this.say('Je monte au ' + fl0(target) + ' (' + why + ').'); return { ok: true }; } // déjà en montée gérée : le FCU suffit
    this.sim.step('S_FCU_ALTITUDE', up && !managedUp ? 1 : -1);
    this.say((up ? 'Je monte au ' : 'Je descends au ') + fl0(target) + ' (' + why + ').');
    const t0 = Date.now();
    let pulled = up && !managedUp;
    while (!this.cancel && Date.now() - t0 < this.opts.startMs) {
      await sleep(this.opts.wait * 2);
      f = this.sim.fenix();
      if (!f || this.check(f)) { this.say('Pilote automatique coupé : je te rends la main.', 'red'); return { ok: false, reason: 'ap' }; }
      if (up ? f.vs > 400 : f.vs < -400) return { ok: true };
      if (!pulled && Date.now() - t0 > this.opts.startMs / 2) { this.sim.step('S_FCU_ALTITUDE', 1); pulled = true; } // montée / descente sélectionnée (OP CLB / OP DES)
    }
    if (this.cancel) return { ok: false, reason: 'annulé' };
    this.say((up ? 'La montée' : 'La descente') + ' n’a pas démarré : vérifie le FCU, je te rends la main.', 'red');
    return { ok: false, reason: 'pas parti' };
  }
}

// Descente sous le FL100 vers le FAF : seulement en descente gérée (contraintes de la STAR et de l'approche du MCDU).
// Jamais de bouton tiré ici. Si le mode géré ne s'engage pas, Max remet le FCU à l'altitude actuelle et rend la main.
AutoFcu.prototype.runFinal = async function (target, why) {
  const fl0 = (a) => (a >= 10000 ? fl(a) : Math.round(a).toLocaleString('fr-FR') + ' pieds');
  let f = this.sim.fenix();
  const back = Math.round(f.alt / 100) * 100; // altitude où revenir en cas de souci
  const setFcu = async (alt) => (await this.dial(alt, 25)) === true;
  const giveBack = async (msg) => { await setFcu(back); this.say(msg + ' J’ai remis le FCU sur ' + fl0(back) + ', je te rends la main.', 'red'); return { ok: false, reason: 'final' }; };
  if (!(await setFcu(target))) { if (this.cancel) return { ok: false, reason: 'annulé' }; return giveBack('Je n’arrive pas à régler le FCU pour l’approche.'); }
  if (this.cancel) return { ok: false, reason: 'annulé' };
  this.sim.step('S_FCU_ALTITUDE', -1); // poussé : descente gérée
  const t0 = Date.now();
  while (!this.cancel && Date.now() - t0 < this.opts.startMs) {
    await sleep(this.opts.wait * 2);
    f = this.sim.fenix();
    if (!f || this.check(f)) { this.say('Pilote automatique coupé : je te rends la main.', 'red'); return { ok: false, reason: 'ap' }; }
    if (f.managed) { this.say('Je descends vers ' + fl0(target) + ' en mode géré (' + why + '), en suivant les contraintes du MCDU. Vérifie la STAR et l’approche au MCDU.'); return { ok: true }; }
  }
  if (this.cancel) return { ok: false, reason: 'annulé' };
  return giveBack('La descente gérée ne s’engage pas (STAR ou approche absente du MCDU ?).');
};

function distNm(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}

module.exports = { AutoFcu, parseAtcAltitude, parseAtcSpeed, planDescentTarget, MIN_ALT };
