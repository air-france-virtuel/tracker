'use strict';
// SID pour la piste en service : lue dans la base de navigation du simulateur (SimConnect, « facility data »),
// puis choisie pour rejoindre la même route que le plan SimBrief (même point de sortie).

const DESIG = ['', 'L', 'R', 'C', 'W', 'A', 'B'];
const rwyName = (n, d) => (n > 0 && n <= 36 ? String(n).padStart(2, '0') + (DESIG[d] || '') : '');
const normRwy = (r) => { const m = /^(\d{1,2})([LRC]?)$/i.exec(String(r || '').trim()); return m ? m[1].padStart(2, '0') + m[2].toUpperCase() : ''; };

// Point de sortie de la SID prévue : dernier point du plan « via » la SID.
function exitFixOf(plan) {
  if (!plan || !plan.sid) return '';
  const pts = (plan.route_points || []).filter((p) => p.via === plan.sid && p.ident);
  if (pts.length) return pts[pts.length - 1].ident.toUpperCase();
  const tok = String(plan.route || '').toUpperCase().split(/\s+/);
  const i = tok.indexOf(plan.sid.toUpperCase());
  return i >= 0 && tok[i + 1] && /^[A-Z]{2,5}$/.test(tok[i + 1]) ? tok[i + 1] : '';
}

// Point d'entrée de la STAR prévue : le point juste avant le premier point atteint « via » la STAR.
function entryFixOf(plan) {
  if (!plan || !plan.star) return '';
  const pts = plan.route_points || [];
  const i = pts.findIndex((p) => p.via === plan.star);
  if (i > 0 && pts[i - 1].ident) return pts[i - 1].ident.toUpperCase();
  const tok = String(plan.route || '').toUpperCase().split(/\s+/);
  const j = tok.indexOf(plan.star.toUpperCase());
  return j > 0 && /^[A-Z]{2,5}$/.test(tok[j - 1]) ? tok[j - 1] : '';
}

// STAR pour la piste d'arrivée en service : même point d'entrée que la STAR du plan
function pickStar(arrs, rwy, plannedStar, entryFix) {
  rwy = normRwy(rwy); const planned = String(plannedStar || '').toUpperCase(); entryFix = String(entryFix || '').toUpperCase();
  if (!rwy || !Array.isArray(arrs) || !arrs.length) return null;
  const ok = arrs.filter((d) => !d.runways.length || d.runways.includes(rwy) || d.runways.includes(rwy.replace(/[LRC]$/, '')));
  if (!ok.length) return null;
  const same = ok.find((d) => d.name.toUpperCase() === planned);
  if (same) return { name: same.name, same: true, entryFix };
  const pre = planned.replace(/\d.*$/, '');
  const scored = ok.map((d) => {
    const n = d.name.toUpperCase(); let s = 0;
    const fx = (d.fixes || []).map((x) => String(x).toUpperCase());
    if (entryFix && (fx[0] === entryFix || fx.includes(entryFix) || (d.enroute || []).map((x) => String(x).toUpperCase()).includes(entryFix))) s += 3;
    if (pre && n.replace(/\d.*$/, '') === pre) s += 2;
    if (entryFix && n.startsWith(entryFix.slice(0, 4))) s += 1;
    return { d, s };
  }).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s);
  return scored.length ? { name: scored[0].d.name, same: false, entryFix } : null;
}

// Approche de la piste : ILS de préférence, puis RNAV, LOC, VOR…
const APP_TYPE = { 1: 'GPS', 2: 'VOR', 3: 'NDB', 4: 'ILS', 5: 'LOC', 6: 'SDF', 7: 'LDA', 8: 'VOR DME', 9: 'NDB DME', 10: 'RNAV', 11: 'LOC BC' };
const APP_RANK = { 4: 0, 10: 1, 1: 1, 5: 2, 7: 3, 8: 4, 2: 4, 9: 5, 3: 5 };
function pickApproach(apps, rwy) {
  rwy = normRwy(rwy);
  const ok = (apps || []).filter((a) => a.rwy === rwy && APP_TYPE[a.type]);
  if (!ok.length) return null;
  ok.sort((a, b) => (APP_RANK[a.type] ?? 9) - (APP_RANK[b.type] ?? 9) || String(a.suffix).localeCompare(String(b.suffix)));
  const a = ok[0];
  return { name: APP_TYPE[a.type] + (a.suffix ? ' ' + a.suffix : '') + ' ' + rwy, type: APP_TYPE[a.type] };
}

