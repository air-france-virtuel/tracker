'use strict';
// Moteur du vol : détecte les 9 phases, le taux d'atterrissage, le TOD
// et les alertes de Max à partir des données du simulateur.
// Fichier sans dépendance à Electron pour pouvoir être testé seul.

const { distanceNm } = require('./geo');

const PHASES = ['Boarding', 'Roulage', 'Décollage', 'Montée', 'Croisière', 'Descente', 'Approche', 'Atterrissage', 'Parking'];
const P = { BOARDING: 0, TAXI: 1, TAKEOFF: 2, CLIMB: 3, CRUISE: 4, DESCENT: 5, APPROACH: 6, LANDING: 7, PARKING: 8 };

class FlightEngine {
  constructor(opts = {}) {
    this.plan = opts.plan || null; // plan SimBrief simplifié (voir simbrief.js)
    this.hard1 = opts.hardLanding || 600; // ft/min
    this.hard2 = opts.veryHardLanding || 900;
    this.phase = P.BOARDING;
    this.since = {}; // minuteries de confirmation
    this.warnAt = {}; // anti-répétition des alertes
    this.flags = {};
    this.last = null;
    this.lastAirborne = null;
    this.stats = {
      startTime: null, blockOff: null, takeoff: null, landing: null, blockOn: null,
      fuelStart: null, fuelEnd: null, distanceNm: 0, maxAlt: 0, landingRate: null, landingG: null,
      bounces: 0, maxTaxiSpeed: 0, overspeed250: 0
    };
    this.todInfo = null; this.todMin = null; this.todPassed = false; this.fmsTod = null;
  }

  // Vrai si la condition reste vraie pendant `sec` secondes.
  hold(key, cond, now, sec) {
    if (!cond) { delete this.since[key]; return false; }
    if (this.since[key] == null) this.since[key] = now;
    return now - this.since[key] >= sec;
  }

  warnOnce(events, key, now, text, every = 60) {
    if (this.warnAt[key] != null && now - this.warnAt[key] < every) return;
    this.warnAt[key] = now;
    events.push({ type: 'warning', key, text });
  }

  // loin de l'arrivée pour descendre maintenant ? (faux sans destination connue)
  farFromDest(t) {
    const d = this.plan && this.plan.destination;
    if (!d || d.lat == null || t.lat == null) return false;
    return distanceNm(t.lat, t.lon, +d.lat, +d.lon) > (t.alt / 1000) * 3 + 50;
  }

  setPhase(events, p, now) {
    if (p === this.phase) return;
    const prev = this.phase;
    this.phase = p;
    this.since = {};
    events.push({ type: 'phase', phase: p, name: PHASES[p], prev, time: now });
  }

