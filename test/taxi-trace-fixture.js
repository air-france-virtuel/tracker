'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

function traceFixture(overviewWidth = 3400, exact = false) {
  const renderer = fs.readFileSync(require.resolve('../renderer/app.js'), 'utf8');
  const begin = renderer.indexOf('function taxiMarkup(');
  const end = renderer.indexOf('\n// Carte de roulage demandée', begin);
  assert(begin >= 0 && end > begin, 'fonction de rendu disponible');
  const draw = vm.runInNewContext('(' + renderer.slice(begin, end) + ')', {
    taxiProj: () => (y,x) => [x,y],
    taxiLivePosition: () => null,
    taxiDist: (a,b) => Math.hypot(a.lat-b.lat,a.lon-b.lon),
    esc: x => x
  });
  const coordinates = [[-1500,35],[-180,35],[-20,35],[0,45],[100,45],[180,80],[1200,80]];
  const path = coordinates.map(([lon,lat]) => ({lat,lon}));
  return draw({ways:[],rwy:'09R',route:{path,end:path.at(-1),approx:!exact}},
    [-overviewWidth/2,-1000,overviewWidth,2000],352,{compact:true});
}
module.exports = { traceFixture };
if (require.main === module) {
  const a = traceFixture(3400).match(/<polyline class="taxi-route-indicative"[^>]+>/)[0];
  const b = traceFixture(540).match(/<polyline class="taxi-route-indicative"[^>]+>/)[0];
  assert.equal(a,b,'même ligne et même épaisseur quelle que soit l’échelle de production');
  assert.match(a,/points="-1500 35 -180 35 -20 35 0 45 100 45 180 80 1200 80"/);
  assert.match(a,/vector-effect="non-scaling-stroke".*stroke-width="3".*stroke-linecap="butt".*stroke-dasharray="9 6"/);
  assert(!traceFixture(3400).includes('<path class="lb"'),'aucune flèche sur un tracé indicatif');
  assert.match(traceFixture(540,true),/class="taxi-route-confirmed"[^>]*stroke-width="4"/);
  console.log('Tracé compact : géométrie conservée, trait et tirets lisibles indépendamment du zoom');
}
