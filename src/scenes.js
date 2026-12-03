'use strict';
// Scènes des aéroports du jour, activées toutes seules dans le dossier Community de MSFS 2024, comme MSFS Addons Linker :
// un lien (jonction Windows) dans Community pointe vers le dossier de la scène dans ta bibliothèque.
// - la bibliothèque est retrouvée grâce aux liens déjà créés par Addons Linker (ou choisie dans les Réglages)
// - une scène correspond à un aéroport si son code OACI est dans le nom du dossier ou le titre du manifest.json
// - le tracker ne retire QUE les liens qu'il a créés lui-même ; il ne supprime jamais un vrai dossier.
const fs = require('fs');
const path = require('path');
const os = require('os');

// Dossier Community de MSFS 2024 (Steam ou Microsoft Store), d'après UserCfg.opt (InstalledPackagesPath)
function communityDir(env) {
  env = env || process.env;
  const cands = [
    path.join(env.APPDATA || '', 'Microsoft Flight Simulator 2024', 'UserCfg.opt'),
    path.join(env.LOCALAPPDATA || '', 'Packages', 'Microsoft.Limitless_8wekyb3d8bbwe', 'LocalCache', 'UserCfg.opt')
  ];
  for (const f of cands) {
    try {
      const m = /InstalledPackagesPath\s+"([^"]+)"/.exec(fs.readFileSync(f, 'utf8'));
      if (m) { const c = path.join(m[1], 'Community'); if (fs.existsSync(c)) return c; }
    } catch (e) { /* pas cette version */ }
  }
  return null;
}

const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; } };
const target = (p) => { try { return path.resolve(path.dirname(p), fs.readlinkSync(p)); } catch (e) { return null; } };

// Bibliothèques : dossiers parents des scènes déjà liées dans Community (par Addons Linker), + celles choisies
function libraries(community, extra) {
  const out = new Set((extra || []).filter(Boolean));
  try {
    for (const n of fs.readdirSync(community)) {
      const p = path.join(community, n);
      if (!isLink(p)) continue;
      const t = target(p);
      if (t) out.add(path.dirname(t));
    }
  } catch (e) { /* Community illisible */ }
  return [...out].filter((d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } });
}

// Paquets d'une bibliothèque (dossiers avec manifest.json), sur 4 niveaux au plus
function scan(roots) {
  const out = [], seen = new Set();
  const walk = (dir, depth) => {
    if (seen.has(dir) || depth > 4) return;
    seen.add(dir);
    let names; try { names = fs.readdirSync(dir); } catch (e) { return; }
    if (names.includes('manifest.json')) {
      let m = {}; try { m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^﻿/, '')); } catch (e) { /* manifest illisible */ }
      out.push({ dir, name: path.basename(dir), title: String(m.title || ''), type: String(m.content_type || '').toUpperCase() });
      return;
    }
    for (const n of names) { const p = path.join(dir, n); try { if (fs.statSync(p).isDirectory()) walk(p, depth + 1); } catch (e) { /* rien */ } }
  };
  for (const r of roots) walk(r, 0);
  return out;
}

// Scènes d'un aéroport : code OACI dans le nom du dossier ou le titre (mot entier), contenu SCENERY (ou non précisé)
function forIcao(pkgs, icao) {
  const re = new RegExp('(^|[^a-z0-9])' + String(icao).toLowerCase() + '([^a-z0-9]|$)');
  return pkgs.filter((p) => (p.type === 'SCENERY' || !p.type) && (re.test(p.name.toLowerCase()) || re.test(p.title.toLowerCase())));
}

// Active les scènes des aéroports : liens créés dans Community. Renvoie ce qui a été fait.
// mine : liens déjà créés par le tracker [{ link, target, icao }] (complété ici)
function activate(icaos, community, pkgs, mine) {
  const added = [], already = [], missing = [];
  for (const icao of [...new Set(icaos.filter(Boolean).map((x) => x.toUpperCase()))]) {
    const found = forIcao(pkgs, icao);
    if (!found.length) { missing.push(icao); continue; }
    for (const p of found) {
      const link = path.join(community, p.name);
      if (fs.existsSync(link) || isLink(link)) { already.push({ icao, name: p.name }); continue; } // déjà là (Addons Linker ou vraie copie) : on n'y touche pas
      try {
        fs.symlinkSync(p.dir, link, 'junction');
        mine.push({ link, target: p.dir, icao, name: p.name });
        added.push({ icao, name: p.name, title: p.title });
      } catch (e) { missing.push(icao + ' (' + p.name + ' : ' + ((e && e.code) || 'erreur') + ')'); }
    }
  }
  return { added, already, missing };
}

// Retire les liens créés par le tracker (sauf ceux des aéroports encore utiles). Jamais un vrai dossier.
function release(mine, keep) {
  const k = new Set((keep || []).map((x) => String(x).toUpperCase()));
  const removed = [], left = [];
  for (const r of mine || []) {
    if (k.has(r.icao)) { left.push(r); continue; }
    if (isLink(r.link) && target(r.link) === path.resolve(r.target)) {
      // jonction Windows : rmdir (non récursif) retire seulement le lien, jamais le contenu de la scène
      try { try { fs.unlinkSync(r.link); } catch (e) { fs.rmdirSync(r.link); } removed.push(r); } catch (e) { left.push(r); }
    } // lien déjà retiré ou remplacé par autre chose : on l'oublie sans rien toucher
  }
  return { removed, left };
}

module.exports = { communityDir, libraries, scan, forIcao, activate, release, isLink };