  // t : { lat, lon, alt, agl, ias, gs, vs, hdg, onGround, fuelKg, engOn, parkBrake, gearDown, tdVel }
  // now : temps en secondes (horloge du simulateur ou réelle)
  update(t, now) {
    const ev = [];
    const s = this.stats;
    if (s.startTime == null) { s.startTime = now; s.fuelStart = t.fuelKg; }
    if (this.last) {
      const d = distanceNm(this.last.lat, this.last.lon, t.lat, t.lon);
      if (d < 5) s.distanceNm += d; // ignore les sauts (téléportation, changement d'aéroport)
    }
    s.maxAlt = Math.max(s.maxAlt, t.alt || 0);
    s.fuelEnd = t.fuelKg;

    const air = !t.onGround;
    const ph = this.phase;

    // --- transitions de phase (toujours vers l'avant, sauf décollage interrompu et remise de gaz)
    if (ph === P.BOARDING) {
      if (this.hold('taxi', t.onGround && t.gs > 3, now, 3)) { s.blockOff = now; this.setPhase(ev, P.TAXI, now); }
      // Suivi démarré (ou tracker relancé) avion déjà en vol : on rejoint directement la bonne phase.
      else if (this.hold('enroute', air && t.agl > 300 && t.gs > 80, now, 5)) {
        const cruise = this.plan && this.plan.cruiseAlt ? this.plan.cruiseAlt - 600 : 18000;
        const p = t.agl < 3000 && t.vs < 300 ? P.APPROACH : t.vs < -500 ? P.DESCENT : t.vs > 500 && t.alt < cruise ? P.CLIMB : t.alt >= cruise || Math.abs(t.vs) <= 500 ? P.CRUISE : P.CLIMB;
        this.flags.joinedInFlight = true;
        ev.push({ type: 'joined', phase: p });
        this.setPhase(ev, p, now);
      }
    } else if (ph === P.TAXI) {
      if (this.hold('roll', t.onGround && t.gs > 40, now, 2)) this.setPhase(ev, P.TAKEOFF, now);
      if (air && t.agl > 50) { this.setPhase(ev, P.TAKEOFF, now); }
    } else if (ph === P.TAKEOFF) {
      if (air && s.takeoff == null) s.takeoff = now;
      if (air && t.agl > 400) this.setPhase(ev, P.CLIMB, now);
      else if (this.hold('rto', t.onGround && t.gs < 25, now, 5)) {
        ev.push({ type: 'warning', key: 'rto', text: 'Décollage interrompu. On repart au roulage.' });
        this.setPhase(ev, P.TAXI, now);
      }
    } else if (ph === P.CLIMB) {
      const target = this.plan && this.plan.cruiseAlt ? this.plan.cruiseAlt - 600 : 10000;
      if (this.hold('lvl', air && Math.abs(t.vs) < 300 && t.alt >= target, now, 30)) this.setPhase(ev, P.CRUISE, now);
      else if (this.hold('dsc', air && t.vs < -800 && t.alt > 3000, now, 30) && s.maxAlt > 6000) this.setPhase(ev, P.DESCENT, now);
    } else if (ph === P.CRUISE) {
      // vraie descente vers l'arrivée, pas un simple changement de niveau (1 000 ou 2 000 ft demandés par l'ATC) :
      // assez près de l'arrivée pour descendre (≈ 3 NM par 1 000 ft + 50 NM), ou déjà 4 000 ft sous le niveau de croisière
      if (air && Math.abs(t.vs) < 300) s.levelAlt = t.alt;
      const far = this.farFromDest(t), drop = (s.levelAlt || t.alt) - t.alt;
      if (this.hold('dsc', air && t.vs < -700 && (!far || drop >= 4000), now, 20)) this.setPhase(ev, P.DESCENT, now);
    } else if (ph === P.DESCENT) {
      if (air && t.agl < 3000) this.setPhase(ev, P.APPROACH, now);
      // stabilisé loin de l'arrivée : c'était un changement de niveau, on repasse en croisière
      else if (this.hold('relvl', air && Math.abs(t.vs) < 300 && t.alt > 10000 && this.farFromDest(t), now, 60)) { s.levelAlt = t.alt; this.setPhase(ev, P.CRUISE, now); }
    } else if (ph === P.APPROACH) {
      if (this.hold('ga', air && t.vs > 1000 && t.agl > 4000, now, 10)) {
        ev.push({ type: 'warning', key: 'ga', text: 'Remise de gaz. Je repasse en montée.' });
        this.setPhase(ev, P.CLIMB, now);
      }
    } else if (ph === P.LANDING) {
      // au parking : frein de parking serré ou moteurs coupés ; à défaut, avion immobile 3 minutes après l'atterrissage
      if (this.hold('park', t.onGround && t.gs < 1 && (t.parkBrake || !t.engOn), now, 5) || this.hold('stopped', t.onGround && t.gs < 1, now, 180)) {
        s.blockOn = now;
        this.setPhase(ev, P.PARKING, now);
      }
    }

    // --- toucher des roues (premier contact seulement, en descente ou approche)
    if (this.last && !this.last.onGround && t.onGround && (this.phase === P.APPROACH || this.phase === P.DESCENT || this.phase === P.CLIMB)) {
      const ref = this.lastAirborne || this.last;
      let rate = -Math.abs(ref.vs || 0);
      if (t.tdVel && Math.abs(t.tdVel) > 0.1) rate = -Math.abs(t.tdVel * 60); // ft/s -> ft/min
      rate = Math.round(rate);
      s.landing = now;
      s.landingRate = rate;
      const level = Math.abs(rate) > this.hard2 ? 'tres-dur' : (Math.abs(rate) > this.hard1 ? 'dur' : 'normal');
      ev.push({ type: 'landing', rate, level });
      this.setPhase(ev, P.LANDING, now);
      this.flags.touchdown = now;
    } else if (this.phase === P.LANDING && this.last && !this.last.onGround && t.onGround && this.flags.touchdown && now - this.flags.touchdown < 15) {
      s.bounces += 1;
    }

    // --- alertes de Max
    const cur = this.phase;
    if (cur === P.LANDING && t.onGround && t.gs < 25) this.flags.vacated = true;
    if (t.onGround && (cur === P.TAXI || (cur === P.LANDING && this.flags.vacated))) {
      if (t.gs < 40) s.maxTaxiSpeed = Math.max(s.maxTaxiSpeed, t.gs);
      if (this.hold('taxifast', t.gs > 30 && t.gs < 40, now, 8)) this.warnOnce(ev, 'taxi', now, 'Ralentis : tu roules à ' + Math.round(t.gs) + ' kt. Reste sous 25 kt au roulage.', 45);
    }
    if (air && t.alt < 10000 && t.agl > 1500 && t.ias > 255) {
      if (this.hold('spd250', true, now, 5)) {
        s.overspeed250 += 1;
        this.warnOnce(ev, '250', now, 'Vitesse : ' + Math.round(t.ias) + ' kt sous 10 000 ft. La limite est 250 kt.', 60);
      }
    } else delete this.since.spd250;
    if (cur === P.APPROACH && air && t.agl < 1000 && t.agl > 100 && !t.gearDown) this.warnOnce(ev, 'gear', now, 'Attention : train d’atterrissage non sorti !', 20);
    if (cur === P.APPROACH && air && t.agl < 1000 && t.agl > 200 && t.vs < -1200) this.warnOnce(ev, 'unstab', now, 'Approche non stabilisée : taux de descente de ' + Math.round(-t.vs) + ' ft/min. Remets les gaz si besoin.', 30);

    // --- TOD et paliers (nécessite un plan SimBrief ; sans point TOD dans le plan, règle des 3 pour 1)
    const plan = this.plan;
    const dst = plan && plan.destination;
    if (plan && dst && dst.lat != null && air && (cur === P.CLIMB || cur === P.CRUISE)) {
      const toDest = distanceNm(t.lat, t.lon, dst.lat, dst.lon);
      let dist, passed;
      const fms = this.fmsTod && now - this.fmsTod.at < 480 ? this.fmsTod : null; // TOD lu dans le F-PLN du Fenix (moins de 8 min)
      if (fms) {
        // TOD du Fenix : c'est celui de l'avion (STAR, piste, vents, masse du MCDU), il passe avant celui de SimBrief
        if (fms.gone) { dist = 0; passed = true; } else {
          const m = fms.minutes - (now - fms.at) / 60;
          dist = t.gs > 50 ? Math.max(0, m) * t.gs / 60 : Math.max(0, m) * 7;
          passed = m <= 0;
        }
      } else if (plan.tod && plan.tod.lat != null) {
        dist = distanceNm(t.lat, t.lon, plan.tod.lat, plan.tod.lon);
        const todToDest = distanceNm(plan.tod.lat, plan.tod.lon, dst.lat, dst.lon);
        // dépassé : on s'éloigne du point TOD après s'en être approché (route qui ne passe pas pile dessus),
        // ou on est déjà plus près de l'arrivée que lui
        this.todMin = Math.min(this.todMin ?? Infinity, dist);
        passed = (this.todMin < 20 && dist > this.todMin + 1.5) || toDest < todToDest - 2;
      } else {
        const top = Math.max(plan.cruiseAlt || 0, t.alt || 0);
        const todToDest = Math.max(0, top - (dst.elev || 0)) / 1000 * 3;
        dist = Math.max(0, toDest - todToDest);
        passed = dist <= 0;
      }
      if (passed) this.todPassed = true; // une fois passé, le TOD reste passé (plus de « TOD dans 2 min »)
      const before = !this.todPassed;
      const mins = t.gs > 50 ? (dist / t.gs) * 60 : null;
      this.todInfo = before ? { distNm: dist, minutes: mins, fms: !!fms } : { distNm: 0, minutes: 0, passed: true, fms: !!fms };
      if (before && mins != null && mins <= 10 && !this.flags.tod10) {
        this.flags.tod10 = true;
        ev.push({ type: 'tod10', distNm: dist, minutes: mins });
      }
      if ((dist <= 3 || !before) && !this.flags.todNow) {
        this.flags.todNow = true;
        this.flags.tod10 = true;
        ev.push({ type: 'todNow', distNm: dist });
      }
    }
    // Paliers de montée (SimBrief) : préparation environ 5 minutes avant, puis « monte maintenant » au point.
    // Si la route passe à côté du point, l'annonce part quand on commence à s'en éloigner.
    if (plan && plan.steps && plan.steps.length && air && (cur === P.CLIMB || cur === P.CRUISE)) {
      this.stepMin = this.stepMin || {};
      for (const st of plan.steps) {
        const k = 'step-' + st.ident;
        if (this.flags[k] || st.lat == null) continue;
        if (t.alt >= st.alt - 300) { this.flags[k] = true; continue; } // déjà au niveau du palier
        const d = distanceNm(t.lat, t.lon, st.lat, st.lon);
        const min = Math.min(this.stepMin[k] ?? Infinity, d); this.stepMin[k] = min;
        const soon = Math.max(20, t.gs > 100 ? t.gs * 5 / 60 : 0);
        if (!this.flags['stepSoon-' + st.ident] && d <= soon && d > 6) {
          this.flags['stepSoon-' + st.ident] = true;
          ev.push({ type: 'stepSoon', ident: st.ident, alt: st.alt, distNm: d, minutes: t.gs > 100 ? (d / t.gs) * 60 : null });
        }
        if (d <= 4 || (min < 25 && d > min + 2)) {
          this.flags[k] = true;
          ev.push({ type: 'step', ident: st.ident, alt: st.alt, distNm: d });
        }
      }
    }

    if (air) this.lastAirborne = t;
    this.last = t;
    return ev;
  }

  report() {
    const s = this.stats;
    const mins = (a, b) => (a != null && b != null ? Math.round((b - a) / 60) : null);
    return {
      blockMinutes: mins(s.blockOff, s.blockOn),
      flightMinutes: mins(s.takeoff, s.landing),
      distanceNm: Math.round(s.distanceNm),
      fuelUsedKg: s.fuelStart != null && s.fuelEnd != null ? Math.max(0, Math.round(s.fuelStart - s.fuelEnd)) : null,
      maxAlt: Math.round(s.maxAlt),
      landingRate: s.landingRate,
      bounces: s.bounces,
      maxTaxiSpeed: Math.round(s.maxTaxiSpeed),
      overspeed250: s.overspeed250 > 0
    };
  }
}

module.exports = { FlightEngine, PHASES, P };
