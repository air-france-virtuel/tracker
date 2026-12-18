'use strict';
// Carte de roulage de Max : chemin des taxiways entre l'avion et le point d'arrêt de la piste de départ.
// Données : OpenStreetMap (taxiways avec leur nom, pistes, points d'arrêt), via l'API Overpass, gardées 30 jours sur le PC.
// Le calcul (graphe + plus court chemin) est fait ici, hors ligne, une fois les données reçues.
const fs = require('fs');
const path = require('path');

// plusieurs serveurs : le principal est souvent saturé, on passe au suivant
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const MAX_AGE = 30 * 86400000;
const UA = 'LAT-Tracker (+https://github.com/air-france-virtuel/tracker)';

const rad = (d) => (d * Math.PI) / 180;
function distM(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Requête : taxiways, voies d'aire de trafic, pistes et points d'arrêt dans un carré d'environ 7 km autour de l'aéroport.
function query(lat, lon) {
  const dLat = 0.035, dLon = 0.035 / Math.max(0.3, Math.cos(rad(lat)));
  const bb = [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((x) => x.toFixed(5)).join(',');
  return '[out:json][timeout:40];(way["aeroway"~"^(taxiway|taxilane|runway|parking_position)$"](' + bb + ');node["aeroway"~"^(holding_position|parking_position|gate)$"](' + bb + '););out body geom;';
}

// Réponse Overpass → données compactes (ce qui sert à la carte et au calcul)
function compact(osm) {
  const ways = [], holds = [], parks = [];
  for (const e of (osm && osm.elements) || []) {
    const t = e.tags || {};
    const ref = String(t.ref || t.name || '').trim().slice(0, 12);
    // places de parking et portes (nœud, ou ligne de parking : on garde son bout côté taxiway, le premier point)
    if (t.aeroway === 'parking_position' || t.aeroway === 'gate') {
      const g = e.type === 'node' ? { lat: e.lat, lon: e.lon } : Array.isArray(e.geometry) && e.geometry.length ? e.geometry[0] : null;
      if (g && ref) parks.push({ ref, lat: +(+g.lat).toFixed(6), lon: +(+g.lon).toFixed(6), gate: t.aeroway === 'gate' });
      continue;
    }
    if (e.type === 'way' && Array.isArray(e.geometry) && Array.isArray(e.nodes) && e.nodes.length === e.geometry.length) {
      ways.push({ k: t.aeroway === 'runway' ? 'rwy' : t.aeroway === 'taxilane' ? 'lane' : 'twy', ref: String(t.ref || t.name || '').trim().slice(0, 12), n: e.nodes, g: e.geometry.map((p) => [+p.lat.toFixed(6), +p.lon.toFixed(6)]) });
    } else if (e.type === 'node' && t.aeroway === 'holding_position') {
      holds.push({ id: e.id, lat: e.lat, lon: e.lon, ref: String(t.ref || '').slice(0, 16) });
    }
  }
  return { ways, holds, parks, v: 2 };
}

// Graphe : un sommet par nœud OSM, une arête par tronçon (longueur en mètres)
function graph(data) {
  const pos = new Map(), adj = new Map();
  const add = (a, b, w, ref, k) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push({ to: b, w, ref, k }); };
  for (const way of data.ways) {
    for (let i = 0; i < way.n.length; i++) pos.set(way.n[i], { lat: way.g[i][0], lon: way.g[i][1] });
    for (let i = 1; i < way.n.length; i++) {
      const a = way.n[i - 1], b = way.n[i];
      const d = distM(pos.get(a), pos.get(b));
      // rouler sur une piste : seulement pour la traverser ou la remonter si rien d'autre n'est possible
      const w = way.k === 'rwy' ? d * 8 : way.k === 'lane' ? d * 1.15 : d;
      add(a, b, w, way.ref, way.k); add(b, a, w, way.ref, way.k);
    }
  }
  const taxiNodes = new Set();
  for (const way of data.ways) if (way.k !== 'rwy') for (const id of way.n) taxiNodes.add(id);
  return { pos, adj, taxiNodes };
}

function nearest(G, p, filter, maxM) {
  let best = null, bd = maxM || Infinity;
  for (const [id, q] of G.pos) { if (filter && !filter(id)) continue; const d = distM(p, q); if (d < bd) { bd = d; best = id; } }
  return best == null ? null : { id: best, d: bd };
}

// Plus court chemin (Dijkstra, petit tas binaire)
function dijkstra(G, from, to, info) {
  const dist = new Map([[from, 0]]), prev = new Map(), heap = [[0, from]];
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [d, u] = pop();
    if (u === to) break;
    if (d > (dist.get(u) ?? Infinity)) continue;
    for (const e of G.adj.get(u) || []) {
      const nd = d + e.w;
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, { u, e }); push([nd, e.to]); }
    }
  }
  if (info) { info.dist = dist; info.prev = prev; }
  if (to == null || !dist.has(to)) return null;
  const steps = [];
  for (let v = to; v !== from; v = prev.get(v).u) steps.push({ node: v, e: prev.get(v).e });
  return steps.reverse();
}

