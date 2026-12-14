'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');

const timeout = setTimeout(() => {
  console.error('Délai dépassé pendant le test de la carte Electron');
  app.exit(1);
}, 20000);

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, frame: false, useContentSize: true, width: 344, height: 360, webPreferences: {
    preload: path.join(__dirname, 'taxi-overlay-preload.cjs'),
    backgroundThrottling: false
  } });
  console.log('Fenêtre Electron créée');
  await win.loadFile(path.resolve(__dirname, '../renderer/taxi.html'));
  console.log('Interface de la carte chargée');
  const run = script => win.webContents.executeJavaScript(script);
  const view = await run(`(() => {
    const fire = window.taxiTest.fire;
    fire('taxi:data', {
      key: 1, title: 'Roulage au départ', sub: 'LFPG · piste 26R',
      vb: [-600, -430, 1200, 860], me: [0, 0], heading: 90, lw: 2, turnPoint: [100, 0],
      source: 'BeyondATC', legs: ['G4', 'G', 'TL1', 'E7', 'TL2', 'G'],
      guide: { id: 21, info: { text: 'Tourne à droite sur TL1', current: 'G', dist: 90, side: 'droite', point: { lat: 48, lon: 2 } } },
      svg: '<g class="lb taxi-own" data-t="translate(0 0)"><circle r="20"/></g>' +
        '<g class="lb taxi-tag" data-t="translate(0 0)"><rect x="-20" y="-10" width="40" height="20"/></g>'
    });
    const text = id => document.getElementById(id).textContent;
    const ownClear = document.querySelector('.taxi-tag').style.visibility === 'hidden';
    const rotation = document.getElementById('tmScene').getAttribute('transform');
    const upright = document.querySelector('.taxi-tag').getAttribute('transform');
    const turnMarked = !document.getElementById('tmTurn').hasAttribute('hidden');
    fire('taxi:guide', { id: 21, info: { text: 'Hors du tracé', offRoute: true } });
    const warning = document.getElementById('tmNext').dataset.status;
    const turnHidden = document.getElementById('tmTurn').hasAttribute('hidden');
    fire('taxi:guide', { id: 21, info: { text: 'Tourne à droite sur TL1' } });
    fire('taxi:guide', { id: 20, info: { text: 'Ancien trajet' } });
    const first = text('tmNextT');
    fire('taxi:guide', { id: 21, info: { text: 'Tourne à gauche sur E7', current: 'TL1', dist: 50, side: 'gauche' } });
    document.getElementById('tmOverview').click();
    const overview = document.getElementById('tmFollow').getAttribute('aria-pressed');
    const northUp = document.getElementById('tmScene').getAttribute('transform');
    document.getElementById('tmFollow').click();
    return { rotation, upright, turnMarked, turnHidden, warning, northUp, ownClear, first, next: text('tmNextT'), dist: text('tmNextD'), overview,
      follow: document.getElementById('tmFollow').getAttribute('aria-pressed'),
      width: innerWidth, height: innerHeight, mapHeight: document.getElementById('tmSvg').clientHeight,
      sections: [...document.getElementById('tmap').children].map(el => [el.className, Math.round(el.getBoundingClientRect().height)]),
      fits: document.querySelector('.lg').getBoundingClientRect().bottom <= innerHeight,
      source: text('tmSource') };
  })()`);
  assert.equal(view.rotation, 'rotate(-90 0 0)');
  assert.match(view.upright, /rotate\(90\)/);
  assert.equal(view.turnMarked, true);
  assert.equal(view.turnHidden, true);
  assert.equal(view.warning, 'warning');
  assert.equal(view.northUp, '');
  assert.equal(view.ownClear, true);
  assert.equal(view.first, 'Tourne à droite sur TL1');
  assert.equal(view.next, 'Tourne à gauche sur E7');
  assert.equal(view.dist, 'Dans 50 m');
  assert.equal(view.overview, 'false');
  assert.equal(view.follow, 'true');
  assert.ok(view.mapHeight >= Math.max(100, view.height * 0.39) && view.fits, JSON.stringify(view));
  assert.match(view.source, /BeyondATC/);
  console.log('Carte de roulage compacte : consigne, collision de libellés, vue d’ensemble et recentrage OK');
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { clearTimeout(timeout); console.error(error); app.exit(1); });
