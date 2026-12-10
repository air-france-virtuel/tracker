'use strict';
// Approche conseillée à l'arrivée : ILS, RNAV ou VOR selon ce qui existe pour la piste retenue (données de navigation
// du simulateur, lues par SimConnect) et la météo réelle (plafond, visibilité), avec la STAR qui mène à cette piste
// et le QNH du METAR. Sans données du simulateur, Max garde la STAR du plan SimBrief.

// Types d'approche du SDK MSFS (champ TYPE de APPROACH)
const TYPE = { 1: 'GPS', 2: 'VOR', 3: 'NDB', 4: 'ILS', 5: 'LOC', 6: 'SDF', 7: 'LDA', 8: 'VOR DME', 9: 'NDB DME', 10: 'RNAV', 11: 'LOC BC' };
// Ordre de préférence : précision d'abord (ILS), puis RNAV (guidage FMS du Fenix), puis le reste
const RANK = { ILS: 1, RNAV: 2, GPS: 2, LOC: 3, LDA: 4, SDF: 4, 'VOR DME': 5, VOR: 6, 'NDB DME': 7, NDB: 8, 'LOC BC': 9 };
const DESIG = ['', 'L', 'R', 'C', '', '', '', ''];

// Numéro et désignateur SimConnect → « 05 », « 26R » (null : pas une piste)
function rwyId(n, d) {
  n = Math.round(n); if (!(n >= 1 && n <= 36)) return null;
  return String(n).padStart(2, '0') + (DESIG[d] || '');
}
const numOf = (r) => { const m = /^0?(\d{1,2})/.exec(String(r || '')); return m ? +m[1] : null; };
const desOf = (r) => { const m = /\d([LRC])$/.exec(String(r || '').toUpperCase()); return m ? m[1] : ''; };
// Une procédure prévue pour « 05 » ou « 05B » (toutes les 05) sert la piste 05L, 05 ou 05R
function serves(procRwy, rwy) {
  if (!procRwy) return true; // procédure sans piste précise : toutes les pistes
  if (numOf(procRwy.r) !== numOf(rwy)) return false;
  const a = procRwy.d, b = desOf(rwy);
  return !a || !b || a === b;
}

// Météo du METAR : plafond (pieds), visibilité (mètres), vent, QNH (hPa)
function wxOf(metar) {
  const m = String(metar || '').toUpperCase();
  const out = { ceiling: null, vis: null, windDir: null, windKt: null, qnh: null, temp: null };
  if (/\bCAVOK\b/.test(m)) out.vis = 10000;
  const v = /\s(\d{4})(?:NDV)?\s/.exec(' ' + m + ' '); if (v && out.vis == null) out.vis = +v[1];
  const sm = /\s(\d+)(?:\s(\d)\/(\d))?SM\b/.exec(' ' + m); if (sm && out.vis == null) out.vis = Math.round((+sm[1] + (sm[2] ? sm[2] / sm[3] : 0)) * 1609);
  const cl = [...m.matchAll(/\b(BKN|OVC|VV)(\d{3})\b/g)].map((x) => +x[2] * 100);
  if (cl.length) out.ceiling = Math.min(...cl);
  const w = /\b(\d{3}|VRB)(\d{2,3})(?:G\d{2,3})?(KT|MPS)\b/.exec(m);
  if (w) { out.windDir = w[1] === 'VRB' ? null : +w[1]; out.windKt = +w[2] * (w[3] === 'MPS' ? 1.94 : 1); }
  const q = /\bQ(\d{4})\b/.exec(m), a = /\bA(\d{4})\b/.exec(m);
  if (q) out.qnh = +q[1]; else if (a) out.qnh = Math.round(+a[1] / 100 * 33.8639);
  const tp = /\s(M?\d{2})\/(M?\d{2})?(?=\s|$)/.exec(' ' + m); // température / point de rosée
  out.temp = tp ? (tp[1][0] === 'M' ? -1 : 1) * +tp[1].replace('M', '') : null;
  return out;
}
// Vent arrière sur une piste (nœuds, > 0 = arrière)
function tailwind(wx, rwy) {
  const n = numOf(rwy); if (n == null || wx.windDir == null || !wx.windKt) return 0;
  return -wx.windKt * Math.cos(((wx.windDir - n * 10) * Math.PI) / 180);
}