// Suite des taxiways empruntés (noms regroupés), traversées de piste signalées
function legsOf(G, startId, steps) {
  const s = { id: startId };
  const legs = [];
  let lenM = 0, prevPos = G.pos.get(s.id);
  for (const st of steps) {
    const p = G.pos.get(st.node), d = distM(prevPos, p); prevPos = p; lenM += d;
    const name = st.e.k === 'rwy' ? 'piste ' + (st.e.ref || '') : st.e.ref || '';
    const last = legs[legs.length - 1];
    if (last && last.name === name) last.m += d; else legs.push({ name, m: d, rwy: st.e.k === 'rwy', lane: st.e.k === 'lane' });
  }
  // les petits bouts sans nom (moins de 120 m) ne sont pas annoncés
  let said = legs.filter((l) => l.name && (l.m >= 60 || l.rwy)).map((l) => l.name).filter((n, i, a) => n !== a[i - 1]);
  // suites de lignes numérotées de la même famille (P50, P55, P60…) : « P50 à P101 »
  const fam = (n) => (/^([A-Z]+)\d+$/.exec(n) || [])[1] || null;
  const grouped = [];
  for (let i = 0; i < said.length;) {
    let j = i; while (j + 1 < said.length && fam(said[i]) && fam(said[j + 1]) === fam(said[i])) j++;
    grouped.push(j - i >= 2 ? said[i] + ' à ' + said[j] : said.slice(i, j + 1).join(', ')); i = j + 1;
  }
  said = grouped;
  return { lenM, said, legs };
}

// Nom de chaque tronçon du chemin (path[i] → path[i+1]) : taxiway « B », « piste 16R », ou '' (raccord sans nom)
function segNames(steps) { return steps.map((st) => (st.e.k === 'rwy' ? 'piste ' + (st.e.ref || '') : st.e.ref || '')); }

// Place de parking demandée (« F23 », « 23 ») ou, sans précision, la plus proche du centre de l'aéroport
function findPark(data, ref, center) {
  const parks = (data && data.parks) || []; if (!parks.length) return null;
  const n = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (ref) {
    const r = n(ref);
    const hit = parks.find((p) => n(p.ref) === r) || parks.find((p) => n(p.ref).replace(/^[A-Z]+/, '') === r.replace(/^[A-Z]+/, '') && /^\d/.test(r)) || null;
    return hit ? Object.assign({ asked: true }, hit) : null;
  }
  if (!center) return null;
  let best = null, bd = Infinity;
  for (const p of parks) { const d = distM(center, p); if (d < bd) { bd = d; best = p; } }
  return best;
}

