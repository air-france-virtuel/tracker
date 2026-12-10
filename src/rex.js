'use strict';
// REX Atmos fermé tout seul quand MSFS se ferme (réglage « Fermer REX Atmos quand je ferme MSFS »).
// Sécurités : on vérifie d'abord que MSFS n'est vraiment plus lancé (pas une simple coupure de SimConnect),
// on ne ferme que les programmes dont le nom contient « Atmos », poliment d'abord, de force 5 s après s'ils restent.
const { execFile } = require('child_process');

const SIM_RE = /^FlightSimulator(2024)?\.exe$/i;
const REX_RE = /atmos/i;

// liste des programmes Windows lancés (noms des .exe)
function processes(run) {
  run = run || ((cb) => execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, cb));
  return new Promise((res) => run((err, out) => {
    if (err || !out) return res(null);
    res(String(out).split(/\r?\n/).map((l) => (/^"([^"]+)"/.exec(l) || [])[1]).filter(Boolean));
  }));
}
// noms des programmes REX Atmos à fermer (jamais le tracker ni MSFS)
function rexNames(list) {
  return [...new Set((list || []).filter((n) => REX_RE.test(n) && !SIM_RE.test(n) && !/tracker|electron/i.test(n)))];
}
async function closeRexIfSimGone(opts) {
  opts = opts || {};
  if (process.platform !== 'win32' && !opts.force) return { done: false, why: 'pas Windows' };
  const list = await processes(opts.run);
  if (!list) return { done: false, why: 'liste des programmes indisponible' };
  if (list.some((n) => SIM_RE.test(n))) return { done: false, why: 'MSFS encore lancé' };
  const names = rexNames(list);
  if (!names.length) return { done: false, why: 'REX Atmos pas lancé' };
  const kill = opts.kill || ((args) => new Promise((r) => execFile('taskkill', args, { windowsHide: true, timeout: 8000 }, () => r())));
  for (const n of names) await kill(['/IM', n, '/T']);
  setTimeout(async () => { // toujours là après 5 s : fermeture forcée
    const still = rexNames(await processes(opts.run));
    for (const n of still) await kill(['/IM', n, '/T', '/F']);
  }, opts.graceMs != null ? opts.graceMs : 5000);
  return { done: true, names };
}
module.exports = { closeRexIfSimGone, rexNames };
