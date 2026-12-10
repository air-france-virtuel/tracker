'use strict';
// Suivi de GSX (FSDreamTeam) pendant le vol, avec n'importe quel avion : embarquement, débarquement, plein, catering,
// repoussage, passerelle / escaliers. GSX publie l'état de chaque service dans des variables « L: »
// (noms vérifiés dans Fenix2GSX) : 1 disponible, 2 indisponible, 3 contourné, 4 demandé, 5 en cours, 6 terminé, 7 en fin.
// Max annonce les étapes ; les durées et le nombre de passagers vont dans le rapport de vol.

const VARS = ['FSDT_GSX_COUATL_STARTED', 'FSDT_GSX_BOARDING_STATE', 'FSDT_GSX_DEBOARDING_STATE', 'FSDT_GSX_REFUELING_STATE', 'FSDT_GSX_CATERING_STATE',
  'FSDT_GSX_DEPARTURE_STATE', 'FSDT_GSX_PUSHBACK_STATUS', 'FSDT_GSX_NUMPASSENGERS', 'FSDT_GSX_NUMPASSENGERS_BOARDING_TOTAL',
  'FSDT_GSX_NUMPASSENGERS_DEBOARDING_TOTAL', 'FSDT_GSX_JETWAY', 'FSDT_GSX_STAIRS'];
const S = { REQUESTED: 4, ACTIVE: 5, DONE: 6, ENDING: 7 };

class GsxWatch {
  constructor() { this.reset(); }
  reset() { this.prev = null; this.next(); }
  // fin d'un vol (après le rapport) : on repart de zéro pour le suivant, sans oublier l'état actuel de GSX
  next() { this.t = {}; this.stats = { pax: null, boardingMin: null, deboardingMin: null, cateringMin: null, refuelMin: null }; this.said = new Set(); this.lastPct = 0; this.fuelPct = 0; this.cargoPct = 0; this.fuel0 = null; this.sawPush = false; this.pushEnded = false; }

