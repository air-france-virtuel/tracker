'use strict';
// Scènes des aéroports du jour activées / retirées dans Community, comme MSFS Addons Linker
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../src/scenes');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scenes-'));
const lib = path.join(root, 'Addons', 'Aeroports'), community = path.join(root, 'Packages', 'Community');
fs.mkdirSync(community, { recursive: true });
const pkg = (rel, m) => { const d = path.join(lib, rel); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'manifest.json'), '﻿' + JSON.stringify(m)); fs.writeFileSync(path.join(d, 'layout.json'), '{}'); return d; };
pkg('Europe/aerosoft-lfpg-paris', { title: 'Paris Charles de Gaulle', content_type: 'SCENERY' });
pkg('Espagne/mk-studios-gcts-tenerife', { title: 'Tenerife South', content_type: 'SCENERY' });
pkg('Portugal/madeira-scenery', { title: 'LPMA Madeira Airport', content_type: 'SCENERY' });
pkg('Avions/fnx-aircraft-320', { title: 'Fenix A320 LFPGX livery', content_type: 'AIRCRAFT' });
const deja = pkg('Europe/lfmn-nice', { title: 'Nice', content_type: 'SCENERY' });
// UserCfg.opt de MSFS 2024 (Steam)
const appdata = path.join(root, 'AppData');
fs.mkdirSync(path.join(appdata, 'Microsoft Flight Simulator 2024'), { recursive: true });
fs.writeFileSync(path.join(appdata, 'Microsoft Flight Simulator 2024', 'UserCfg.opt'), 'Version 1\nInstalledPackagesPath "' + path.join(root, 'Packages') + '"\n');
assert.strictEqual(S.communityDir({ APPDATA: appdata, LOCALAPPDATA: '' }), community);
// Addons Linker a déjà lié Nice : la bibliothèque est retrouvée par ce lien
fs.symlinkSync(deja, path.join(community, 'lfmn-nice'), 'junction');
const libs = S.libraries(community);
assert.deepStrictEqual(libs, [path.join(lib, 'Europe')]);
const pkgs = S.scan([lib]);
assert.strictEqual(pkgs.length, 5);
assert.deepStrictEqual(S.forIcao(pkgs, 'LFPG').map((p) => p.name), ['aerosoft-lfpg-paris'], 'livrée d’avion ignorée');
assert.deepStrictEqual(S.forIcao(pkgs, 'LPMA').map((p) => p.name), ['madeira-scenery'], 'code dans le titre');
// journée LFPG → GCTS → LPMA → LFMN
const mine = [];
const r = S.activate(['LFPG', 'GCTS', 'LPMA', 'LFMN', 'EGLL'], community, pkgs, mine);
assert.deepStrictEqual(r.added.map((a) => a.icao), ['LFPG', 'GCTS', 'LPMA']);
assert.deepStrictEqual(r.already.map((a) => a.icao), ['LFMN'], 'Nice déjà liée par Addons Linker : on n’y touche pas');
assert.deepStrictEqual(r.missing, ['EGLL']);
assert.ok(S.isLink(path.join(community, 'aerosoft-lfpg-paris')));
assert.ok(fs.existsSync(path.join(community, 'mk-studios-gcts-tenerife', 'layout.json')), 'la scène est visible dans Community');
// fin de journée : seuls les liens du tracker sont retirés, les scènes restent intactes
const out = S.release(mine, []);
assert.strictEqual(out.removed.length, 3);
assert.ok(!fs.existsSync(path.join(community, 'aerosoft-lfpg-paris')));
assert.ok(S.isLink(path.join(community, 'lfmn-nice')), 'lien d’Addons Linker gardé');
assert.ok(fs.existsSync(path.join(lib, 'Europe', 'aerosoft-lfpg-paris', 'layout.json')), 'scène intacte dans la bibliothèque');
// un vrai dossier à la place d'un lien n'est jamais supprimé
fs.mkdirSync(path.join(community, 'aerosoft-lfpg-paris'));
const out2 = S.release([{ link: path.join(community, 'aerosoft-lfpg-paris'), target: path.join(lib, 'Europe', 'aerosoft-lfpg-paris'), icao: 'LFPG' }], []);
assert.strictEqual(out2.removed.length, 0); assert.ok(fs.existsSync(path.join(community, 'aerosoft-lfpg-paris')));
// garder les aéroports encore utiles
const m2 = []; S.activate(['GCTS', 'LPMA'], community, pkgs, m2);
const out3 = S.release(m2, ['LPMA']); assert.deepStrictEqual(out3.removed.map((x) => x.icao), ['GCTS']); assert.deepStrictEqual(out3.left.map((x) => x.icao), ['LPMA']);
// conflits : scène LFPG du Marketplace (dossier Official) + LFPG dans le Community ; deux LPMA dans le Community
const off = (rel, m) => { const d = path.join(root, 'Packages', 'Official2024', 'OneStore', rel); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(m)); };
off('marketplace-lfpg-paris', { title: 'Paris CDG (Marketplace)', content_type: 'SCENERY', creator: 'Studio X' });
off('asobo-airport-lfpg', { title: 'LFPG base', content_type: 'SCENERY', creator: 'Asobo Studio' });
fs.rmdirSync(path.join(community, 'aerosoft-lfpg-paris'));
const m3 = []; S.activate(['LFPG'], community, pkgs, m3);
const autre = pkg('Portugal/lpma-autre', { title: 'Madeira autre', content_type: 'SCENERY' });
fs.symlinkSync(autre, path.join(community, 'lpma-autre'), 'junction');
// un correctif de scène (fix StaleXCorps) à côté de la scène LFPG : pas un doublon
fs.symlinkSync(pkg('Europe/stalexcorps-lfpg-fix', { title: 'LFPG Fix by StaleXCorps', content_type: 'SCENERY' }), path.join(community, 'stalexcorps-lfpg-fix'), 'junction');
const cf = S.conflicts(['LFPG', 'LPMA', 'GCTS'], path.join(root, 'Packages'));
assert.deepStrictEqual(cf.find((c) => c.icao === 'LFPG'), { icao: 'LFPG', kind: 'jeu', deactivate: ['LFPG base', 'Paris CDG (Marketplace)'], keep: ['Paris Charles de Gaulle'] }, 'scènes du jeu à désactiver, base Asobo comprise');
off('asobo-airport-gcts', { title: 'Tenerife Sur (base)', content_type: 'SCENERY', creator: 'Asobo Studio' });
assert.strictEqual(cf.find((c) => c.icao === 'LPMA').kind, 'community');
assert.ok(!cf.some((c) => c.icao === 'GCTS'), 'pas de scène GCTS dans le Community : pas de conflit');
const m5 = []; S.activate(['GCTS'], community, pkgs, m5);
const cg = S.conflicts(['GCTS'], path.join(root, 'Packages'));
assert.deepStrictEqual(cg, [{ icao: 'GCTS', kind: 'base', deactivate: ['Tenerife Sur (base)'], keep: ['Tenerife South'] }], 'scène de base Asobo de GCTS détectée');
// pas de 2e scène si une autre du même aéroport est déjà cochée dans Addons Linker
const m4 = []; const r4 = S.activate(['LPMA'], community, pkgs.filter((p) => p.name === 'madeira-scenery'), m4, { community: S.scan([community], 2) });
assert.strictEqual(r4.added.length, 0); assert.strictEqual(r4.already[0].name, 'lpma-autre');
fs.rmSync(root, { recursive: true, force: true });
console.log('SCÈNES : TOUS LES TESTS PASSENT');