// procs : { approaches:[{ type, suffix, rwy:{ r:'05', d:'L'|'' } }], arrivals:[{ name, rwys:[{r,d}], trans:[noms] }], ils:{ '05': { freq, course } } }
function approachesFor(procs, rwy) {
  const list = ((procs && procs.approaches) || []).filter((a) => a.rwy && serves(a.rwy, rwy) && TYPE[a.type]);
  return list.map((a) => {
    const kind = TYPE[a.type] === 'GPS' ? 'RNAV' : TYPE[a.type];
    return { kind, label: kind + (a.suffix ? ' ' + a.suffix : '') + ' ' + rwy, rank: RANK[kind] || 9, faf: a.faf || '', fafFt: a.fafFt || null };
  }).sort((x, y) => x.rank - y.rank || x.label.localeCompare(y.label))
    .filter((a, i, arr) => arr.findIndex((b) => b.label === a.label) === i);
}

// STAR qui mène à la piste : celle du plan SimBrief si elle sert la piste, sinon celle dont le point d'entrée est sur la route
function starFor(procs, rwy, plan) { return procFor((procs && procs.arrivals) || [], rwy, plan && plan.star, plan, 'last'); }
// SID qui part de la piste : celle du plan SimBrief si elle part de cette piste, sinon celle dont le point de sortie est sur la route
function sidFor(procs, rwy, plan) { return procFor((procs && procs.departures) || [], rwy, plan && plan.sid, plan, 'first'); }
// list : procédures [{ name, rwys, trans }] ; planName : SID / STAR du plan ; pref : point de la route le plus tôt (SID) ou le plus tard (STAR)
function procFor(list, rwy, planName, plan, pref) {
  const ok = list.filter((a) => a.name && (!a.rwys.length || a.rwys.some((r) => serves(r, rwy))));
  if (!ok.length) return null;
  const want = String(planName || '').toUpperCase();
  const same = ok.find((a) => a.name.toUpperCase() === want);
  if (same) return { name: same.name, fromPlan: true };
  const pts = ((plan && plan.route_points) || []).map((p) => String(p.ident || '').toUpperCase());
  const root = (n) => String(n).toUpperCase().replace(/\d.*$/, '');
  const where = (a) => {
    let best = -1;
    const r = root(a.name);
    pts.forEach((id, i) => {
      if (id.length < 3) return;
      if ((a.trans || []).some((t) => String(t).toUpperCase() === id) || (r.length >= 3 && id.startsWith(r))) { if (pref === 'last' || best < 0) best = i; }
    });
    return best;
  };
  const scored = ok.map((a) => ({ a, at: where(a), twin: want && root(a.name) === root(want) }))
    .filter((x) => x.at >= 0 || x.twin)
    .sort((x, y) => (y.twin - x.twin) || (pref === 'last' ? y.at - x.at : x.at - y.at));
  return scored.length ? { name: scored[0].a.name, fromPlan: false } : null;
}

// Conseil pour la piste de départ : SID et QNH
function adviseDep({ procs, rwy, metar, plan }) {
  rwy = String(rwy || '').toUpperCase();
  const wx = wxOf(metar);
  return { rwy, sid: rwy ? sidFor(procs, rwy, plan) : null, planSid: String((plan && plan.sid) || ''), qnh: wx.qnh, known: !!(procs && procs.departures) };
}
function phraseDep(a) {
  if (!a || !a.rwy) return '';
  const p = [];
  if (a.sid) p.push('SID ' + a.sid.name + (a.sid.fromPlan ? ' (celle de ton plan SimBrief)' : a.planSid ? ' (ton plan SimBrief prévoyait la ' + a.planSid + ')' : '') + '.');
  else if (a.planSid) p.push('SID de ton plan SimBrief : ' + a.planSid + '.');
  if (a.qnh) p.push('QNH ' + a.qnh + '.');
  return p.join(' ');
}

// BARO (altitude de décision) estimé : piste + 200 ft ILS, 250 ft RNAV, 400 ft VOR/LOC, 450 ft NDB, arrondi aux 10 ft au-dessus
const BARO_H = { ILS: 200, RNAV: 250, VOR: 400, LOC: 400, NDB: 450 };
function baroFor(kind, thrFt) {
  const h = BARO_H[kind] || 400;
  return { ft: Math.ceil((thrFt + h) / 10) * 10, thrFt, h };
}
// Conseil complet pour la piste d'arrivée
function advise({ procs, rwy, metar, plan }) {
  rwy = String(rwy || '').toUpperCase();
  const wx = wxOf(metar);
  const apps = rwy ? approachesFor(procs, rwy) : [];
  const out = { rwy, approach: apps[0] || null, others: apps.slice(1).map((a) => a.label), star: rwy ? starFor(procs, rwy, plan) : null, qnh: wx.qnh, wx, low: false, better: null, ils: null, known: !!(procs && procs.approaches) };
  // BARO d'approche (PERF APPR) : altitude de la piste + hauteur de décision habituelle du type d'approche
  if (out.approach && procs && procs.rwyFt) {
    const thr = procs.rwyFt[rwy] ?? procs.rwyFt[String(numOf(rwy)).padStart(2, '0')];
    if (Number.isFinite(thr)) out.baro = baroFor(out.approach.kind, thr);
  }
  if (out.approach && out.approach.kind === 'ILS' && procs.ils) out.ils = procs.ils[rwy] || procs.ils[String(numOf(rwy)).padStart(2, '0')] || null;
  // mauvais temps : sous les minimums habituels d'une approche classique (environ 400 ft / 1 500 m), seul l'ILS passe
  out.low = (wx.ceiling != null && wx.ceiling < 400) || (wx.vis != null && wx.vis < 1500);
  out.marginal = !out.low && ((wx.ceiling != null && wx.ceiling < 800) || (wx.vis != null && wx.vis < 3000));
  if ((out.low || out.marginal) && out.approach && out.approach.kind !== 'ILS' && procs) {
    // autre piste avec ILS, si le vent arrière y reste faible (10 kt au plus)
    const rwys = [...new Set((procs.approaches || []).filter((a) => TYPE[a.type] === 'ILS' && a.rwy).map((a) => a.rwy.r + (a.rwy.d || '')))];
    const ok = rwys.find((r) => numOf(r) !== numOf(rwy) && tailwind(wx, r) <= 10);
    if (ok) out.better = ok;
  }
  return out;
}