// Route de roulage : start = position de l'avion, thr = seuil de la piste de départ ({lat, lon, ident}),
// ou opts.park = place de parking ({ ref, lat, lon }) pour le roulage à l'arrivée
function route(data, start, thr, opts) {
  const park = opts && opts.park;
  const G = graph(data);
  if (!G.pos.size) return { ok: false, error: 'Pas de taxiways connus pour cet aéroport dans OpenStreetMap.' };
  const s = nearest(G, start, (id) => G.taxiNodes.has(id), 800);
  if (!s) return { ok: false, error: 'L’avion est trop loin des taxiways connus (plus de 800 m).' };
  // arrivée : le point d'arrêt le plus proche du seuil s'il existe sur un taxiway, sinon le taxiway le plus proche du seuil
  const holdIds = new Set((data.holds || []).map((h) => h.id));
  const hold = park ? null : nearest(G, thr, (id) => holdIds.has(id) && G.taxiNodes.has(id), 400);
  let end = hold || (park ? null : nearest(G, thr, (id) => G.taxiNodes.has(id), 500));
  if (park) {
    // parking : le point de taxiway accessible depuis l'avion le plus proche de la place (les bouts de voie isolés sont ignorés)
    const info = {}; dijkstra(G, s.id, null, info);
    end = nearest(G, park, (id) => G.taxiNodes.has(id) && info.dist.has(id), 400);
  }
  if (!end) return { ok: false, error: park ? 'Je ne trouve pas d’accès au parking ' + park.ref + ' dans les données.' : 'Je ne trouve pas d’accès à la piste ' + (thr.ident || '') + ' dans les données.' };
  const steps = s.id === end.id ? [] : dijkstra(G, s.id, end.id);
  if (!steps) return { ok: false, error: 'Je ne trouve pas de chemin jusqu’' + (park ? 'au parking ' + park.ref : 'à la piste ' + (thr.ident || '')) + '.' };
  const { lenM, said, legs } = legsOf(G, s.id, steps);
  const path = [G.pos.get(s.id)].concat(steps.map((st) => G.pos.get(st.node)));
  return {
    ok: true, path, names: segNames(steps), lengthM: Math.round(lenM), legs: said, crossings: legs.filter((l) => l.rwy).map((l) => l.name),
    start: G.pos.get(s.id), startGap: Math.round(s.d), end: G.pos.get(end.id), holding: hold ? (data.holds.find((h) => h.id === end.id) || {}).ref || 'point d’arrêt' : '', thr, park: park || null
  };
}