// deps : [{ name, runways: ['26R', …] (vide = toutes), fixes: [...], rwyFixes: { '26R': [...] }, enroute: [...] }]
function pickSid(deps, rwy, plannedSid, exitFix) {
  rwy = normRwy(rwy); const planned = String(plannedSid || '').toUpperCase(); exitFix = String(exitFix || '').toUpperCase();
  if (!rwy || !Array.isArray(deps) || !deps.length) return null;
  const serves = (d) => !d.runways.length || d.runways.includes(rwy) || d.runways.includes(rwy.replace(/[LRC]$/, ''));
  const ok = deps.filter(serves);
  if (!ok.length) return null;
  const same = ok.find((d) => d.name.toUpperCase() === planned);
  if (same) return { name: same.name, same: true, exitFix };
  const pre = planned.replace(/\d.*$/, ''), dig = (/\d/.exec(planned) || [''])[0];
  const scored = ok.map((d) => {
    const n = d.name.toUpperCase(); let s = 0;
    const last = [...(d.fixes || []), ...((d.rwyFixes || {})[rwy] || [])].map((x) => String(x).toUpperCase());
    if (exitFix && (last.includes(exitFix) || (d.enroute || []).map((x) => String(x).toUpperCase()).includes(exitFix))) s += 3;
    if (pre && n.replace(/\d.*$/, '') === pre) s += 2;
    if (exitFix && n.startsWith(exitFix.slice(0, 4))) s += 1;
    if (dig && n.includes(dig)) s += 0.5;
    return { d, s };
  }).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s);
  return scored.length ? { name: scored[0].d.name, same: false, exitFix } : null;
}

// Lecture des SID d'un aéroport dans le simulateur (MSFS 2020 / 2024).
const FAC_DEF = 30;
function defineFacility(h) {
  const f = (x) => h.addToFacilityDefinition(FAC_DEF, x);
  f('OPEN AIRPORT');
  f('OPEN DEPARTURE'); f('NAME');
  f('OPEN RUNWAY_TRANSITION'); f('RUNWAY_NUMBER'); f('RUNWAY_DESIGNATOR');
  f('OPEN APPROACH_LEG'); f('FIX_ICAO'); f('CLOSE APPROACH_LEG');
  f('CLOSE RUNWAY_TRANSITION');
  f('OPEN ENROUTE_TRANSITION'); f('NAME'); f('CLOSE ENROUTE_TRANSITION');
  f('OPEN APPROACH_LEG'); f('FIX_ICAO'); f('CLOSE APPROACH_LEG');
  f('CLOSE DEPARTURE');
  f('OPEN ARRIVAL'); f('NAME');
  f('OPEN RUNWAY_TRANSITION'); f('RUNWAY_NUMBER'); f('RUNWAY_DESIGNATOR'); f('CLOSE RUNWAY_TRANSITION');
  f('OPEN ENROUTE_TRANSITION'); f('NAME'); f('CLOSE ENROUTE_TRANSITION');
  f('OPEN APPROACH_LEG'); f('FIX_ICAO'); f('CLOSE APPROACH_LEG');
  f('CLOSE ARRIVAL');
  f('OPEN APPROACH'); f('TYPE'); f('SUFFIX'); f('RUNWAY_NUMBER'); f('RUNWAY_DESIGNATOR'); f('CLOSE APPROACH');
  f('CLOSE AIRPORT');
}
// Types de « facility data » (enum FacilityDataType de node-simconnect)
const T = { AIRPORT: 0, APPROACH: 5, APPROACH_LEG: 7, DEPARTURE: 10, ARRIVAL: 11, RUNWAY_TRANSITION: 12, ENROUTE_TRANSITION: 13 };
function readProcedures(h, icao, reqId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const byId = new Map(); const deps = [], arrs = [], apps = [];
    const done = (err) => { h.removeListener('facilityData', onData); h.removeListener('facilityDataEnd', onEnd); clearTimeout(timer); if (err) reject(err); else resolve({ deps, arrs, apps }); };
    const onData = (r) => {
      if (r.userRequestId !== reqId) return;
      try {
        const d = r.data;
        if (r.type === T.DEPARTURE || r.type === T.ARRIVAL) { const o = { name: d.readString8().trim(), runways: [], fixes: [], rwyFixes: {}, enroute: [] }; (r.type === T.DEPARTURE ? deps : arrs).push(o); byId.set(r.uniqueRequestId, { kind: 'dep', o }); }
        else if (r.type === T.APPROACH) { const type = d.readInt32(), sfx = d.readInt32(), n = d.readInt32(), ds = d.readInt32(); apps.push({ type, suffix: sfx > 32 && sfx < 127 ? String.fromCharCode(sfx) : '', rwy: rwyName(n, ds) }); }
        else if (r.type === T.RUNWAY_TRANSITION) { const p = byId.get(r.parentUniqueRequestId); const name = rwyName(d.readInt32(), d.readInt32()); if (p && name) { p.o.runways.push(name); p.o.rwyFixes[name] = []; byId.set(r.uniqueRequestId, { kind: 'rwy', o: p.o, rwy: name }); } }
        else if (r.type === T.ENROUTE_TRANSITION) { const p = byId.get(r.parentUniqueRequestId); const name = d.readString8().trim(); if (p) p.o.enroute.push(name); }
        else if (r.type === T.APPROACH_LEG) {
          const p = byId.get(r.parentUniqueRequestId); const fix = d.readString8().trim();
          if (p && fix) { if (p.kind === 'dep') p.o.fixes.push(fix); else if (p.kind === 'rwy') p.o.rwyFixes[p.rwy].push(fix); }
        }
      } catch (e) { /* élément illisible : ignoré */ }
    };
    const onEnd = (r) => { if (r.userRequestId === reqId) done(); };
    const timer = setTimeout(() => done(new Error('pas de réponse du simulateur')), timeoutMs || 8000);
    h.on('facilityData', onData); h.on('facilityDataEnd', onEnd);
    try { h.requestFacilityData(FAC_DEF, reqId, String(icao).toUpperCase()); } catch (e) { done(e); }
  });
}

