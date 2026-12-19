'use strict';
// Guidage au roulage jusqu'à la porte, comme un GPS : à partir du chemin tracé (roulage donné par BeyondATC ou
// chemin calculé vers le parking), Max annonce chaque virage un peu avant (« Dans 100 mètres, tourne à gauche sur B. »),
// les pistes à traverser, puis la porte (« Ta porte A12 est dans 150 mètres, à droite. »).
const { distM } = require('./roulage');

const rad = (d) => (d * Math.PI) / 180;
function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
const delta = (from, to) => ((to - from + 540) % 360) - 180; // > 0 : à droite
const MERGE_M = 80; // raccord sans nom plus court : fait partie du virage vers le taxiway suivant

function turnWord(d) {
  const a = Math.abs(d), side = d > 0 ? 'droite' : 'gauche';
  if (a < 25) return { word: 'continue tout droit', straight: true };
  if (a < 60) return { word: 'serre légèrement à ' + side, side };
  if (a < 140) return { word: 'tourne à ' + side, side };
  return { word: 'fais un virage serré à ' + side, side };
}
const meters = (d) => Math.max(50, Math.round(d / 50) * 50) + ' mètres';

class TaxiGuide {
  // r : résultat de roulage.route / routeVia ({ path, names, park })
  constructor(r) {
    this.path = (r && r.path) || [];
    this.names = (r && r.names) || [];
    this.legs = r?.legs || [];
    this.park = r?.park || null;
    this.sceneStand = r?.sceneStand === true && Number.isFinite(this.park?.lat) && Number.isFinite(this.park?.lon);
    this.standLinked = this.sceneStand && r?.standLinked === true;
    this.accessReached = false;
    this.stopSamples = 0;
    this.runway = r?.runway || '';
    this.holding = r?.holding || '';
    this.offRoute = false;
    this.along = [0];
    for (let i = 1; i < this.path.length; i++) this.along.push(this.along[i - 1] + distM(this.path[i - 1], this.path[i]));
    this.total = this.along[this.along.length - 1] || 0;
    this.key = JSON.stringify([this.path, this.names, this.runway, this.holding, this.park, this.sceneStand, this.standLinked]);
    this.sections = this.runs();
    this.visual = this.maneuvers();
    this.man = this.visual.filter(m => !m.turn.straight || m.rwy);
    this.s = 0; this.idx = 0; this.done = false; this.started = false; this.offSince = 0; this.offSaid = 0; this.said = new Set();
  }
  pointAt(s) {
    s = Math.max(0, Math.min(this.total, s));
    let i = 1; while (i < this.along.length - 1 && this.along[i] < s) i++;
    const a = this.path[i - 1], b = this.path[i], L = this.along[i] - this.along[i - 1] || 1, k = (s - this.along[i - 1]) / L;
    return { lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k };
  }
  // tronçons du même nom regroupés ; les petits raccords sans nom rattachés au taxiway suivant
  runs() {
    const runs = [];
    this.names.forEach((n, i) => {
      const last = runs[runs.length - 1], len = this.along[i + 1] - this.along[i];
      if (last && last.name === n) { last.end = this.along[i + 1]; last.len += len; } else runs.push({ name: n, start: this.along[i], end: this.along[i + 1], len });
    });
    const out = [];
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      if (!r.name && r.len < MERGE_M && i + 1 < runs.length) { runs[i + 1].start = r.start; runs[i + 1].len += r.len; continue; }
      const last = out[out.length - 1];
      if (last && last.name === r.name) { last.end = r.end; last.len += r.len; continue; }
      out.push(r);
    }
    return out;
  }
  maneuvers() {
    const runs = this.sections, man = [];
    for (let i = 1; i < runs.length; i++) {
      const r = runs[i], at = r.start;
      const bin = bearing(this.pointAt(at - 50), this.pointAt(at)), bout = bearing(this.pointAt(at), this.pointAt(Math.min(r.end, at + 70))); // assez loin pour les raccords arrondis
      const t = turnWord(delta(bin, bout));
      const rwy = /^piste/.test(r.name);
      if (t.straight && !rwy && !r.name) continue;
      man.push({ at, point: this.pointAt(at), name: r.name, rwy, turn: t, text: rwy ? 'piste ' + r.name.replace(/^piste\s*/, '') + ' : arrête-toi avant et attends l’autorisation de traverser'
        : t.word + (r.name ? ' sur ' + r.name : ' sur la voie de service') });
    }
    return man;
  }
  // position de l'avion projetée sur le chemin (en avançant seulement, pour ne pas sauter en arrière)
  project(p) {
    let best = null;
    const from = Math.max(1, this.idx - 2), to = Math.min(this.path.length - 1, this.idx + 12);
    for (let i = from; i <= to; i++) {
      const a = this.path[i - 1], b = this.path[i];
      const kx = Math.cos(rad(a.lat)) * 111320, ky = 110540;
      const bx = (b.lon - a.lon) * kx, by = (b.lat - a.lat) * ky, px = (p.lon - a.lon) * kx, py = (p.lat - a.lat) * ky;
      const L2 = bx * bx + by * by || 1, k = Math.max(0, Math.min(1, (px * bx + py * by) / L2));
      const d = Math.hypot(px - k * bx, py - k * by);
      const s = this.along[i - 1] + k * (this.along[i] - this.along[i - 1]);
      if (!best || d < best.d) best = { d, i, s };
    }
    return best;
  }
  // t : { lat, lon, gs (kt), onGround } → phrases à dire
  update(t) {
    if (this.done || !this.path.length || !Number.isFinite(t?.lat) || !Number.isFinite(t.lon)) return [];
    const out = [];
    if (!this.runway) {
      const confirmed = this.sceneStand && t.onGround === true && Number.isFinite(t.gs) &&
        t.gs >= 0 && t.gs < 1 && distM(t, this.park) <= 15;
      this.stopSamples = confirmed ? this.stopSamples + 1 : 0;
      if (this.stopSamples >= 2) {
        this.done = true;
        this.offRoute = false;
        return ['Tu es arrivé ' + this.dest() + '.'];
      }
      // Après la dernière voie, l'avion suit le marquage à vue : l'écart de cette voie
      // n'est pas une erreur. La position du vrai poste est vérifiée indépendamment.
      if (this.accessReached) return out;
    }
    const pr = this.project(t); if (!pr) return [];
    const now = Date.now();
    if (pr.d > (this.offRoute ? 35 : 50)) {
      if (!this.offSince) this.offSince = now;
      if (now - this.offSince >= 3000) {
        this.offRoute = true;
        if (now - this.offSaid > 60000) { this.offSaid = now; out.push('Attention, tu t’écartes du chemin prévu.'); }
      }
      return out;
    }
    this.offSince = 0;
    this.offRoute = false;
    if (pr.s >= this.s - 15) { this.s = Math.max(this.s, pr.s); this.idx = pr.i; }
    const lead = Math.max(120, (t.gs || 0) * 0.514 * 12); // environ 12 s avant le virage, au moins 120 m
    if (!this.started) {
      this.started = true;
      const first = this.sections.find(run => run.end >= this.s);
      const destination = this.runway || this.standLinked ? this.dest() : 'aux environs ' + (this.park ? 'du poste ' + this.park.ref : 'du parking');
      if (first && first.name && !/^piste/.test(first.name)) out.push('Je te guide jusqu’' + destination + '. Roule sur ' + first.name + '.');
      else out.push('Je te guide jusqu’' + destination + '.');
    }
    // prochain virage pas encore annoncé
    const next = this.man.find((m) => m.at > this.s - 10 && !this.said.has(m.at));
    if (next && next.at - this.s <= lead) {
      this.said.add(next.at);
      let txt = next.at - this.s < 40 ? cap(next.text) : 'Dans ' + meters(next.at - this.s) + ', ' + next.text;
      const then = this.man.find((m) => m.at > next.at && m.at - next.at < 120 && !this.said.has(m.at));
      if (then) { this.said.add(then.at); txt += ', puis ' + then.text; }
      out.push(txt + '.');
    }
    // virages dépassés sans annonce (avion déjà plus loin) : oubliés
    for (const m of this.man) if (m.at < this.s - 30) this.said.add(m.at);
    // la porte
    const left = this.total - this.s;
    if (!this.said.has('gate') && left <= Math.max(150, lead) && left > 40) {
      this.said.add('gate');
      out.push((this.runway ? this.target() : this.standLinked ? (this.park.gate ? 'Ta porte ' : 'Ta place ') + this.park.ref + ' est' : 'La fin du tracé est') +
        ' dans ' + meters(left) + (this.runway || this.standLinked ? this.side() : '') + '.');
    }
    if (this.runway && (left <= 25 || (left < 60 && (t.gs || 0) < 2))) {
      this.done = true;
      out.push('Point d’arrêt de la piste ' + this.runway + '. Attends la clairance de la tour.');
    } else if (!this.runway && !this.standLinked && distM(t, this.path[this.path.length - 1]) <= 20) {
      this.accessReached = true;
      out.push('Fin du tracé près du poste. Suis le marquage au sol jusqu’à ta place.');
    }
    return out;
  }
  // prochaine consigne pour l'affichage (bandeau de la carte) : { text, dist, side, rwy, then, left }
  nextInfo() {
    if (!this.path.length) return null;
    if (this.offRoute) return { text: 'Hors du tracé', detail: 'Vérifie la clairance et les panneaux', offRoute: true };
    if (this.done) return { text: this.runway ? this.target() : 'Tu es arrivé ' + this.dest(), detail: this.runway ? 'Attends la clairance de la tour' : '', arrived: true };
    if (this.accessReached) return { text: 'Fin du tracé près du poste', detail: 'Suis le marquage au sol', accessReached: true };
    const m = this.visual.find(x => x.at > this.s - 7);
    let legIndex = -1, current = '';
    for (const run of this.sections) {
      if (run.start > this.s) break;
      current = run.name || '';
      if (current === this.legs[legIndex + 1]) legIndex++;
    }
    const active = legIndex >= 0 && current === this.legs[legIndex] ? legIndex : -1;
    const left = Math.max(0, Math.round(this.total - this.s));
    const r10 = d => Math.max(0, Math.round(d / 10) * 10);
    if (!m) return { text: (!this.runway && !this.standLinked ? 'Vers le poste' : this.target() + this.side()), dist: r10(left), current, active, hold: !!this.runway, gate: !this.runway, left };
    return { text: cap(m.text), dist: r10(m.at - this.s), current, active, next: m.name,
      side: m.turn.side || '', point: m.point, rwy: m.rwy, straight: !!m.turn.straight, left };
  }
  target() {
    if (this.runway) return 'Point d’arrêt ' + (this.holding && this.holding !== 'point d’arrêt' ? this.holding + ' · ' : '') + 'piste ' + this.runway;
    return this.park ? (this.park.gate ? 'Porte ' : 'Place ') + this.park.ref : 'Parking';
  }
  dest() { return this.runway ? 'au point d’arrêt de la piste ' + this.runway : this.park ? (this.park.gate ? 'à la porte ' : 'au parking ') + this.park.ref : 'au parking'; }
  // côté de la place par rapport au dernier tronçon du chemin
  side() {
    const P = this.park; if (!P || P.lat == null || this.path.length < 2) return '';
    const end = this.path[this.path.length - 1], h = bearing(this.pointAt(this.total - 40), end);
    const d = delta(h, bearing(end, P));
    return Math.abs(d) < 30 ? ', droit devant' : d > 0 ? ', sur ta droite' : ', sur ta gauche';
  }
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

module.exports = { TaxiGuide, turnWord };
