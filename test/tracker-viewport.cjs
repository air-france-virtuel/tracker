'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');

const timeout = setTimeout(() => app.exit(1), 25000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, frame: false, useContentSize: true, width: 1100, height: 660,
    webPreferences: { backgroundThrottling: false }
  });
  await win.loadFile(path.join(__dirname, '../renderer/index.html'));
  const check = () => win.webContents.executeJavaScript(`(async () => {
    const byId = id => document.getElementById(id);
    const flush = async () => {
      trackerViewport.schedule();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
    const activate = async name => {
      document.querySelectorAll('.tab').forEach(tab => tab.classList.toggle('on', tab.id === 'tab-' + name));
      await flush();
    };
    const fits = element => {
      const bounds = element.getBoundingClientRect();
      return bounds.height > 0 && bounds.bottom <= innerHeight + 1 && bounds.right <= innerWidth + 1;
    };

    byId('pilot-access-admin').hidden = false;
    byId('pilot-access-list').replaceChildren(...Array.from({ length: 19 }, (_, i) => {
      const row = document.createElement('li');
      row.textContent = 'Pilote LAT' + (101 + i);
      return row;
    }));
    await activate('reglages');
    trackerViewport.reveal(byId('pilot-access-admin'));
    await flush();
    const admin = byId('pilot-access-admin');
    const before = admin.querySelector('li:not([data-fit-off])').textContent;
    admin.querySelector('.fit-list-pager button:last-child').click();
    await flush();
    const after = admin.querySelector('li:not([data-fit-off])').textContent;
    const profileFits = fits(admin) && fits(byId('btnSaveSettings'));
    const layout = () => {
      const content = document.querySelector('main');
      return content.scrollHeight <= content.clientHeight + 1 && document.documentElement.scrollHeight <= innerHeight + 1;
    };
    const fitsSettings = layout();

    byId('prep').hidden = true;
    byId('live').hidden = false;
    byId('strip').innerHTML = '<div><b>AFR321</b></div>' + '<div><span class="k">Niveau</span><div class="v">FL350</div></div>'.repeat(6);
    byId('phases').innerHTML = '<div class="ph"><i></i><span>En vol</span></div>'.repeat(9);
    byId('telem').innerHTML = '<div><span class="k">Altitude</span><div class="v">35 000 ft</div></div>'.repeat(12);
    await activate('vol');
    const dashboard = fits(byId('map')) && fits(byId('telem')) && fits(byId('maxSay')) && layout();
    if (!dashboard) throw new Error(JSON.stringify({
      viewport: [innerWidth, innerHeight],
      map: byId('map').getBoundingClientRect(),
      telem: byId('telem').getBoundingClientRect(),
      max: byId('maxSay').getBoundingClientRect(),
      layout: layout()
    }));
    const pages = byId('live').querySelector('.fit-sheet-pager');
    pages.querySelector('button:last-child').click();
    await flush();
    const flightPlan = fits(byId('profile')) && fits(byId('navlog').closest('.card')) && layout();
    return { before, after, profileFits, fitsSettings, dashboard, flightPlan };
  })()`);
  const result = await check();
  assert.deepEqual(result, {
    before: 'Pilote LAT101', after: 'Pilote LAT107',
    profileFits: true, fitsSettings: true, dashboard: true, flightPlan: true
  });
  win.setContentSize(360, 248);
  await win.loadFile(path.join(__dirname, '../renderer/brief.html'));
  const overlay = await win.webContents.executeJavaScript(`(async () => {
    const body = document.getElementById('body');
    body.innerHTML = Array.from({ length: 5 }, (_, i) =>
      '<section class="sec" style="min-height:110px">Étape ' + (i + 1) + '</section>').join('');
    const flush = async () => {
      trackerViewport.schedule();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
    await flush();
    body.querySelector('.fit-sheet-pager button:last-child').click();
    await flush();
    const visible = body.querySelector('.sec:not([data-fit-off])');
    return [visible.textContent, visible.getBoundingClientRect().bottom <= innerHeight,
      body.parentElement.scrollHeight <= body.parentElement.clientHeight + 1];
  })()`);
  assert.deepEqual(overlay, ['Étape 2', true, true]);
  console.log('Tracker sans défilement : tableau de vol, navlog, accès des pilotes et briefing détaché vérifiés');
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { clearTimeout(timeout); console.error(error); app.exit(1); });
