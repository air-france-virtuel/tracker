'use strict';
// Voix de Max : textes rendus prononçables (heures, niveaux, pistes)
const assert = require('assert');
const { speakable } = require('../src/voice');
assert.strictEqual(speakable('Départ prévu à 15H.'), 'Départ prévu à 15 heures.');
assert.strictEqual(speakable('Arrivée prévue vers 12h28 UTC, dans 2 h 50.'), 'Arrivée prévue vers 12 heures 28 UTC, dans 2 heures 50.');
assert.strictEqual(speakable('départ prévu 11:45Z'), 'départ prévu 11 heures 45 UTC');
assert.strictEqual(speakable('Il est 1h05 UTC.'), 'Il est 1 heure 5 UTC.');
assert.strictEqual(speakable('vers 15h00 UTC'), 'vers 15 heures UTC');
assert.strictEqual(speakable('Palier : monte au FL370.'), 'Palier : monte au niveau trois sept zéro.');
assert.strictEqual(speakable('piste 27L'), 'piste deux sept gauche');
assert.strictEqual(speakable('METAR de LFMN : CAVOK.'), 'métar de LFMN : CAVOK.');
assert.strictEqual(speakable('Charge ton plan SimBrief.'), 'Charge ton plan simebrif.');
// taxiways et portes en alphabet aéronautique
assert.strictEqual(speakable('Dans 100 mètres, tourne à gauche sur B, puis à droite sur C.'), 'Dans 100 mètres, tourne à gauche sur Bravo, puis à droite sur Charlie.');
assert.strictEqual(speakable('Je te guide jusqu’à la porte A12. Roule sur A.'), 'Je te guide jusqu\'à la porte Alfa 12. Roule sur Alfa.');
assert.strictEqual(speakable('via G4, GE6, E jusqu’au parking F23.'), 'via Golf 4, Golf Echo 6, Echo jusqu\'au parking Foxtrot 23.');
assert.strictEqual(speakable('QNH 1018 sur LPMA.'), 'QNH 1018 sur LPMA.');
assert.strictEqual(speakable('Autobrake medium.'), 'ôtô brèque médium.');
assert.strictEqual(speakable('Landing lights off.'), 'landigue laïtse ofe.');
assert.strictEqual(speakable('Nice dans 52 min, descente dans 1 min.'), 'Nice dans 52 minutes, descente dans 1 minute.');
assert.strictEqual(speakable('1500 ft/min'), '1500 pieds par minute');
assert.strictEqual(speakable('Flaps full.'), 'flapse foule.');
assert.strictEqual(speakable('Squawk 4521 set.'), 'scouôk 4 5 2 1 sète.');
assert.strictEqual(speakable('Positive climb.'), 'pozitive claïme.');
assert.strictEqual(speakable('environ 953 m. Dans 100 mètres. 1,2 km.'), 'environ 953 mètres. Dans 100 mètres. 1,2 kilomètres.');
assert.strictEqual(speakable('Nose light T.O.'), 'nôze laïte ti-o.');
assert.ok(/star GALD 1 Alfa/.test(speakable('STAR GALD1A.')));
console.log('VOIX DE MAX : TOUS LES TESTS PASSENT');
