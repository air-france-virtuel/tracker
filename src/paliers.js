'use strict';
// Lecture ponctuelle uniquement. Max ne demande ni ne commande un changement de niveau.
const http = require('http');

function local(port, path, body) {
  return new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {} }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; if (raw.length > 65536) req.destroy(); });
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try { resolve(res.statusCode === 200 ? JSON.parse(raw) : null); } catch { resolve(null); }
      });
    });
    const timer = setTimeout(() => { req.destroy(); resolve(null); }, 1000);
    req.on('close', () => { clearTimeout(timer); resolve(null); });
    req.on('error', () => resolve(null));
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

function sameFlight(plan, state) {
  const clean = s => String(s || '').replace(/\s/g, '').toUpperCase();
  const match = (a, b) => !!clean(a) && clean(a) === clean(b);
  return state?.app === 'ATC' && match(plan?.callsign, state.plan?.callsign)
    && match(plan.origin?.icao, state.plan.origin) && match(plan.destination?.icao, state.plan.dest);
}

// Ne comparer que le S/C proche dans le temps sur une page F-PLN effectivement visible.
function visibleStep(xml, zulu, minutes) {
  if (typeof xml !== 'string' || !Number.isFinite(zulu)) return null;
  const plain = s => s.replace(/[acgmwysl]/g, '').replace(/#/g, '-').trim();
  const lines = [...xml.matchAll(/<line\b[^>]*>([^<]*)<\/line>/g)].map(m => plain(m[1]));
  const title = plain(xml.match(/<title\b[^>]*>([^<]*)/)?.[1] || '');
  if (!/F-PLN|\bFROM\b/.test(title + ' ' + lines[0]) || /DIR|TMPY/.test(title)) return null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/\(S\/C\).*?\b([01]\d|2[0-3])([0-5]\d)\b/);
    if (!m) continue;
    const delta = Number(m[1]) * 60 + Number(m[2]) - zulu / 60 - minutes;
    if (Math.abs((delta + 2160) % 1440 - 720) > 3) continue;
    for (const row of lines.slice(i + 1)) {
      if (/\((S\/C|T\/D|S\/D)\)|DEST|DISCONTINUITY/.test(row)) break;
      const fl = row.match(/FL\s?(\d{3})$/);
      if (fl) return Number(fl[1]) * 100;
    }
  }
  return null;
}

async function advisory(event, plan, zulu, sync, fenix, read = local) {
  const query = 'query { dataRef { left: dataRef(name: "aircraft.mcdu1.display") { value } right: dataRef(name: "aircraft.mcdu2.display") { value } } }';
  const [state, screens] = await Promise.all([
    sync ? read(47820, '/copilote/etat') : null,
    fenix ? read(8083, '/graphql', { query }) : null
  ]);
  const atc = sameFlight(plan, state) ? state : null;
  const levels = ['left', 'right'].map(k => visibleStep(screens?.data?.dataRef?.[k]?.value, zulu, event.minutes || 0)).filter(Boolean);
  if (levels.some(alt => alt !== event.alt)) return { text: 'Écart entre le MCDU et SimBrief pour le palier à ' + event.ident + '. Vérifie le plan et la clairance.', voice: false };
  if (atc && (atc.phase !== 'cruise' || atc.clearedFt >= event.alt || atc.stepOffer || atc.expect)) return null;
  const when = event.type === 'stepSoon' && event.minutes > 0 ? ' dans environ ' + Math.max(1, Math.round(event.minutes)) + ' min' : '';
  return { text: 'SimBrief prévoit un palier à ' + event.ident + when + '. Seule la clairance du contrôle fait foi.', voice: event.type === 'stepSoon' };
}
module.exports = { advisory, visibleStep, readTrackerDeparture: () => local(47820, "/tracker/departure"),
  readTrackerTaxiArrival: () => local(47820, "/tracker/taxi-arrival") };