// Route imposée par le contrôle (BeyondATC) : « via G4, G, GE6, E, RP11, R » jusqu'au point d'arrêt R1 de la 26R
// ou jusqu'au Stand 30. Le chemin suit les taxiways dans l'ordre ; les petits raccords sans nom sont permis,
// les autres taxiways seulement si OpenStreetMap ne permet pas mieux (le tracé le signale).
const refNorm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function routeVia(data, start, o) {
  const G = graph(data);
  if (!G.pos.size) return { ok: false, error: 'Pas de taxiways connus pour cet aéroport dans OpenStreetMap.' };
  const s = nearest(G, start, (id) => G.taxiNodes.has(id), 800);
  if (!s) return { ok: false, error: 'L’avion est trop loin des taxiways connus (plus de 800 m).' };
  const V = (o.via || []).map(refNorm).filter(Boolean), n = V.length;
  // arrivée : point d'arrêt nommé (R1) près de la piste, sinon le plus proche du seuil, ou la place de parking
  let end = null, holding = '';
  if (o.park) end = nearest(G, o.park, (id) => G.taxiNodes.has(id), 400);
  else {
    const hr = refNorm(o.holding);
    const named = hr ? (data.holds || []).filter((h) => refNorm(h.ref) === hr && G.taxiNodes.has(h.id)) : [];
    const pick = named.sort((a, b) => (o.thr ? distM(a, o.thr) - distM(b, o.thr) : 0))[0];
    if (pick && (!o.thr || distM(pick, o.thr) < 4000)) { end = { id: pick.id }; holding = pick.ref; }
    if (!end && o.thr) {
      const holdIds = new Set((data.holds || []).map((h) => h.id));
      const h = nearest(G, o.thr, (id) => holdIds.has(id) && G.taxiNodes.has(id), 400);
      if (h) { end = h; holding = o.holding || 'point d’arrêt'; }
      else end = nearest(G, o.thr, (id) => G.taxiNodes.has(id), 500);
    }
    // pas de seuil connu : la fin du dernier taxiway cité
    if (!end && n) { const last = data.ways.filter((w) => refNorm(w.ref) === V[n - 1]); if (last.length) end = { id: last[0].n[last[0].n.length - 1] }; }
  }
  if (!end) return { ok: false, error: 'Je ne trouve pas ' + (o.park ? 'le parking ' + o.park.ref : 'le point d’arrêt ' + (o.holding || '')) + ' sur le plan.' };
  // Dijkstra sur (nœud, prochain taxiway attendu)
  const SKIP = 400, key = (u, i) => u + '|' + i;
  const XR = (o.crossings || []).map(refNorm).filter(Boolean);
  const dist = new Map([[key(s.id, 0), 0]]), prev = new Map(), heap = [[0, s.id, 0]];
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  let best = null;
  while (heap.length) {
    const [d, u, i] = pop();
    if (best && d >= best.cost) break;
    if (d > (dist.get(key(u, i)) ?? Infinity)) continue;
    if (u === end.id) { const c = d + (n - i) * SKIP; if (!best || c < best.cost) best = { cost: c, k: key(u, i) }; continue; }
    for (const e of G.adj.get(u) || []) {
      const r = refNorm(e.ref);
      let ni = i, w;
      const cur = i > 0 && r === V[i - 1];
      const k = r ? V.indexOf(r, i) : -1;
      if (cur) w = e.w;
      else if (k >= 0) { ni = k + 1; w = e.w + (k - i) * SKIP; }
      else if (e.k === 'rwy') w = XR.some((x) => r.includes(x)) ? e.w : e.w * 4; // piste : traversée annoncée par le contrôle, sinon à éviter
      else if (!r) w = e.w * 1.5; // raccord sans nom
      else w = e.w * 15; // autre taxiway : évité
      const nd = d + w, kk = key(e.to, ni);
      if (nd < (dist.get(kk) ?? Infinity)) { dist.set(kk, nd); prev.set(kk, { k: key(u, i), e, off: !cur && k < 0 && !!r && (e.k !== 'rwy' || !XR.some((x) => r.includes(x))) }); push([nd, e.to, ni]); }
    }
  }
  if (!best) return { ok: false, error: 'Je ne trouve pas de chemin par ' + (o.via || []).join(', ') + ' sur le plan OpenStreetMap.' };
  const steps = [];
  for (let k = best.k; prev.has(k); k = prev.get(k).k) {
    const st = prev.get(k);
    steps.push({ node: st.e.to, e: st.e, off: st.off });
  }
  steps.reverse();
  // Même un raccord nommé de quelques mètres peut donner un ordre non autorisé.
  // Garder le trajet visible à titre indicatif, sans guidage tour par tour.
  const unconfirmed = [...new Set(steps.filter(st => st.off && st.e.k !== 'rwy').map(st => st.e.ref))];
  const offRwy = steps.some(st => st.off && st.e.k === 'rwy');
  const { lenM, legs } = legsOf(G, s.id, steps);
  const path = [G.pos.get(s.id)].concat(steps.map((st) => G.pos.get(st.node)));
  const names = segNames(steps);
  const known = new Set(data.ways.map((w) => refNorm(w.ref)));
  const missing = (o.via || []).filter((v) => !known.has(refNorm(v)));
  let matched = 0, previousName = '';
  for (const name of names.map(refNorm)) {
    if (name !== previousName && name === V[matched]) matched++;
    if (name) previousName = name;
  }
  return {
    missing, ok: true, path, names, lengthM: Math.round(lenM), legs: o.via.slice(), crossings: (o.crossings || []).map((c) => 'piste ' + c).concat(legs.filter((l) => l.rwy && !(o.crossings || []).some((c) => l.name.includes(c))).map((l) => l.name)),
    start: G.pos.get(s.id), startGap: Math.round(s.d), end: G.pos.get(end.id), holding, thr: o.thr || null, park: o.park || null, atc: true, unconfirmed, approx: unconfirmed.length > 0 || offRwy || matched < n
  };
}

