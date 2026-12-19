'use strict';
// Affected arrival route from ATC LAT's local SimConnect scenery, never from OpenStreetMap.
const { distM } = require('./roulage');

const norm = v => typeof v === 'string' ? v.toUpperCase().replace(/\s/g, '') : '';
const point = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
const name = v => typeof v === 'string' && v.length <= 24 && /^[\w ./'-]*$/.test(v);
function sceneArrivalRoute(data, plan, assigned, ap, own) {
  const match = (a,b) => !!norm(a) && norm(a) === norm(b);
  if (data?.app !== 'ATC' || data.schema !== 1 || data.source !== 'msfs' ||
      !match(plan?.callsign, data.callsign) || !match(plan?.origin?.icao, data.origin) ||
      !match(plan?.destination?.icao, data.dest) || !match(ap?.icao, data.dest) ||
      !Number.isFinite(plan.generatedAt) || plan.generatedAt <= 0 || data.generatedAt !== plan.generatedAt ||
      !/^[A-Z]?\d+$/.test(data.stand || '') || !match(assigned, data.stand) || !point(data.standPos) ||
      typeof data.standLinked !== 'boolean' || !Array.isArray(data.points) || !data.points.length ||
      data.points.length > 500 || !Array.isArray(data.names) || data.names.length !== data.points.length - 1 ||
      !data.names.every(name) || !point(own)) return null;
  const center = { lat: +ap.lat, lon: +ap.lon };
  if (!point(center) || distM(center, data.standPos) > 8000 || distM(center, own) > 8000 ||
      data.points.some(p => !point(p) || distM(center,p) > 8000)) return null;
  const park = { ...data.standPos, ref: data.stand, asked: true, gate: data.gate === true };
  const path = data.points.length === 1 ? [data.points[0], data.points[0]] : data.points;
  const end = path[path.length - 1];
  if (data.standLinked && distM(end, park) > 2) return null;
  if (!data.standLinked && distM(end, park) > 155) return null;
  const names = data.points.length === 1 ? [''] : data.names;
  const lengthM = Math.round(path.slice(1).reduce((sum,p,i) => sum + distM(path[i], p), 0));
  const legs = names.filter(Boolean).filter((x,i,a) => !i || x !== a[i-1]);
  const ways = Array.isArray(data.ways) ? data.ways.slice(0,180).filter(w => w && ['twy','lane'].includes(w.k) &&
    name(w.ref) && Array.isArray(w.g) && w.g.length === 2 &&
    w.g.every(p => Array.isArray(p) && p.length === 2 && point({lat:p[0],lon:p[1]}))) : [];
  return { ok: true, icao: data.dest, rwy: '', thr: null, toPark: true, center, ways, park, source: 'msfs',
    route: { ok: true, path, names, legs, lengthM, end, park, sceneStand: true, standLinked: data.standLinked },
    say: data.standLinked ? 'Poste ' + data.stand + ' : tracé de la scène MSFS.' :
      'Poste ' + data.stand + ' : la voie est tracée, mais le dernier raccord n’est pas confirmé. Suis le marquage au sol.' };
}
module.exports = { sceneArrivalRoute };
