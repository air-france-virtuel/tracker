'use strict';
// Questions à Max pendant le vol : il répond avec les données du vol en cours et du plan SimBrief.
// c = { t (télémétrie), plan, ops ({ remaining, eta, next, fuelPlan }), tod ({ distNm, minutes }), phase, phaseName, now }
(function (root) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, ' ');
  const fmt = (n, d = 0) => Number(n).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
  const dur = (min) => { min = Math.max(0, Math.round(min)); return min >= 60 ? Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') : min + ' minutes'; };
  const hhmm = (t) => new Date(t).toISOString().slice(11, 16).replace(':', 'h') + ' UTC';
  const alt = (a) => a >= 18000 ? 'niveau ' + Math.round(a / 100) : fmt(Math.round(a / 10) * 10) + ' pieds';
  const fl = (a) => 'FL' + Math.round(a / 1000) * 10;
  const rwy = (ap) => ap && ap.rwy ? 'piste ' + ap.rwy : 'piste non précisée dans le plan';
  function wind(metar) {
    const m = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(metar || '');
    if (!m) return '';
    return m[1] === 'VRB' ? 'vent variable, ' + +m[2] + ' nœuds' : 'vent du ' + m[1] + ', ' + +m[2] + ' nœuds' + (m[3] ? ', rafales ' + +m[3] : '');
  }
  function qnh(metar) { const m = /\bQ(\d{4})\b/.exec(metar || '') || /\bA(\d{4})\b/.exec(metar || ''); return m ? (m[0][0] === 'Q' ? 'QNH ' + +m[1] : 'altimètre ' + m[1].slice(0, 2) + '.' + m[1].slice(2)) : ''; }
  function temp(metar) { const m = /\b(M?\d{2})\/(M?\d{2})\b/.exec(metar || ''); return m ? 'température ' + parseInt(m[1].replace('M', '-'), 10) + ' degrés' : ''; }
  function meteo(metar, icao) {
    if (!metar) return 'Je n’ai pas la météo de ' + (icao || 'cet aéroport') + ' dans le plan.';
    const parts = [wind(metar), /CAVOK/.test(metar) ? 'CAVOK' : '', temp(metar), qnh(metar)].filter(Boolean);
    return 'Météo à ' + icao + ' : ' + (parts.length ? parts.join(', ') : metar) + '.';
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
    { id: 'aide', k: /\b(aide|help|que (peux|sais)|quoi demander|questions?)\b/, a: () => 'Tu peux me demander : temps restant, distance, heure d’arrivée, altitude, vitesse, carburant (et le détail prévu : bloc, réserve, extra), TOD (distance, temps et heure), route, position, cap, vario, pistes, météo et TAF, QNH, vent (à l’arrivée ou actuel), SID, STAR, dégagement, cost index, temps de vol prévu, prochain point, paliers, transition, passagers, masses ou phase. Tu peux aussi citer un point de la route, par exemple « carburant à BAXOD ».' },
    { id: 'fuelplan', k: /\b(carburant|fuel|kerosene)\b.*\b(prevu|bloc|block|plan|depart|decollage|atterrissage|arrivee|reserve|extra|contingence|delestage|trip|detail)|\b(reserve finale|carburant de reserve|bloc carburant|block fuel|contingence|extra fuel|trip fuel)\b/, a: (c) => {
      const F = c.plan && c.plan.fuel; if (!F) return 'Je n’ai pas le détail du carburant dans le plan.';
      const parts = [['au bloc', F.ramp], ['roulage', F.taxi], ['délestage du vol', F.trip], ['contingence', F.contingency], ['dégagement', F.alternate], ['réserve finale', F.reserve], ['extra', F.extra], ['prévu à l’atterrissage', F.landing]].filter((x) => x[1] != null && x[1] > 0);
      return parts.length ? 'Carburant SimBrief : ' + parts.map(([n, v]) => n + ' ' + tonnes(v)).join(', ') + '.' : 'Je n’ai pas le détail du carburant dans le plan.'; } },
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
    { id: 'croisiere', k: /\b(croisi?e?res?|croisier|cruise|cruising|fl de croisiere|niveau (de vol )?prevu|altitude prevue|monte a quel (niveau|altitude)|on monte jusqu|monter jusqu|a quelle (altitude|niveau) on (va )?(voler|monter|etre)|quel niveau (de vol|on vole|on va)|plafond prevu)/, a: (c) => {
      const pts = (c.plan && c.plan.route_points) || [];
      const ca = c.plan ? (c.plan.cruiseAlt || pts.reduce((m, p) => Math.max(m, p.alt || 0), 0)) : 0;
      if (!ca) return c.plan ? 'Le plan SimBrief ne donne pas de niveau de croisière.' : 'Je n’ai pas de plan SimBrief chargé, donc pas de niveau de croisière prévu.';
      let txt = 'Niveau de croisière prévu : ' + fl(ca) + ', soit ' + fmt(Math.round(ca / 100) * 100) + ' pieds.';
      if (c.plan.steps && c.plan.steps.length) txt += ' Palier' + (c.plan.steps.length > 1 ? 's' : '') + ' ensuite : ' + c.plan.steps.map((s) => fl(s.alt) + ' à ' + s.ident).join(', ') + '.';
      if (c.t && c.t.alt > 1500) txt += ' On est actuellement ' + (c.t.alt >= 18000 ? 'au ' : 'à ') + alt(c.t.alt) + (c.t.vs > 300 ? ', en montée' : c.t.vs < -300 ? ', en descente' : '') + '.';
      return txt;
    } },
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
    { id: 'qnh', k: /\b(qnh|calage|altimetre|pression)/, a: (c) => { const m = c.plan && (c.side === 'dep' ? c.plan.metarDep : c.plan.metarArr); const q = qnh(m); return q ? (c.side === 'dep' ? 'Au départ : ' : 'À ' + (c.plan.destination.icao) + ' : ') + q + '.' + (c.plan.transLevel && c.side !== 'dep' ? ' Niveau de transition ' + fl(c.plan.transLevel) + '.' : '') : 'Je n’ai pas le QNH dans le plan.'; } },
    { id: 'meteo', k: /\b(meteo|metar|quel temps|temps qu il fait|ciel|temperature|pluie|nuage|orage)/, a: (c) => !c.plan ? 'Pas de météo sans plan SimBrief.' : c.side === 'dep' ? meteo(c.plan.metarDep, c.plan.origin.icao) : c.side === 'altn' ? meteo(c.plan.metarAltn, c.plan.alternate && c.plan.alternate.icao) : meteo(c.plan.metarArr, c.plan.destination.icao) },
    { id: 'gate', k: /\b(gate|gates|parking|stand|poste de stationnement|ou (je )?(me )?gare|ou (on )?se gare|ou stationner|ou me garer|terminal)\b/, a: (c) => {
      const g = c.pistes && c.pistes.gates; const icao = c.plan && c.plan.destination ? c.plan.destination.icao : '';
      if (g && g.ok) {
        const list = g.gates.length > 1 ? g.gates.slice(0, -1).join(', ') + ' ou ' + g.gates[g.gates.length - 1] : g.gates[0];
        return (g.company ? 'À ' + icao + ', je te conseille ' + (g.gates.length > 1 ? 'un des postes Air France' : 'le poste Air France') + ' adaptés à ton avion : ' : 'Je n’ai pas trouvé de poste réservé à Air France à ' + icao + ' dans la scène. Postes libres d’accès à la bonne taille : ') + list + '. Prends celui qui est libre.';
      }
      if (!c.plan) return 'Charge d’abord ton plan SimBrief : je te dirai à quel gate aller à l’arrivée.';
      if (g && g.error && /simulateur|connect/.test(g.error)) return 'Lance le simulateur : je lis les postes de stationnement de ' + icao + ' dans sa scène pour te conseiller un gate Air France.';
      return 'Je n’ai pas trouvé de gate adapté à ton avion à ' + icao + ' dans la scène du simulateur. Regarde la carte de l’aéroport ou demande au sol.';
    } },
    { id: 'piste', k: /\b(piste|runway|rwy)/, a: (c) => {
      // conseil de piste : celle en service (NOTAM + trafic réel + vent), sinon celle du plan SimBrief
      const side = c.side === 'dep' ? 'dep' : 'arr';
      const ap = c.plan ? (side === 'dep' ? c.plan.origin : c.plan.destination) : null;
      const d = c.pistes && c.pistes[side];
      const verb = side === 'dep' ? 'pour décoller de ' : 'pour atterrir à ';
      if (d && d.rwy) {
        const why = d.source === 'trafic' ? 'c’est la piste en service, vue sur le trafic réel' : d.source === 'sens' ? 'c’est la piste en service' + (d.detail ? ' (' + d.detail + ')' : '') : d.source === 'vent' ? 'c’est la plus face au vent' : 'c’est la piste en service';
        let t = 'Je te conseille la ' + d.rwy + ' ' + verb + (d.icao || (ap && ap.icao) || '') + ' : ' + why + '.';
        if (d.planClosed) t += ' Attention : la ' + d.planRwy + ' de ton plan SimBrief est fermée par NOTAM.';
        else if (d.reversed) t += ' Ton plan SimBrief prévoit la ' + d.planRwy + ', dans l’autre sens : refais le plan ou change la piste dans le FMS.';
        else if (d.differs) t += ' Ton plan prévoit la ' + d.planRwy + ', parallèle : vérifie avec l’ATIS.';
        else if (d.planRwy) t += ' C’est aussi celle de ton plan SimBrief.';
        t += ' ' + (side === 'dep' ? sidLine(d, c.plan) : starLine(d, c.plan));
        return t;
      }
      if (d && d.say) return d.say;
      if (!c.plan) return 'Charge d’abord ton plan SimBrief : je te dirai ensuite quelle piste prendre.';
      return ap && ap.rwy ? 'Ton plan SimBrief prévoit la ' + ap.rwy + ' ' + verb + ap.icao + '. Je n’ai pas pu vérifier la piste en service (NOTAM, trafic), confirme avec l’ATIS.' : 'Le plan SimBrief ne donne pas de piste ' + (side === 'dep' ? 'de départ' : 'd’arrivée') + ' pour ' + (ap ? ap.icao : 'cet aéroport') + '.';
    } },
    { id: 'sid', k: /\b(sid|procedure de depart|depart standard)\b/, a: (c) => { const d = c.pistes && c.pistes.dep; if (d && d.rwy) return sidLine(d, c.plan) || ('Piste en service ' + d.rwy + ', pas de SID trouvée.'); return c.plan && c.plan.sid ? 'SID prévue : ' + c.plan.sid + ', ' + rwy(c.plan.origin) + '.' : 'Pas de SID dans le plan.'; } },
    { id: 'star', k: /\bstar\b|arrivee standard|procedure d arrivee/, a: (c) => { const d = c.pistes && c.pistes.arr; if (d && d.rwy) return starLine(d, c.plan) || ('Piste en service ' + d.rwy + ', pas de STAR trouvée.'); return c.plan && c.plan.star ? 'STAR prévue : ' + c.plan.star + ', ' + rwy(c.plan.destination) + '.' : 'Pas de STAR dans le plan.'; } },
    { id: 'approche', k: /\b(approche|ils|rnav|loc)\b/, a: (c) => { const d = c.pistes && c.pistes.arr; if (d && d.rwy && d.star && d.star.approach) return 'Approche ' + d.star.approach + ' à ' + (d.icao || c.plan.destination.icao) + ', piste en service ' + d.rwy + '.'; if (d && d.rwy) return 'Piste en service ' + d.rwy + ' à ' + (d.icao || '') + '. Je n’ai pas l’approche : lance le simulateur pour que je la lise dans sa base.'; return c.plan ? 'Arrivée prévue ' + rwy(c.plan.destination) + ' à ' + c.plan.destination.icao + '.' : 'Pas de plan SimBrief.'; } },
    { id: 'degagement', k: /\b(degagement|alternate|altn|deroutement)/, a: (c) => c.plan && c.plan.alternate && c.plan.alternate.icao ? 'Dégagement prévu : ' + c.plan.alternate.icao + (c.plan.alternate.name ? ', ' + c.plan.alternate.name : '') + (c.plan.alternate.rwy ? ', piste ' + c.plan.alternate.rwy : '') + '.' : 'Pas de dégagement dans le plan.' },
    { id: 'point', k: /\b(prochain point|waypoint|prochain fix|point suivant|balise)/, a: (c) => c.ops && c.ops.next ? 'Prochain point : ' + c.ops.next.ident + (c.ops.next.cum != null && c.ops.along != null ? ', dans ' + fmt(Math.max(0, c.ops.next.cum - c.ops.along)) + ' nautiques' : '') + '.' : 'Je n’ai pas le prochain point sans plan SimBrief.' },
    { id: 'palier', k: /\b(palier|step)/, a: (c) => c.plan && c.plan.steps && c.plan.steps.length ? 'Paliers prévus : ' + c.plan.steps.map((s) => fl(s.alt) + ' à ' + s.ident).join(', ') + '.' : 'Pas de palier prévu dans le plan.' },
    { id: 'transition', k: /\btransition\b/, a: (c) => !c.plan ? 'Pas de plan SimBrief.' : [c.plan.transAlt ? 'altitude de transition au départ ' + fmt(c.plan.transAlt) + ' pieds' : '', c.plan.transLevel ? 'niveau de transition à l’arrivée ' + fl(c.plan.transLevel) : ''].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()) + '.' || 'Pas d’info de transition dans le plan.' },
    { id: 'tod', k: /\b(tod|t o d|top of descent|top de descente|debut de (la )?descente|descen(d|te)|on descend quand)/, a: (c) => {
      if (c.phase != null && c.phase >= 5) return 'Le TOD est passé, on est en descente.';
      if (c.tod && c.tod.distNm != null) {
        if (c.tod.distNm <= 3) return 'On est au TOD : commence la descente maintenant.';
        const m = c.tod.minutes;
        return 'TOD dans ' + fmt(c.tod.distNm) + ' nautiques' + (m != null ? ', soit environ ' + dur(m) + ', vers ' + hhmm(c.now + m * 60000) : '') + '. Je te préviens 10 minutes avant, puis au TOD.';
      }
      if (c.phase != null && c.phase < 3) return 'Je calcule le TOD dès qu’on est en montée.';
      return c.plan ? 'Je calcule le TOD une fois en vol.' : 'Pour le TOD, il me faut un plan SimBrief chargé (je dois connaître l’arrivée).'; } },
    { id: 'eta', k: /\b(arrive|arrivee prevue|eta|heure d arrivee|quand.*(arriv|atterri|pose))/, a: (c) => c.ops && c.ops.eta ? 'Arrivée prévue vers ' + hhmm(c.ops.eta) + ', dans ' + dur((c.ops.eta - c.now) / 60000) + '.' : 'Je calcule l’heure d’arrivée une fois en vol avec un plan SimBrief.' },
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
    return norm(ap.name || '').split(/[^a-z]+/).filter((w) => w.length >= 5 && !/^(international|airport|aeroport|charles|gaulle|regional)$/.test(w)).some((w) => q.includes(w));
  }
  // SID pour la piste de départ en service
  function sidLine(d, plan) {
    const s = d && d.sid;
    if (s && s.ok) return s.same ? 'SID : ' + s.name + ', celle de ton plan, elle part bien de la ' + d.rwy + '.' : 'SID pour la ' + d.rwy + ' : ' + s.name + (s.exitFix ? ', elle rejoint ta route à ' + s.exitFix : '') + (s.planned ? ' (ton plan prévoyait la ' + s.planned + ')' : '') + '. Mets-la dans le FMS.';
    if (d && d.rwy && d.planRwy && d.rwy !== d.planRwy) return 'Je n’ai pas pu trouver la SID de la ' + d.rwy + (s && s.error && /simulateur|connect/.test(s.error) ? ' : lance le simulateur pour que je la lise dans sa base de navigation' : '') + '. Vérifie-la dans le FMS ou avec l’ATIS.';
    return plan && plan.sid ? 'SID : ' + plan.sid + '.' : '';
  }
  // STAR et approche pour la piste d'arrivée en service
  function starLine(d, plan) {
    const s = d && d.star; let t = '';
    if (s && s.ok) t = s.same ? 'STAR : ' + s.name + ', celle de ton plan, elle mène bien à la ' + d.rwy + '.' : 'STAR pour la ' + d.rwy + ' : ' + s.name + (s.entryFix ? ', depuis ' + s.entryFix : '') + (s.planned ? ' (ton plan prévoyait la ' + s.planned + ')' : '') + '. Mets-la dans le FMS.';
    else if (d && d.rwy && d.planRwy && d.rwy !== d.planRwy) t = 'Je n’ai pas pu trouver la STAR de la ' + d.rwy + (s && s.error && /simulateur|connect/.test(s.error) ? ' : lance le simulateur pour que je la lise dans sa base de navigation' : '') + '. Vérifie-la dans le FMS ou avec l’ATIS.';
    else if (plan && plan.star) t = 'STAR : ' + plan.star + '.';
    if (s && s.approach) t += (t ? ' ' : '') + 'Approche : ' + s.approach + '.';
    return t;
  }
  function sideOf(q, plan, phase) {
    if (plan) {
      if (mentions(q, plan.origin)) return 'dep';
      if (mentions(q, plan.alternate)) return 'altn';
      if (mentions(q, plan.destination)) return 'arr';
    }
    if (/(depart|decoll|decolage|partir|on part|sortie)/.test(q)) return 'dep';
    if (/(degagement|alternate|altn|deroutement)/.test(q)) return 'altn';
    if (/(arrivee|atterr|poser|destination)/.test(q)) return 'arr';
    return phase != null && phase <= 2 ? 'dep' : 'arr';                  // avant le décollage, on parle du départ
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
      return { id: 'autre', text: 'Je n’ai que la météo du plan SimBrief : départ ' + c.plan.origin.icao + ', arrivée ' + c.plan.destination.icao + (c.plan.alternate && c.plan.alternate.icao ? ', dégagement ' + c.plan.alternate.icao : '') + '. ' + other[1].toUpperCase() + ' n’y est pas.' };
    }
    // un point de la route est cité : Max lit la ligne du navlog SimBrief
    const pt = pointIn(question, c.plan);
    if (pt) return { id: 'pointroute', text: pointInfo(pt, c) };
    for (const t of TOPICS) {
      if (t.k.test(q)) { let text; try { text = t.a(c); } catch (e) { text = 'Je n’ai pas cette information pour le moment.'; } return { id: t.id, text }; }
    }
    return { id: 'inconnu', text: 'Je n’ai pas compris. Demande-moi par exemple : temps avant le TOD, temps restant, carburant, météo à l’arrivée, piste ou prochain point. Dis « aide » pour tout voir.' };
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
      .replace(/\b(?:e\.?\s?t\.?\s?a\.?)\b/gi, 'ETA');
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