// Phrase de Max
function sentence(r, rwy) {
  if (!r.ok) return r.error;
  if (r.atc) {
    const to = r.park ? (r.park.gate ? 'à la porte ' : 'au parking ') + r.park.ref : r.holding ? 'au point d’arrêt ' + (r.holding !== 'point d’arrêt' ? r.holding + ' ' : '') + 'de la piste ' + rwy : 'à la piste ' + rwy;
    const clearance = 'Roulage donné par le contrôle : via ' + r.legs.join(', ') + ' jusqu’' + to + '.';
    if (r.approx || r.missing?.length) return clearance + ' Le tracé est indicatif, vérifie les voies données par le contrôle.' +
      (r.unconfirmed?.length ? ' Raccord non confirmé : ' + r.unconfirmed.slice(0,4).join(', ') + '.' : '');
    return clearance + ' Je te l’ai tracé sur la carte, environ ' + (r.lengthM >= 1000 ? (r.lengthM / 1000).toFixed(1).replace('.', ',') + ' km' : r.lengthM + ' mètres') + '.' +
      (r.crossings.length ? ' Attention : tu traverses ' + r.crossings.join(', ') + ', attends l’autorisation.' : '') +
      ''; // (taxiways absents du plan OpenStreetMap : plus signalés, à la demande de la direction)
  }
  const via = r.legs.length ? 'Roule via ' + r.legs.join(', ') : 'Roule tout droit';
  const len = r.lengthM >= 1000 ? (r.lengthM / 1000).toFixed(1).replace('.', ',') + ' km' : r.lengthM + ' mètres';
  const cross = r.crossings.length ? ' Attention : tu traverses ' + r.crossings.join(', ') + ', attends l’autorisation.' : '';
  if (r.park) return via + ' jusqu’' + (r.park.gate ? 'à la porte ' : 'au parking ') + r.park.ref + ', environ ' + len + '.' + cross +
    (r.park.asked ? '' : ' Je ne connais pas ta place : je t’emmène vers le parking le plus central. Dis-moi « roulage vers le parking F23 » pour un chemin exact.');
  return via + ' jusqu’au ' + (r.holding ? 'point d’arrêt' + (r.holding !== 'point d’arrêt' ? ' ' + r.holding : '') : 'seuil') + ' de la piste ' + rwy + ', environ ' + (r.lengthM >= 1000 ? (r.lengthM / 1000).toFixed(1).replace('.', ',') + ' km' : r.lengthM + ' mètres') + '.' +
    (r.crossings.length ? ' Attention : tu traverses ' + r.crossings.join(', ') + ', attends l’autorisation.' : '');
}