// Phrase de Max
// opts.body : sans le début « Piste 05 à LPMA : » (quand Max vient déjà de parler de la piste)
function phrase(a, icao, opts) {
  if (!a || !a.rwy) return '';
  const body = opts && opts.body;
  const p = body ? [] : ['Piste ' + a.rwy + (icao ? ' à ' + icao : '') + ' :'];
  if (a.approach) {
    let s = (body ? 'Approche ' : 'approche ') + a.approach.label.replace(/ \d{2}[LRC]?$/, '') + ' conseillée';
    if (a.ils && a.ils.freq) s += ', fréquence ' + a.ils.freq.toFixed(2).replace('.', ',') + (a.ils.course != null ? ', axe ' + String(Math.round(a.ils.course) % 360 || 360).padStart(3, '0') : '');
    if (a.approach.kind !== 'ILS') s += ' (pas d’ILS sur cette piste)';
    p.push(s + '.');
    if (a.better) p.push('Attention, ' + (a.low ? 'météo sous les minimums' : 'météo limite') + ' pour une approche ' + a.approach.kind + ' : la piste ' + a.better + ' a un ILS, elle serait plus sûre.');
    else if (a.low && a.approach.kind !== 'ILS') p.push('Attention, météo sous les minimums habituels d’une approche ' + a.approach.kind + ' : prévois le dégagement.');
  } else if (a.known) p.push((body ? 'Je' : 'je') + ' ne trouve pas d’approche pour cette piste dans le simulateur.');
  if (a.star) p.push('STAR ' + a.star.name + (a.star.fromPlan ? ' (celle de ton plan SimBrief)' : '') + '.');
  if (a.qnh) p.push('QNH ' + a.qnh + '.');
  const t = p.join(' ');
  return body ? t : (p.length === 1 ? '' : t);
}

// Autobrake conseillé pour l'arrivée (affiché dans le briefing) : MEDIUM si piste courte, mouillée ou glissante,
// vent arrière, fortes rafales ou mauvaise visibilité ; sinon LOW
function autobrakeAdvice(o) {
  const why = [];
  const raw = String((o && o.metar) || '');
  if (o && o.lengthM && o.lengthM < 2500) why.push('piste courte, ' + Math.round(o.lengthM) + ' m');
  if (/(^|\s)[-+]?(VC)?(TS|SH)?(RA|DZ|SN|SG|PL|GR|GS|UP)\b|(^|\s)[-+]?(TS|FZ)[A-Z]*/.test(raw)) why.push(/SN|SG|PL|FZ/.test(raw) ? 'piste glissante' : 'piste mouillée');
  const w = /\b(\d{3})(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(raw);
  if (w && o.rwyHdg != null) { const head = Math.round(+w[2] * Math.cos((+w[1] - o.rwyHdg) * Math.PI / 180)); if (head <= -5) why.push('vent arrière ' + (-head) + ' kt'); }
  if (w && w[3] && +w[3] >= 25) why.push('rafales ' + +w[3] + ' kt');
  const vis = /\s(\d{4})\s/.exec(' ' + raw + ' ');
  if (vis && +vis[1] < 1500) why.push('visibilité ' + +vis[1] + ' m');
  return why.length ? { level: 'MED', why: why.join(', ') } : { level: 'LO', why: 'piste longue et sèche' };
}

module.exports = { autobrakeAdvice, baroFor, advise, phrase, adviseDep, phraseDep, sidFor, wxOf, approachesFor, starFor, rwyId, serves, TYPE };
