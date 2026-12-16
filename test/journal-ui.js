'use strict';
// Parcours du panneau : utilise les identifiants du vrai écran, les gestionnaires du renderer et
// le vrai journal, avec le pont Electron/dialogue d'enregistrement simulé.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Journal } = require('../src/journal');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-journal-ui-'));
(async () => {
  const j = new Journal(dir, '1.2.1-test.10');
  j.add('pistes', 'EGCC 23L');
  const html = fs.readFileSync(path.join(__dirname, '../renderer/index.html'), 'utf8');
  const src = fs.readFileSync(path.join(__dirname, '../renderer/app.js'), 'utf8');
  const get = id => {
    assert.ok(html.includes('id="' + id + '"'), id);
    return els[id] || (els[id] = { addEventListener(type, cb) { this[type] = cb; }, showModal() { this.open = true; } });
  };
  const els = {};
  const out = path.join(dir,'export.txt');
  const afv = { journalRecent: async () => ({text:j.recent()}), journalExport: async () => { fs.writeFileSync(out, j.export()); return {ok:true}; } };
  vm.runInNewContext(src.slice(src.indexOf('async function refreshDiagnosticJournal()')), { afv, $: get });
  get('btnJournalView').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('journalDialog').open, true);
  assert.match(get('journalRecent').textContent, /EGCC 23L/);
  j.add('roulage', 'EGCC 23R guidage=false');
  await get('journalRefresh').click();
  assert.match(get('journalRecent').textContent, /EGCC 23R guidage=false/);
  await get('journalDialogExport').click();
  assert.match(get('journalDialogMsg').textContent, /Journal enregistré/);
  assert.match(fs.readFileSync(out,'utf8'), /Version 1\.2\.1-test\.10/);
  await get('btnJournal').click();
  assert.match(get('journalMsg').textContent, /Journal enregistré/);
  console.log('JOURNAL : AFFICHAGE ET EXPORT PASSENT');
})().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => fs.rmSync(dir,{recursive:true,force:true}));