class Roulage {
  constructor(dir, http) { this.dir = dir; this.http = http || ((u, o) => fetch(u, o)); this.mem = new Map(); this.busy = new Map(); }
  file(icao) { return path.join(this.dir, icao.toUpperCase() + '.json'); }
  // une seule demande à la fois par aéroport (carte, alignement et préchargement partagent la même)
  airport(icao, lat, lon) {
    icao = String(icao || '').toUpperCase();
    if (this.mem.has(icao)) return Promise.resolve(this.mem.get(icao));
    if (!this.busy.has(icao)) this.busy.set(icao, this.load(icao, lat, lon).finally(() => this.busy.delete(icao)));
    return this.busy.get(icao);
  }
  async load(icao, lat, lon) {
    if (!/^[A-Z0-9]{4}$/.test(icao) || !isFinite(lat) || !isFinite(lon)) throw new Error('Aéroport inconnu.');
    if (this.mem.has(icao)) return this.mem.get(icao);
    let old = null;
    try {
      const st = fs.statSync(this.file(icao));
      const d = JSON.parse(fs.readFileSync(this.file(icao), 'utf8'));
      if (Date.now() - st.mtimeMs < MAX_AGE && d.v >= 2) { this.mem.set(icao, d); return d; }
      old = d; // ancienne version (sans les parkings) : redemandée, gardée en secours
    } catch (e) { /* pas encore en cache */ }
    let lastErr = null;
    for (const url of OVERPASS) {
      try {
        const r = await this.http(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, body: 'data=' + encodeURIComponent(query(lat, lon)), signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const d = compact(await r.json());
        if (!d.ways.length) throw new Error('vide');
        d.at = Date.now(); d.icao = icao;
        fs.mkdirSync(this.dir, { recursive: true });
        fs.writeFileSync(this.file(icao), JSON.stringify(d));
        this.mem.set(icao, d);
        return d;
      } catch (e) { lastErr = e; }
    }
    if (old) { this.mem.set(icao, old); return old; }
    throw new Error(lastErr && /vide/.test(lastErr.message) ? 'OpenStreetMap ne connaît pas encore les taxiways de ' + icao + '.' : 'Plan de l’aéroport indisponible pour le moment : les serveurs d’OpenStreetMap ne répondent pas (souvent saturés). Je réessaie tout seul toutes les 3 minutes.');
  }
}

// L'avion est-il sur une piste, aligné dans son axe ? (alignement sans contrôle, pour le copilote)
// ways : pistes de l'aéroport ({ k: 'rwy', g: [[lat, lon], …] }) ; pos : { lat, lon } ; hdg : cap vrai (degrés)
function alignedOnRunway(ways, pos, hdg) {
  if (!pos || !isFinite(pos.lat) || !isFinite(hdg)) return false;
  const kx = Math.cos(pos.lat * Math.PI / 180) * 111320, ky = 110540;
  for (const w of ways || []) {
    if (w.k !== 'rwy' || !w.g || w.g.length < 2) continue;
    for (let i = 1; i < w.g.length; i++) {
      const ax = (w.g[i - 1][1] - pos.lon) * kx, ay = (w.g[i - 1][0] - pos.lat) * ky, bx = (w.g[i][1] - pos.lon) * kx, by = (w.g[i][0] - pos.lat) * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy; if (L2 < 100) continue;
      const u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)), cx = ax + u * dx, cy = ay + u * dy;
      if (Math.hypot(cx, cy) > 25) continue; // à plus de 25 m de l'axe
      const brg = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, diff = Math.abs(((hdg - brg) % 180 + 180) % 180);
      if (Math.min(diff, 180 - diff) <= 15) return true; // aligné (dans un sens ou dans l'autre)
    }
  }
  return false;
}

// Distance (m) de l'avion à l'axe de piste le plus proche (point d'attente : en général 40 à 130 m de l'axe)
function distToRunway(ways, pos) {
  if (!pos || !isFinite(pos.lat)) return Infinity;
  const kx = Math.cos(pos.lat * Math.PI / 180) * 111320, ky = 110540;
  let best = Infinity;
  for (const w of ways || []) {
    if (w.k !== 'rwy' || !w.g || w.g.length < 2) continue;
    for (let i = 1; i < w.g.length; i++) {
      const ax = (w.g[i - 1][1] - pos.lon) * kx, ay = (w.g[i - 1][0] - pos.lat) * ky, bx = (w.g[i][1] - pos.lon) * kx, by = (w.g[i][0] - pos.lat) * ky;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy; if (L2 < 100) continue;
      const u = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
      best = Math.min(best, Math.hypot(ax + u * dx, ay + u * dy));
    }
  }
  return best;
}

module.exports = { Roulage, query, compact, graph, route, routeVia, findPark, sentence, distM, alignedOnRunway, distToRunway };
