'use strict';
// Questions à Max pendant le vol : il répond avec les données du vol en cours et du plan SimBrief.
// c = { t (télémétrie), plan, ops ({ remaining, eta, next, fuelPlan }), tod ({ distNm, minutes }), phase, phaseName, now }
(function (root) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, ' ');
  const fmt = (n, d = 0) => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
  const dur = (min) => { min = Math.max(0, Math.round(min)); return min >= 60 ? Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') : min <= 1 ? (min ? '1 minute' : 'moins d’une minute') : min + ' minutes'; };
  const hhmm = (t) => new Date(t).toISOString().slice(11, 16).replace(':', 'h') + ' UTC';
  const alt = (a) => a >= 18000 ? 'niveau ' + Math.round(a / 100) : fmt(Math.round(a / 10) * 10) + ' pieds';
  const fl = (a) => 'FL' + Math.round(a / 100);
  const rwy = (ap) => ap && ap.rwy ? 'piste ' + ap.rwy : 'piste non précisée dans le plan';
  function wind(metar) {
    const m = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(metar || '');
    if (!m) return '';
    return m[1] === 'VRB' ? 'vent variable, ' + +m[2] + ' nœuds' : 'vent du ' + m[1] + ', ' + +m[2] + ' nœuds' + (m[3] ? ', rafales ' + +m[3] : '');
  }
  function qnh(metar) { const m = /\bQ(\d{4})\b/.exec(metar || '') || /\bA(\d{4})\b/.exec(metar || ''); return m ? (m[0][0] === 'Q' ? 'QNH ' + +m[1] : 'altimètre ' + m[1].slice(0, 2) + '.' + m[1].slice(2)) : ''; }
  function temp(metar) { const m = /\b(M?\d{2})\/(M?\d{2})\b/.exec(metar || ''); return m ? 'température ' + parseInt(m[1].replace('M', '-'), 10) + ' degrés' : ''; }
  function meteo(metar, icao) {
    if (!metar) return 'Je n’ai pas le METAR de ' + (icao || 'cet aéroport') + '.';
    const parts = [wind(metar), /CAVOK/.test(metar) ? 'CAVOK' : '', temp(metar), qnh(metar)].filter(Boolean);
    return 'METAR de ' + icao + ' : ' + (parts.length ? parts.join(', ') : metar) + '.';
  }

  const gc = (a, b) => { const R = 3440.1, r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lon - a.lon) * r; const h = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  const tonnes = (kg) => fmt(kg / 1000, 1) + ' t';
  // point de la route cité dans la question (« carburant à BAXOD », « on passe MTL quand ? »)
  const COMMON = new Set(['LES', 'DES', 'UNE', 'QUE', 'QUI', 'EST', 'POUR', 'AVEC', 'DANS', 'SUR', 'TOC', 'TOD', 'SID', 'STAR', 'QNH', 'TAF', 'ETA', 'ETE', 'FUEL', 'MAX', 'VENT', 'PISTE', 'METEO', 'PLAN', 'ROUTE', 'BLOC', 'TEMPS', 'NIVEAU', 'QUAND', 'COMBIEN', 'QUEL', 'QUELLE', 'RESTE', 'PREVU', 'ALTITUDE', 'VITESSE', 'POINT', 'ARRIVEE', 'DEPART', 'CARBURANT']);
  function pointIn(q, plan) {
    const pts = (plan && plan.route_points) || []; if (!pts.length) return null;
    const apts = new Set([plan.origin && plan.origin.icao, plan.destination && plan.destination.icao, plan.alternate && plan.alternate.icao].filter(Boolean));
    const words = q.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 2 && !COMMON.has(w) && !apts.has(w));
    for (const w of words) { const p = pts.find((x) => x && x.ident && String(x.ident).toUpperCase() === w); if (p) return p; }
    if (/\btoc\b/.test(q)) return pts.find((x) => x.ident === 'TOC') || null;
    if (/\btod\b/.test(q) && /(carburant|fuel|altitude|vent|passe|heure)/.test(q)) return pts.find((x) => x.ident === 'TOD') || null;
    return null;
  }
  function pointInfo(p, c) {
    const bits = [];
    if (p.alt) bits.push('altitude prévue ' + (p.alt >= 18000 ? fl(p.alt) : fmt(p.alt) + ' pieds'));
    if (p.fuelKg != null) bits.push('carburant prévu ' + tonnes(p.fuelKg));
    if (p.windKt != null && p.windDir != null && p.alt > 1000) bits.push('vent prévu ' + String(Math.round(p.windDir)).padStart(3, '0') + '/' + Math.round(p.windKt) + ' nœuds');
    if (p.oat != null && p.alt > 1000) bits.push('température ' + Math.round(p.oat) + ' degrés');
    if (p.eltSec != null) bits.push('passage prévu ' + dur(p.eltSec / 60) + ' après le décollage');
    const rp = c.route && c.route.pts && c.route.pts.find((x) => x.ident === p.ident);
    const cum = rp && rp.cum != null ? rp.cum : p.cum;
    if (c.ops && cum != null && c.ops.along != null) bits.push(cum > c.ops.along ? 'encore ' + fmt(cum - c.ops.along) + ' nautiques' : 'déjà passé');
    return 'À ' + p.ident + (p.name && p.name !== p.ident ? ' (' + p.name.toLowerCase() + ')' : '') + (p.via && p.via !== 'DCT' ? ', sur ' + p.via : '') + ' : ' + (bits.join(', ') || 'pas d’info dans le plan') + '.';
  }

  // Chaque sujet : mots-clés reconnus et réponse (les sujets précis d'abord : « météo à l'arrivée » est une question météo)
  const TOPICS = [
    { id: 'pointroute', k: { test: () => false }, a: () => '' }, // remplacé par la recherche d'un point de la route (voir answer)
    { id: 'conseilarr', k: { test: (q) => !/\b(piste|runway|rwy)\b/.test(q) && /(conseill.*faire|que faire|quoi faire|faut.il faire|dois.je faire|je fais quoi|prepar|brief).*(arriv|atterri|approche|descente)|(arriv|atterri|approche|descente).*(conseill.*faire|que faire|quoi faire|je fais quoi|prepar)/.test(q) }, a: (c) => briefArr(c) },
    // « Départ » tout court (ou « briefing départ », « que me conseilles-tu pour le départ ? ») : le résumé du départ
    { id: 'briefdep', k: { test: (q) => /^(le |au |du |pour le |et le |briefing (du |de |de la |pour le )?|brief (du |de )?|infos? (du |de |pour le )?|conseils? (pour |du )?(le )?)?(depart|decollage)( stp| s il te plait)?$/.test(q.replace(/[\s?!.,…]+$/, '').trim()) ||
      (/(conseill|que faire|quoi faire|prepar|brief|resume|infos?)/.test(q) && /\b(depart|decollage)\b/.test(q) && !/\b(piste|runway|rwy|heure|quand|meteo|metar|vent|qnh|sid|carburant|fuel|taf)\b/.test(q)) }, a: (c) => briefDep(c) },
    { id: 'aide', k: /\b(aide|help|que (peux|sais)|quoi demander|questions?)\b/, a: () => 'Tu peux me demander : départ (résumé du départ), temps restant, distance, heure de décollage, heure d’atterrissage, altitude, vitesse, carburant (et le détail prévu : bloc, réserve, extra), TOD (distance, temps et heure), route, position, cap, vario, pistes, METAR et TAF, approche (ILS, RNAV, VOR), QNH, vent (à l’arrivée ou actuel), SID, STAR, dégagement, cost index, temps de vol prévu, prochain point, paliers, transition, passagers, masses ou phase. Tu peux aussi citer un point de la route, par exemple « carburant à BAXOD ».' },
    { id: 'fuelplan', k: /\b(carburant|fuel|kerosene)\b.*\b(prevu|bloc|block|plan|depart|decollage|atterrissage|arrivee|reserve|extra|contingence|delestage|trip|detail)|\b(reserve finale|carburant de reserve|bloc carburant|block fuel|contingence|extra fuel|trip fuel)\b/, a: (c) => {
      const F = c.plan && c.plan.fuel; if (!F) return 'Je n’ai pas le détail du carburant dans le plan.';
      const parts = [['au bloc', F.ramp], ['roulage', F.taxi], ['délestage du vol', F.trip], ['contingence', F.contingency], ['dégagement', F.alternate], ['réserve finale', F.reserve], ['extra', F.extra], ['prévu à l’atterrissage', F.landing]].filter((x) => x[1] != null && x[1] > 0);
      return parts.length ? 'Carburant SimBrief : ' + parts.map(([n, v]) => n + ' ' + tonnes(v)).join(', ') + '.' : 'Je n’ai pas le détail du carburant dans le plan.'; } },
    { id: 'roulage', k: { test: (q) => /\b(roulage|rouler|roule|taxi|carte|plan de l aeroport|taxiways?|chemin (jusqu|vers|pour|a prendre)|par ou (je|on) (passe|roule|va)|itineraire au sol|(vais|aller|va|rejoindre|jusqu a|vers)\b.*\b(parking|gate|porte|stand))/.test(q) && !/(carburant|fuel|kilos|tonnes)/.test(q) }, a: (c) => {
      const q = c.q;
      const m = /\b(?:parking|gate|porte|poste|stand|place)\s*(?:n(?:o|umero)?\s*)?([a-z]{0,2}\s?\d{1,3}[a-z]?)\b/.exec(q);
      const park = m ? m[1].replace(/\s+/g, '').toUpperCase() : '';
      const side = park || /(parking|gate|porte|stand|arriv|atterri|apres (l )?atterrissage)/.test(q) ? 'arr' : /(depart|decoll|piste|point d arret|alignement)/.test(q) ? 'dep' : (c.phase == null || c.phase <= 2 ? 'dep' : 'arr');
      c.result = { action: 'taxi', side, park };
      return side === 'arr' ? 'Je te montre le chemin jusqu’' + (park ? 'au parking ' + park : 'au parking') + ' sur la carte.' : 'Je te montre le chemin jusqu’à la piste de départ sur la carte.'; } },
    { id: 'route', k: /\b(route|itineraire|plan de vol|par ou|airways?|voies? aeriennes?)\b/, a: (c) => c.plan && c.plan.route ? 'Route SimBrief : ' + c.plan.origin.icao + ' ' + c.plan.route + ' ' + c.plan.destination.icao + (c.plan.distanceNm ? ', ' + fmt(c.plan.distanceNm) + ' nautiques' : '') + '.' : 'Je n’ai pas la route dans le plan.' },
    { id: 'taf', k: /\b(taf|prevision|prevue? (a|pour) l arrivee)\b/, a: (c) => !c.plan ? 'Pas de plan SimBrief.' : c.side === 'dep' ? (c.plan.tafDep ? 'TAF de ' + c.plan.origin.icao + ' : ' + c.plan.tafDep : 'Pas de TAF du départ dans le plan.') : (c.plan.tafArr ? 'TAF de ' + c.plan.destination.icao + ' : ' + c.plan.tafArr : 'Pas de TAF de l’arrivée dans le plan.') },
    { id: 'duree', k: /\b(temps de vol prevu|duree prevue|ete|temps prevu|combien de temps (dure|prend) le vol|temps bloc)\b/, a: (c) => c.plan && c.plan.eteSec ? 'Temps de vol prévu : ' + dur(c.plan.eteSec / 60) + (c.plan.blockSec ? ', temps bloc ' + dur(c.plan.blockSec / 60) : '') + '.' : 'Je n’ai pas le temps de vol prévu.' },
    { id: 'cost', k: /\b(cost index|ci)\b/, a: (c) => c.plan && (c.plan.costIndex || c.plan.cruiseProfile) ? 'Cost index ' + (c.plan.costIndex || c.plan.cruiseProfile.replace(/^CI\s*/i, '')) + '.' : 'Pas de cost index dans le plan.' },
    { id: 'ventmoyen', k: /\b(vent moyen|composante|vent (de face|arriere|en route|en croisiere))\b/, a: (c) => c.plan && c.plan.avgWindComp != null ? 'Composante de vent moyenne prévue : ' + (c.plan.avgWindComp < 0 ? fmt(-c.plan.avgWindComp) + ' nœuds de face' : fmt(c.plan.avgWindComp) + ' nœuds arrière') + '.' : 'Pas de vent moyen dans le plan.' },
    { id: 'avion', k: /\b(quel avion|immatriculation|immat|indicatif|callsign|numero de vol|type d avion)\b/, a: (c) => c.plan ? 'Vol ' + (c.plan.callsign || c.plan.flightNumber || '?') + ', ' + (c.plan.aircraft || 'avion inconnu') + (c.plan.registration ? ' immatriculé ' + c.plan.registration : '') + ', ' + c.plan.origin.icao + ' → ' + c.plan.destination.icao + '.' : 'Pas de plan SimBrief.' },
    { id: 'carburant', k: /\b(carburant|fuel|kerosene|essence|petrole|reservoir)/, a: (c) => {
      if (!c.t) return 'Je n’ai pas encore les données de l’avion.';
      let s = 'Il reste ' + fmt(c.t.fuelKg / 1000, 1) + ' tonnes à bord.';
      if (c.ops && c.ops.fuelPlan != null) { const d = c.t.fuelKg - c.ops.fuelPlan; s += ' Le plan prévoyait ' + fmt(c.ops.fuelPlan / 1000, 1) + ' tonnes ici : ' + (Math.abs(d) < 150 ? 'c’est conforme.' : (d > 0 ? fmt(d) + ' kilos de plus' : fmt(-d) + ' kilos de moins') + ' que prévu.'); }
      return s; } },
    { id: 'vario', k: /\b(vario|vertical|taux de (montee|descente)|vs|ft ?\/ ?min|pieds par minute)\b/, a: (c) => c.t ? (Math.abs(c.t.vs) < 200 ? 'On est en palier.' : (c.t.vs > 0 ? 'On monte à ' : 'On descend à ') + fmt(Math.abs(Math.round(c.t.vs / 50) * 50)) + ' pieds par minute.') : 'Je n’ai pas encore les données de l’avion.' },
    { id: 'croisiere', k: /\b(croisiere|cruise|on monte jusqu|jusqu a quel(le)? (altitude|niveau)|niveau (final|prevu|de vol prevu)|altitude (finale|prevue|max)|on croise|fl (de|prevu)|(altitude|niveau) on va)/, a: (c) => {
      if (!c.plan || !c.plan.cruiseAlt) return 'Je n’ai pas d’altitude de croisière : charge ton plan SimBrief.';
      let s = 'Altitude de croisière prévue : ' + fl(c.plan.cruiseAlt);
      if (c.plan.steps && c.plan.steps.length) s += ', puis ' + c.plan.steps.map((x) => fl(x.alt) + ' à ' + x.ident).join(', ');
      s += '.';
      if (c.t && c.phase != null && c.phase >= 3) s += ' On est à ' + alt(c.t.alt) + (c.t.vs > 300 ? ', en montée' : c.t.vs < -300 ? ', en descente' : '') + '.';
      return s; } },
    { id: 'altitude', k: /\b(altitude|niveau|hauteur|fl\d*\b|a quelle hauteur)/, a: (c) => c.t ? 'On est à ' + alt(c.t.alt) + (c.t.vs > 300 ? ', en montée' : c.t.vs < -300 ? ', en descente' : '') + '.' + (c.plan && c.plan.cruiseAlt ? ' Niveau de croisière prévu : ' + fl(c.plan.cruiseAlt) + '.' : '') : 'Je n’ai pas encore les données de l’avion.' },
    { id: 'vitesse', k: /\b(vitesse|speed|noeuds|kt|mach|vite)/, a: (c) => c.t ? 'Vitesse indiquée ' + Math.round(c.t.ias) + ' nœuds, vitesse sol ' + Math.round(c.t.gs) + ' nœuds.' : 'Je n’ai pas encore les données de l’avion.' },
    { id: 'cap', k: /\b(cap|heading|hdg|direction|on va ou)\b/, a: (c) => c.t ? 'Cap ' + String(Math.round(((c.t.hdg % 360) + 360) % 360)).padStart(3, '0') + '.' : 'Je n’ai pas encore les données de l’avion.' },
    { id: 'ventici', k: /\bvent\b.*\b(ici|actuel|maintenant|en ce moment|dehors|exterieur|a notre niveau)|\b(vent actuel|vent qu on a)\b/, a: (c) => c.t && c.t.windKt != null ? 'Vent actuel : ' + String(Math.round(c.t.windDir || 0)).padStart(3, '0') + ' degrés, ' + Math.round(c.t.windKt) + ' nœuds.' : 'Je n’ai pas le vent actuel.' },
    { id: 'position', k: /\b(ou est.on|ou on est|ou sommes|position|on est ou|survol)/, a: (c) => {
      if (!c.t) return 'Je n’ai pas encore les données de l’avion.';
      const bits = [];
      if (c.plan && c.plan.origin && c.plan.origin.lat != null) bits.push(fmt(gc(c.t, c.plan.origin)) + ' nautiques de ' + c.plan.origin.icao);
      if (c.ops && c.ops.remaining != null && c.plan) bits.push(fmt(c.ops.remaining) + ' nautiques avant ' + c.plan.destination.icao);
      return (bits.length ? 'On est à ' + bits.join(', et ') : 'Position ' + c.t.lat.toFixed(2) + ', ' + c.t.lon.toFixed(2)) + ', ' + alt(c.t.alt) + '.'; } },
    { id: 'vent', k: /\b(vent|wind)\b/, a: (c) => { const m = c.plan && (c.side === 'dep' ? c.plan.metarDep : c.plan.metarArr); const w = wind(m); return w ? (c.side === 'dep' ? 'Au départ : ' : 'À l’arrivée : ') + w + '.' : 'Je n’ai pas le vent dans le plan.'; } },
    { id: 'qnh', k: /\b(qnh|calage|altimetre|pression)/, a: (c) => { const m = c.plan && (c.side === 'dep' ? c.plan.metarDep : c.plan.metarArr); const q = qnh(m); return q ? 'À ' + (c.side === 'dep' ? c.plan.origin.icao : c.plan.destination.icao) + ' : ' + q + '.' + (c.plan.transLevel && c.side !== 'dep' ? ' Niveau de transition ' + fl(c.plan.transLevel) + '.' : '') : 'Je n’ai pas le QNH dans le plan.'; } },
    { id: 'meteo', k: /\b(meteo|metar|quel temps|temps qu il fait|ciel|temperature|pluie|nuage|orage)/, a: (c) => !c.plan ? 'Pas de METAR sans plan SimBrief.' : c.side === 'dep' ? meteo(c.plan.metarDep, c.plan.origin.icao) : c.side === 'altn' ? meteo(c.plan.metarAltn, c.plan.alternate && c.plan.alternate.icao) : meteo(c.plan.metarArr, c.plan.destination.icao) },
    { id: 'fermee', k: /\b(fermee?s?|clsd|closed|notams?|travaux)\b/, a: (c) => {
      const C = c.closed;
      if (!C) return c.plan ? 'Je regarde les NOTAM, redemande-moi dans un instant.' : 'Pour les NOTAM, charge d’abord ton plan SimBrief.';
      const q = c.q, only = mentions(q, c.plan && c.plan.alternate) || /(degagement|alternate)/.test(q) ? 'altn' : mentions(q, c.plan && c.plan.origin) || /(depart|decoll)/.test(q) ? 'dep' : mentions(q, c.plan && c.plan.destination) || /(arriv|atterri)/.test(q) ? 'arr' : null;
      const one = (x) => !x ? '' : x.list.length ? x.icao + ' : piste' + (x.list.length > 1 ? 's' : '') + ' ' + x.list.map((y) => y.rwy + (y.partial ? ' en partie ou à certaines heures' : '')).join(', ') + ' fermée' + (x.list.length > 1 ? 's' : '') : x.icao + ' : aucune piste fermée';
      const parts = (only ? [C[only]] : [C.dep, C.arr, C.altn]).filter(Boolean).map(one).filter(Boolean);
      const live = [C.dep, C.arr, C.altn].some((x) => x && x.source === 'live');
      return parts.length ? 'D’après les NOTAM ' + (live ? 'en vigueur' : 'du dossier SimBrief') + ', ' + parts.join(' ; ') + '.' : 'Je n’ai reçu aucun NOTAM.'; } },
    { id: 'approche', k: /\b(ils|rnav|rnp|vor|loc)\b|(type|quel(le)?s?|genre|sorte)( d)? ?approches?|approches? (conseill|a faire|a prendre|prevue|faire|prendre)|quelle? approche/, a: (c) => approcheAnswer(c) },
    { id: 'piste', k: /\b(piste|runway|rwy)/, a: (c) => pisteAnswer(c) },
    { id: 'sid', k: /\bsid\b/, a: (c) => c.atcSid ? 'SID donnée par le contrôle : ' + c.atcSid + '.' : c.depAdv && c.depAdv.adv && c.depAdv.adv.sid ? 'Pour la piste ' + c.depAdv.rwy + ' : ' + c.depAdv.body : c.plan && c.plan.sid ? 'SID prévue : ' + c.plan.sid + ', ' + rwy(c.plan.origin) + '.' : 'Pas de SID dans le plan.' },
    { id: 'star', k: /\bstar\b|arrivee standard/, a: (c) => c.arrAdv && c.arrAdv.adv && c.arrAdv.adv.star ? 'STAR conseillée pour la piste ' + c.arrAdv.rwy + ' : ' + c.arrAdv.adv.star.name + (c.arrAdv.adv.star.fromPlan ? ', celle de ton plan SimBrief.' : '. Ton plan SimBrief prévoyait la ' + (c.plan && c.plan.star || '?') + '.') : c.plan && c.plan.star ? 'STAR prévue : ' + c.plan.star + ', ' + rwy(c.plan.destination) + '.' : 'Pas de STAR dans le plan.' },
    { id: 'degagement', k: /\b(degagement|alternate|altn|deroutement)/, a: (c) => c.plan && c.plan.alternate && c.plan.alternate.icao ? 'Dégagement prévu : ' + c.plan.alternate.icao + (c.plan.alternate.name ? ', ' + c.plan.alternate.name : '') + (c.plan.alternate.rwy ? ', piste ' + c.plan.alternate.rwy : '') + '.' : 'Pas de dégagement dans le plan.' },
    { id: 'point', k: /\b(prochain point|waypoint|prochain fix|point suivant|balise)/, a: (c) => c.ops && c.ops.next ? 'Prochain point : ' + c.ops.next.ident + (c.ops.next.cum != null && c.ops.along != null ? ', dans ' + fmt(Math.max(0, c.ops.next.cum - c.ops.along)) + ' nautiques' : '') + '.' : 'Je n’ai pas le prochain point sans plan SimBrief.' },
    { id: 'palier', k: /\b(pall?i?e[rsz]{0,2}|pall?ier|step ?climbs?|step|monter plus haut|remonter)\b/, a: (c) => c.plan && c.plan.steps && c.plan.steps.length ? 'Paliers prévus par SimBrief : ' + c.plan.steps.map((s) => fl(s.alt) + ' à ' + s.ident).join(', ') + '.' : 'Pas de palier prévu dans le plan.' },
    { id: 'transition', k: /\btransition\b/, a: (c) => !c.plan ? 'Pas de plan SimBrief.' : [c.plan.transAlt ? 'altitude de transition au départ ' + fmt(c.plan.transAlt) + ' pieds' : '', c.plan.transLevel ? 'niveau de transition à l’arrivée ' + fl(c.plan.transLevel) : ''].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()) + '.' || 'Pas d’info de transition dans le plan.' },
    { id: 'tod', k: /\b(tod|t o d|top of descent|top de descente|debut de (la )?descente|descen(d|te)|on descend quand)/, a: (c) => {
      if (c.phase != null && c.phase >= 5) return 'Le TOD est passé, on est en descente.';
      if (c.tod && c.tod.passed) return 'Le TOD est passé : commence la descente maintenant.';
      if (c.tod && c.tod.distNm != null) {
        if (c.tod.distNm <= 3) return 'On est au TOD : commence la descente maintenant.';
        const m = c.tod.minutes;
        return 'TOD dans ' + fmt(c.tod.distNm) + ' nautiques' + (m != null ? ', soit environ ' + dur(m) + ', vers ' + hhmm(c.now + m * 60000) : '') + '.';
      }
      if (c.phase != null && c.phase < 3) return 'Je calcule le TOD dès qu’on est en montée.';
      return c.plan ? 'Je calcule le TOD une fois en vol.' : 'Pour le TOD, il me faut un plan SimBrief chargé (je dois connaître l’arrivée).'; } },
    { id: 'heuredep', k: /(a quelle heure|quelle heure|heure|quand|horaire).*(decoll|depart|partir|\bpart\b|off ?block|repousse|push)|(decoll|depart|partir|\bpart\b|off ?block|repousse).*(heure|horaire|quand)/, a: (c) => departTime(c) },
    { id: 'eta', k: /\b(arrive|arrivee prevue|eta|heure d arrivee|quand.*(arriv|atterri|pose)|(heure|horaire).*(atterri|arriv|pose|on ?block)|(atterri|arriv|pose).*(heure|horaire))/, a: (c) => arriveTime(c) },
    { id: 'temps', k: /\b(combien de temps|temps restant|reste.*(temps|minutes|heure)|encore long|duree)/, a: (c) => c.ops && c.ops.eta ? 'Il reste environ ' + dur((c.ops.eta - c.now) / 60000) + ' de vol, arrivée vers ' + hhmm(c.ops.eta) + '.' : 'Je n’ai pas encore le temps restant : il faut un plan SimBrief et être en vol.' },
    { id: 'distance', k: /\b(distance|combien de (miles|nautiques|nm|km)|loin|nautique)/, a: (c) => c.ops && c.ops.remaining != null ? 'Il reste ' + fmt(c.ops.remaining) + ' nautiques jusqu’à ' + (c.plan ? c.plan.destination.icao : 'l’arrivée') + '.' : 'Je n’ai pas la distance restante sans plan SimBrief.' },
    { id: 'phase', k: /\b(phase|ou (en )?(est|sommes)|on en est|statut)/, a: (c) => c.phaseName ? 'Phase actuelle : ' + c.phaseName.toLowerCase() + (c.ops && c.ops.remaining != null ? ', ' + fmt(c.ops.remaining) + ' nautiques avant l’arrivée' : '') + '.' : 'Aucun vol en cours.' },
    { id: 'heure', k: /\b(quelle heure|heure (utc|zulu)|heure est)/, a: (c) => 'Il est ' + hhmm(c.now) + '.' },
    { id: 'passagers', k: /\b(passagers?|pax|cabine)/, a: (c) => c.plan && c.plan.pax ? c.plan.pax + ' passagers à bord selon le plan.' : 'Je n’ai pas le nombre de passagers dans le plan.' },
    { id: 'masse', k: /\b(masse|poids|zfw|tow)/, a: (c) => c.plan && (c.plan.zfwKg || c.plan.towKg) ? [c.plan.zfwKg ? 'masse sans carburant ' + fmt(c.plan.zfwKg / 1000, 1) + ' tonnes' : '', c.plan.towKg ? 'masse au décollage ' + fmt(c.plan.towKg / 1000, 1) + ' tonnes' : ''].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()) + '.' : 'Je n’ai pas les masses dans le plan.' },
    { id: 'merci', k: /\b(merci|super|top|parfait|bien joue)/, a: () => 'Avec plaisir, commandant !' },
    { id: 'bonjour', k: /^(salut|bonjour|hello|coucou|yo)\b/, a: () => 'Salut commandant ! Pose-moi une question sur le vol, ou demande « aide ».' }
  ];

  // Aéroport visé par la question : départ, arrivée (par défaut) ou dégagement — par son code OACI, sa ville ou les mots « départ » / « dégagement »
  function mentions(q, ap) {
    if (!ap) return false;
    if (ap.icao && new RegExp('\\b' + ap.icao.toLowerCase() + '\\b').test(q)) return true;
    return norm(ap.name || '').split(/[^a-z]+/).filter((w) => w.length >= 5 && !/^(international|airport|aeroport|charles|gaulle|regional)$/.test(w)).some((w) => q.includes(w) || (w.length >= 6 && q.split(/[^a-z]+/).some((x) => x.length >= 6 && x.slice(0, 6) === w.slice(0, 6)))); // « Barcelone » = « Barcelona »
  }
  function sideOf(q, plan, phase) {
    if (plan) {
      if (mentions(q, plan.origin)) return 'dep';
      if (mentions(q, plan.alternate)) return 'altn';
      if (mentions(q, plan.destination)) return 'arr';
    }
    if (/(depart|decoll)/.test(q)) return 'dep';
    if (/(degagement|alternate|altn|deroutement)/.test(q)) return 'altn';
    if (/(arriv|atterri|destination)/.test(q)) return 'arr';
    // sans précision : au sol avant le décollage, l'aéroport de départ ; ensuite, celui d'arrivée
    return phase == null || phase <= 2 ? 'dep' : 'arr';
  }
  // Horaires du vol : vol pris dans le Planning du jour (c.vol) sinon horaires du plan SimBrief
  const rel = (ms, now) => { const m = Math.round((ms - now) / 60000); return m > 0 ? 'dans ' + dur(m) : m < 0 ? 'il y a ' + dur(-m) : 'maintenant'; };
  function sched(c) {
    const p = c.plan || {}, v = c.vol || null;
    const same = v && (!c.plan || !p.origin || !p.destination || (v.from === p.origin.icao && v.to === p.destination.icao));
    const out = (same && v.depEst) || p.schedOut || null;
    const inb = (same && v.arrEst) || p.schedIn || null;
    const taxiOut = (p.taxiOutSec ? p.taxiOutSec * 1000 : 15 * 60000), taxiIn = (p.taxiInSec ? p.taxiInSec * 1000 : 8 * 60000);
    const off = !same && p.schedOff ? p.schedOff : out ? out + taxiOut : null;
    const on = !same && p.schedOn ? p.schedOn : inb ? inb - taxiIn : null;
    return { out, off, on, inb, taxiIn, num: same ? v.number : (p.callsign || ''), prog: !!same };
  }
  function departTime(c) {
    const h = sched(c);
    if (!h.out && !h.off) return 'Je n’ai pas d’horaire de départ : prends un vol dans le Planning du jour ou charge ton plan SimBrief.';
    if (c.phase != null && c.phase >= 3) return 'On est déjà en vol. Le décollage était prévu vers ' + hhmm(h.off) + '.';
    let s = h.out ? (h.num ? 'Pour le ' + h.num + ', d' : 'D') + 'épart du parking prévu à ' + hhmm(h.out) + ' (' + rel(h.out, c.now) + '), décollage vers ' + hhmm(h.off) + '.' : 'Décollage prévu vers ' + hhmm(h.off) + ' (' + rel(h.off, c.now) + ').';
    if (h.out && c.now > h.out + 60000 && (c.phase == null || c.phase < 1)) s += ' Tu es en retard de ' + dur((c.now - h.out) / 60000) + ' sur l’horaire' + (h.prog ? ' : pour être à l’heure, il faut arriver au parking au plus 15 minutes après l’horaire.' : '.');
    return s;
  }
  function arriveTime(c) {
    const h = sched(c);
    const live = c.ops && c.ops.eta && c.phase != null && c.phase >= 2 && c.phase < 8;
    const parts = [];
    if (live) parts.push('D’après notre vitesse, on se pose vers ' + hhmm(c.ops.eta) + ', dans ' + dur((c.ops.eta - c.now) / 60000) + '.');
    if (h.on && h.inb) parts.push((live ? 'À l’horaire : a' : (h.num ? 'Pour le ' + h.num + ', a' : 'A')) + 'tterrissage prévu vers ' + hhmm(h.on) + ', arrivée au parking à ' + hhmm(h.inb) + '.');
    if (live && h.inb) {
      const late = Math.round((c.ops.eta + h.taxiIn - h.inb) / 60000);
      parts.push(late <= 0 ? 'On est dans les temps' + (late < -2 ? ', avec ' + dur(-late) + ' d’avance' : '') + '.' : late <= 15 ? 'Environ ' + dur(late) + ' de retard au parking, mais on reste à l’heure (15 minutes de marge).' : 'Environ ' + dur(late) + ' de retard au parking : on ne sera pas à l’heure.');
    }
    return parts.length ? parts.join(' ') : 'Je n’ai pas d’horaire d’arrivée : prends un vol dans le Planning du jour ou charge ton plan SimBrief. En vol, je calcule l’heure d’arrivée avec ta vitesse.';
  }
  // Piste conseillée : pistes en service (trafic réel, NOTAM, vent) comparées au plan SimBrief.
  // Sans précision, avant le décollage on parle du départ, après de l'arrivée.
  function pisteSide(c) {
    const q = c.q;
    if (/(depart|decoll|on part|partir|alignement|aligner)/.test(q) || mentions(q, c.plan && c.plan.origin)) return 'dep';
    if (/(arriv|atterri|approche|poser|se pose)/.test(q) || mentions(q, c.plan && c.plan.destination)) return 'arr';
    return c.phase == null || c.phase <= 2 ? 'dep' : 'arr';
  }
  // « Que me conseilles-tu pour l'arrivée ? » : ce qu'il faut préparer, dans l'ordre
  function briefArr(c) {
    const p = c.plan; if (!p || !p.destination) return 'Charge d’abord ton plan SimBrief, je te prépare l’arrivée ensuite.';
    const d = c.pistes && c.pistes.arr;
    const r = (c.arrChoice || (d && d.rwy) || p.destination.rwy || '').toUpperCase();
    const A = c.arrAdv && c.arrAdv.rwy === r && c.arrAdv.adv ? c.arrAdv.adv : null;
    const q = /\bQ(\d{4})\b/.exec(p.metarArr || '');
    const star = A && A.star ? A.star.name : p.star;
    const qnh = (A && A.qnh) || (q ? +q[1] : null);
    // court, comme le demande la direction : piste, approche, STAR, QNH
    const out = [];
    if (r) out.push('Je te conseille la piste ' + r);
    if (A && A.approach) out.push('approche ' + A.approach.kind + ' conseillée');
    if (star) out.push('STAR ' + star);
    if (qnh) out.push('QNH ' + qnh);
    return out.length ? out.join(', ') + '.' : 'Je n’ai pas encore les infos de l’arrivée.';
  }
  // « Départ » : piste et SID, horaire, vent et QNH du départ, en une phrase courte
  function briefDep(c) {
    const p = c.plan;
    if (!p || !p.origin) return 'Charge d’abord ton plan SimBrief, je te prépare le départ ensuite.';
    const cd = Object.assign({}, c, { q: 'piste de depart' });
    const parts = [pisteAnswer(cd)];
    if (c.phase == null || c.phase < 3) { const h = departTime(c); if (!/^Je n’ai pas d’horaire/.test(h)) parts.push(h); }
    const m = p.metarDep, w = wind(m), qn = qnh(m);
    if (w || qn) parts.push('À ' + p.origin.icao + ' : ' + [w, qn].filter(Boolean).join(', ') + '.');
    return parts.join(' ');
  }
  // Approche conseillée à l'arrivée (calculée par le tracker avec les données du simulateur)
  function approcheAnswer(c) {
    const A = c.arrAdv;
    if (A && A.text) return A.text;
    if (!c.plan) return 'Pour te conseiller une approche, charge d’abord ton plan SimBrief.';
    return 'Je n’ai pas encore les approches de ' + c.plan.destination.icao + ' : il me faut le simulateur lancé. ' + (c.plan.star ? 'Ton plan SimBrief prévoit la STAR ' + c.plan.star + '.' : '');
  }
  // Départ : SID et QNH (calculés par le tracker), sinon la SID du plan SimBrief
  function depExtra(c, r) {
    const A = c.depAdv;
    if (c.atcSid) return ' SID donnée par le contrôle : ' + c.atcSid + '.' + (A && A.adv && A.adv.qnh ? ' QNH ' + A.adv.qnh + '.' : '');
    if (A && A.rwy === String(r || '').toUpperCase() && A.body) return ' ' + A.body;
    return c.plan && c.plan.sid && c.plan.origin && String(c.plan.origin.rwy || '').toUpperCase() === String(r || '').toUpperCase() ? ' SID de ton plan SimBrief : ' + c.plan.sid + '.' : '';
  }
  function pisteAnswer(c) {
    const side = pisteSide(c);
    const ap = c.plan ? (side === 'dep' ? c.plan.origin : c.plan.destination) : null;
    const d = c.pistes && c.pistes[side];
    const verb = side === 'dep' ? 'pour décoller de ' : 'pour atterrir à ';
    if (side === 'dep' && c.atcDeparture?.rwy) {
      const a = c.atcDeparture;
      const sid = a.sid ? ' Départ ' + a.sid + '.' : '';
      return 'Le contrôle a donné la piste ' + a.rwy + ' ' + verb + ((ap && ap.icao) || '') + '.' + sid;
    }
    if (side === 'arr' && c.atcArrival?.rwy) {
      const a = c.atcArrival, airport = (ap && ap.icao) || '';
      const state = a.status === 'landing' ? 'Autorisation d’atterrir piste ' : a.status === 'approach' ?
        'Approche autorisée piste ' : 'Le contrôle annonce la piste ';
      return state + a.rwy + ' à ' + airport + '.' + (a.star ? ' STAR ' + a.star + '.' : '');
    }
    if (side === 'arr' && c.arrChoice) return 'Tu as choisi la piste ' + c.arrChoice + ' ' + verb + ((ap && ap.icao) || '') + '.' + (d && d.rwy && d.rwy !== c.arrChoice ? ' La piste en service est la ' + d.rwy + '.' : '') + (c.arrAdv && c.arrAdv.rwy === c.arrChoice.toUpperCase() && c.arrAdv.body ? ' ' + c.arrAdv.body : '');
    if (d && d.rwy) {
      const why = d.source === 'trafic' ? ' : c’est la piste en service d’après le trafic réel' : d.source === 'vent' ? ' : c’est la plus face au vent' : d.source === 'sens' && d.detail ? ' (' + d.detail + ')' : '';
      let s = 'Je te conseille la piste ' + d.rwy + ' ' + verb + (d.icao || (ap && ap.icao) || '') + why + '.';
      if (d.planClosed) s += ' Attention : la ' + d.planRwy + ' de ton plan SimBrief est fermée par NOTAM.';
      else if (d.reversed) s += ' Attention : ton plan SimBrief prévoit la ' + d.planRwy + ', dans l’autre sens. Refais le plan ou change la piste dans le FMS.';
      else if (d.differs) s += ' Ton plan prévoit la ' + d.planRwy + ', parallèle : vérifie avec l’ATIS.';
      else if (d.planRwy && d.planRwy === d.rwy) s += ' C’est aussi celle de ton plan SimBrief.';
      if (side === 'arr' && c.arrAdv && c.arrAdv.rwy === String(d.rwy).toUpperCase() && c.arrAdv.body) s += ' ' + c.arrAdv.body;
      else if (side === 'dep') s += depExtra(c, d.rwy);
      return s;
    }
    if (d && d.say) return d.say;
    if (!c.plan) return 'Pour te conseiller une piste, charge d’abord ton plan SimBrief.';
    return ap && ap.rwy ? 'Je n’ai pas encore les pistes en service à ' + ap.icao + '. Ton plan SimBrief prévoit la piste ' + ap.rwy + ' ' + verb + ap.icao + '.' + (side === 'dep' ? depExtra(c, ap.rwy) : '') : 'Je n’ai pas la piste ' + (side === 'dep' ? 'de départ' : 'd’arrivée') + ' : ni pistes en service, ni piste dans le plan SimBrief.';
  }
  function answer(question, ctx) {
    const q = norm(question).trim();
    if (!q) return { id: 'vide', text: 'Pose-moi une question sur le vol, par exemple « combien de temps reste-t-il ? ».' };
    const c = Object.assign({ now: Date.now() }, ctx || {}, { q });
    c.side = sideOf(q, c.plan, c.phase);
    // aéroport cité qui n'est ni le départ, ni l'arrivée, ni le dégagement
    const COMMON = /^(dans|pour|avec|sous|vers|mais|donc|elle|nous|vous|sont|tout|plus|quel|fait|faut|peux|veux|vais|cest|leur|bien|tres|deja|ciel|vent|pres|loin|haut|long|lent|vite|pile|gros|meme|aussi|ceux|cela|ceci|elle|iles|lors|onze|deux|sept|neuf|cinq|zero|mode|pist|temp|taxi|gate|stop)$/;
    const other = (q.match(/\b[a-z]{4}\b/g) || []).filter((w) => !COMMON.test(w)).map((w) => [null, w])[0] || null;
    if (c.plan && other && /(meteo|metar|vent|qnh|taf|piste|temps)/.test(q) && c.side === 'arr' && !mentions(q, c.plan.destination) && /^[a-z]{2}[a-z]{2}$/.test(other[1]) && /^(lf|le|lg|li|lp|ls|ed|eg|eb|eh|ek|en|es|ep|lk|lo|lh|lr|lz|ld|ly|lt|ll|gm|dt|da|k[a-z]|c[a-z]|t[a-z]|so|sb|fm|om|ot|ol|rj|zb|vh|wi|ys|ny|fa|ha|hk|ue|uu|ul)/.test(other[1]) && ![c.plan.origin, c.plan.destination, c.plan.alternate].some((a) => a && a.icao && a.icao.toLowerCase() === other[1])) {
      return { id: 'autre', text: 'Je n’ai que les METAR de ton plan : départ ' + c.plan.origin.icao + ', arrivée ' + c.plan.destination.icao + (c.plan.alternate && c.plan.alternate.icao ? ', dégagement ' + c.plan.alternate.icao : '') + '. ' + other[1].toUpperCase() + ' n’y est pas.' };
    }
    // un point de la route est cité : Max lit la ligne du navlog SimBrief
    const pt = pointIn(question, c.plan);
    if (pt) return { id: 'pointroute', text: pointInfo(pt, c) };
    for (const t of TOPICS) {
      if (t.k.test(q)) { let text; try { text = t.a(c); } catch (e) { text = 'Je n’ai pas cette information pour le moment.'; } return Object.assign({ id: t.id, text }, c.result || {}); }
    }
    return { id: 'inconnu', text: 'Je n’ai pas compris. Demande-moi par exemple : temps avant le TOD, temps restant, carburant, METAR à l’arrivée, piste ou prochain point. Dis « aide » pour tout voir.' };
  }
  // Phrase dictée au micro → texte que Max comprend : alphabet aéronautique (Lima Fox Papa Golf → LFPG),
  // mots mal entendus, et phrases que la reconnaissance invente parfois sur un silence.
  const NATO = { alpha: 'A', alfa: 'A', bravo: 'B', charlie: 'C', delta: 'D', echo: 'E', fox: 'F', foxtrot: 'F', golf: 'G', hotel: 'H', india: 'I', juliet: 'J', juliett: 'J', kilo: 'K', lima: 'L', mike: 'M', november: 'N', oscar: 'O', papa: 'P', quebec: 'Q', romeo: 'R', sierra: 'S', tango: 'T', uniform: 'U', victor: 'V', whisky: 'W', whiskey: 'W', xray: 'X', yankee: 'Y', zulu: 'Z' };
  function fromSpeech(text) {
    let s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s || /sous-titr|amara\.org|merci d.avoir regard|abonnez-vous/i.test(s)) return '';
    s = s.replace(/\bm[ée]t[ée]?[iy]?o\b/gi, 'météo');
    s = s.replace(/x-ray/gi, 'xray');
    // mots d'aviation souvent mal entendus par la reconnaissance vocale
    s = s.replace(/\b(?:co[sz]{1,2}t?e?s?|coast|costa|code|cause|caus|kost|cos)\s*(?:-\s*)?(?:in\s*)?(?:dex|index|indexe|indice|standard|d[ée]x)\b/gi, 'cost index')
      .replace(/\bcostindex\b/gi, 'cost index')
      .replace(/\b(?:t\.?\s?o\.?\s?d\.?|todd|taud|taude|toad|tode|t[ôo]de?|t[ée]\s?o\s?d[ée])\b/gi, 'TOD')
      .replace(/\b(?:q\.?\s?n\.?\s?h\.?|cu[ée]\s?n\s?ache|k[uy]\s?n\s?ache)\b/gi, 'QNH')
      .replace(/\bm[ée]tar(?:d|re)?\b/gi, 'METAR')
      .replace(/\b(?:e\.?\s?t\.?\s?a\.?)\b/gi, 'ETA')
      // « départ » entendu « des parts », « de part », « deux parts »
      .replace(/^((?:le|au|du|pour le|briefing|briefing du|infos?)\s+)?(?:des|de|deux|d)\s*[’']?\s*parts?([.!?…]*)$/i, (m0, pre, end) => (pre || '') + 'départ' + (end || ''))
      .replace(/\bd[ée]parts\b/gi, 'départ');
    const words = s.split(' ');
    const out = [];
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const letters = run.every((r) => /^[A-Z]$/.test(r));
      if (letters && run.length === 4) out.push(run.join('')); else out.push(...run);
      run = [];
    };
    for (const w of words) {
      const bare = w.replace(/[.,;:!?…]+$/, '');
      const key = bare.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (NATO[key]) { run.push(NATO[key]); continue; }
      if (/^[A-Za-z]$/.test(bare) && (run.length || /^[A-Z]$/.test(bare))) { run.push(bare.toUpperCase()); continue; }
      if (/^\d{1,2}$/.test(bare) && run.length && /^[A-Z]$/.test(run[run.length - 1])) { run[run.length - 1] += bare; continue; }
      flush();
      out.push(w);
    }
    flush();
    return out.join(' ').replace(/[.!…]+$/, '').trim();
  }
  const api = { answer, TOPICS, norm, fromSpeech };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.AskMax = api;
})(typeof window !== 'undefined' ? window : this);
