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
console.log('VOIX DE MAX : TOUS LES TESTS PASSENT');