// ---------- postes de stationnement (gates) ----------
const PARK_DEF = 31;
const T_PARK = 15, T_AIRLINE = 28;   // TAXI_PARKING, TAXI_PARKING_AIRLINE (FacilityDataType)
function defineParking(h, withAirlines) {
  const f = (x) => h.addToFacilityDefinition(PARK_DEF + (withAirlines ? 0 : 1), x);
  f('OPEN AIRPORT');
  f('OPEN TAXI_PARKING'); f('TYPE'); f('NAME'); f('SUFFIX'); f('NUMBER'); f('RADIUS');
  if (withAirlines) { f('N_AIRLINES'); f('OPEN AIRLINE'); f('NAME'); f('CLOSE AIRLINE'); }
  f('CLOSE TAXI_PARKING');
  f('CLOSE AIRPORT');
}
const sfx = (v) => (v >= 65 && v <= 90 ? String.fromCharCode(v) : v >= 1 && v <= 26 ? String.fromCharCode(64 + v) : '');
function parkingLabel(name, number, suffix) {
  const n = String(number || '') + sfx(suffix);
  if (name >= 12 && name <= 37) return 'Gate ' + String.fromCharCode(53 + name) + n;     // GATE_A … GATE_Z
  if (name === 10) return 'Gate ' + n;
  if (name === 11) return 'Dock ' + n;
  return 'Parking ' + n;
}
function readParking(h, icao, reqId, withAirlines, timeoutMs) {
  return new Promise((resolve, reject) => {
    const byId = new Map(); const list = [];
    const done = (err) => { h.removeListener('facilityData', onData); h.removeListener('facilityDataEnd', onEnd); clearTimeout(timer); if (err) reject(err); else resolve(list); };
    const onData = (r) => {
      if (r.userRequestId !== reqId) return;
      try {
        const d = r.data;
        if (r.type === T_PARK) {
          const type = d.readInt32(), name = d.readInt32(), suffix = d.readInt32(), number = d.readUint32(), radius = d.readFloat32();
          if (withAirlines) d.readInt32();
          const o = { type, label: parkingLabel(name, number, suffix), radius: Math.round(radius * 10) / 10, airlines: [] };
          list.push(o); byId.set(r.uniqueRequestId, o);
        } else if (r.type === T_AIRLINE) { const o = byId.get(r.parentUniqueRequestId); const a = d.readString8().trim().toUpperCase(); if (o && a) o.airlines.push(a); }
      } catch (e) { /* élément illisible : ignoré */ }
    };
    const onEnd = (r) => { if (r.userRequestId === reqId) done(); };
    const timer = setTimeout(() => done(new Error('pas de réponse du simulateur')), timeoutMs || 8000);
    h.on('facilityData', onData); h.on('facilityDataEnd', onEnd);
    try { h.requestFacilityData(PARK_DEF + (withAirlines ? 0 : 1), reqId, String(icao).toUpperCase()); } catch (e) { done(e); }
  });
}
// Rayon mini du poste selon l'avion (demi-envergure + marge) : A320 ~18 m, 777 ~33 m
function needRadius(aircraft) {
  const a = String(aircraft || '').toUpperCase();
  if (/77|78[789]|B78|A33|A34|A35|A38|74[78]|B74/.test(a)) return 32;
  if (/A321|A32|A31|A20N|A21N|B73|B38|B39|E19|E29|CS3|BCS/.test(a)) return 17.5;
  return 17.5;
}
// Gates conseillés : postes « gate » assez grands, ceux de la compagnie (AFR / AF) d'abord, les plus justes en taille
function pickGates(list, aircraft, airlines) {
  const want = (airlines || ['AFR', 'AF']).map((x) => x.toUpperCase());
  const need = needRadius(aircraft);
  const gates = (list || []).filter((p) => [8, 9, 10, 15].includes(p.type) && p.radius >= need);
  const mine = gates.filter((p) => p.airlines.some((a) => want.includes(a)));
  const pool = mine.length ? mine : gates.filter((p) => !p.airlines.length);
  const best = pool.slice().sort((a, b) => a.radius - b.radius || a.label.localeCompare(b.label, 'fr', { numeric: true })).slice(0, 3);
  return { gates: best.map((p) => p.label), company: mine.length > 0, anyAirlineData: list.some((p) => p.airlines.length > 0), need };
}

module.exports = { pickGates, needRadius, parkingLabel, defineParking, readParking, PARK_DEF, pickSid, pickStar, pickApproach, exitFixOf, entryFixOf, normRwy, rwyName, defineFacility, readProcedures, FAC_DEF };
