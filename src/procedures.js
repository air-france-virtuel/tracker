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
  f('CLOSE AIRPORT');
}
// Types de « facility data » (enum FacilityDataType de node-simconnect)
const T = { AIRPORT: 0, APPROACH_LEG: 7, DEPARTURE: 10, RUNWAY_TRANSITION: 12, ENROUTE_TRANSITION: 13 };
function readDepartures(h, icao, reqId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const byId = new Map(); const deps = [];
    const done = (err) => { h.removeListener('facilityData', onData); h.removeListener('facilityDataEnd', onEnd); clearTimeout(timer); if (err) reject(err); else resolve(deps); };
    const onData = (r) => {
      if (r.userRequestId !== reqId) return;
      try {
        const d = r.data;
        if (r.type === T.DEPARTURE) { const o = { name: d.readString8().trim(), runways: [], fixes: [], rwyFixes: {}, enroute: [] }; deps.push(o); byId.set(r.uniqueRequestId, { kind: 'dep', o }); }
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

module.exports = { pickSid, exitFixOf, normRwy, rwyName, defineFacility, readDepartures, FAC_DEF };
