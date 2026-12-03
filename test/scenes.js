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
fs.rmSync(root, { recursive: true, force: true });
console.log('SCÈNES : TOUS LES TESTS PASSENT');