  // g : { boarding, deboarding, refuel, catering, departure, pushStatus, paxTarget, paxBoarded, paxDeboarded, jetway, stairs, cargoPct, fuelKg }
  // o : { planFuel } carburant prévu (SimBrief), pour l'avancement du plein
  update(g, now, o) {
    o = o || {};
    now = now || Date.now();
    const ev = [], p = this.prev || {};
    const once = (k, e) => { if (!this.said.has(k)) { this.said.add(k); ev.push(e); } };
    const started = (n) => g[n] === S.ACTIVE && p[n] !== S.ACTIVE;
    const done = (n) => (g[n] === S.DONE || g[n] === S.ENDING) && p[n] === S.ACTIVE;
    const min = (k) => this.t[k] ? Math.max(1, Math.round((now - this.t[k]) / 60000)) : null;
    const pax = (n) => (n > 0 ? Math.round(n) : null);

    // embarquement : début, avancement (tous les 25 %), fin
    if (started('boarding')) { this.t.boarding = now; this.lastPct = 0; /* nouveau vol */ once('board-start', { type: 'gsx', key: 'boarding-start', text: 'Embarquement commencé' + (pax(g.paxTarget) ? ' : ' + pax(g.paxTarget) + ' passagers prévus.' : '.') }); }
    if (g.boarding === S.ACTIVE && pax(g.paxTarget) && pax(g.paxBoarded)) {
      const pct = Math.floor((g.paxBoarded / g.paxTarget) * 4) * 25;
      if (pct >= 25 && pct < 100 && pct > this.lastPct) { this.lastPct = pct; ev.push({ type: 'gsx', key: 'boarding-progress', quiet: true, /* au milieu : seulement dans les alertes, Max ne le dit pas (début et fin seulement) */ text: 'Embarquement : ' + pax(g.paxBoarded) + ' passagers sur ' + pax(g.paxTarget) + '.' }); }
    }
    if (done('boarding')) {
      this.stats.pax = pax(g.paxBoarded) || pax(g.paxTarget); this.stats.boardingMin = min('boarding');
      once('board-done', { type: 'gsx', key: 'boarding-done', text: 'Embarquement terminé' + (this.stats.pax ? ', ' + this.stats.pax + ' passagers à bord' : '') + (this.stats.boardingMin ? ' en ' + this.stats.boardingMin + ' minutes' : '') + '.' });
    }
    // bagages : début et fin
    if (g.cargoPct > 0 && this.t.boarding && !this.said.has('bags-done')) { // seulement pendant l'embarquement de ce vol
      if (g.cargoPct < 100) once('bags-start', { type: 'gsx', key: 'cargo-start', text: 'Chargement des bagages commencé.' });
      if (g.cargoPct >= 100) once('bags-done', { type: 'gsx', key: 'cargo-done', text: 'Bagages chargés.' });
    }
    // plein : début et fin
    const t = (kg) => (Math.round(kg / 100) / 10).toFixed(1).replace('.', ',') + ' t';
    if (started('refuel')) { this.t.refuel = now; this.fuel0 = g.fuelKg; once('fuel-start', { type: 'gsx', key: 'refuel-start', text: 'Plein en cours' + (o.planFuel ? ' : ' + t(o.planFuel) + ' prévues.' : '.') }); }
    if (done('refuel')) { this.stats.refuelMin = min('refuel'); once('fuel-done', { type: 'gsx', key: 'refuel-done', text: 'Plein terminé' + (g.fuelKg ? ' : ' + t(g.fuelKg) + ' à bord' : '') + '.' }); }
    // point avant le départ : plein, passagers et bagages terminés
    const fuelOk = this.said.has('fuel-done') || (g.refuel !== S.ACTIVE && o.planFuel && g.fuelKg >= o.planFuel * 0.97);
    const bagsOk = this.said.has('bags-done') || !(g.cargoPct > 0 && g.cargoPct < 100);
    if (this.said.has('board-done') && fuelOk && bagsOk && !this.said.has('point')) {
      once('point', { type: 'gsx', key: 'ready-point', text: 'Point avant le départ : ' + [g.fuelKg ? 'carburant ' + t(g.fuelKg) + ' à bord' : 'plein terminé', this.stats.pax ? this.stats.pax + ' passagers à bord' : 'passagers à bord', 'bagages chargés'].join(', ') + '. Tout est prêt, tu peux demander le repoussage.' });
    }
    if (started('catering')) { this.t.catering = now; once('cat-start', { type: 'gsx', key: 'catering-start', quiet: true, text: 'Catering en cours.' }); }
    if (done('catering')) { this.stats.cateringMin = min('catering'); once('cat-done', { type: 'gsx', key: 'catering-done', text: 'Catering terminé.' }); }
    // repoussage
    if (g.departure === S.REQUESTED && p.departure !== S.REQUESTED) once('push-req', { type: 'gsx', key: 'push-requested', quiet: true, text: 'Repoussage demandé.' });
    // « Repoussage en cours » seulement quand le tracteur pousse (statut 3 ou plus), pas pendant le choix de la direction dans le menu GSX
    if (g.pushStatus >= 3 && !(p.pushStatus >= 3) && g.departure === S.ACTIVE) once('push-start', { type: 'gsx', key: 'push-start', text: 'Repoussage en cours.' });
    // fin du repoussage : état « terminé » de GSX, ou tracteur qui a fini de pousser (GSX garde parfois le départ « en cours »)
    if (g.pushStatus >= 3) this.sawPush = true;
    if (done('departure') || (this.sawPush && !(g.pushStatus >= 3))) this.pushEnded = true;
    if (this.pushEnded) once('push-done', { type: 'gsx', key: 'push-done', quiet: true /* plus dit par Max */, text: 'Repoussage terminé, tracteur parti.' });
    // passerelle / escaliers
    const docked = g.jetway === S.ACTIVE || g.stairs === S.ACTIVE, wasDocked = p.jetway === S.ACTIVE || p.stairs === S.ACTIVE;
    if (docked && !wasDocked && this.prev) ev.push({ type: 'gsx', key: 'docked', quiet: true, text: g.jetway === S.ACTIVE ? 'Passerelle branchée.' : 'Escaliers en place.' });
    if (!docked && wasDocked) ev.push({ type: 'gsx', key: 'undocked', quiet: true, text: p.jetway === S.ACTIVE ? 'Passerelle retirée.' : 'Escaliers retirés.' });
    // débarquement
    if (started('deboarding')) { this.t.deboarding = now; once('deb-start', { type: 'gsx', key: 'deboarding-start', text: 'Débarquement commencé.' }); }
    if (done('deboarding')) {
      this.stats.deboardingMin = min('deboarding');
      once('deb-done', { type: 'gsx', key: 'deboarding-done', text: 'Débarquement terminé' + (pax(g.paxDeboarded) ? ', ' + pax(g.paxDeboarded) + ' passagers descendus' : '') + (this.stats.deboardingMin ? ' en ' + this.stats.deboardingMin + ' minutes' : '') + '.' });
    }
    this.prev = Object.assign({}, g);
    return ev;
  }
  // repoussage GSX en cours (pour le copilote : beacon)
  pushing(g) { return !!g && (g.pushStatus >= 3 || (!this.pushEnded && (g.departure === S.ACTIVE || g.departure === S.REQUESTED))); }
  // repoussage GSX terminé, tracteur parti (pour le copilote : feux de roulage)
  pushDone(g) { return !!g && !(g.pushStatus >= 3) && (this.pushEnded || g.departure === S.DONE || g.departure === S.ENDING); }
}

module.exports = { GsxWatch, VARS, S };
