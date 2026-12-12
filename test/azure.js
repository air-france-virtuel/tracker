'use strict';
// Voix Azure de Max : SSML français, PCM → Float32, cache, erreurs claires (clé refusée…)
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { AzureVoice, ssml, pcmToFloat } = require('../src/azure-voice');
const { speakable } = require('../src/voice');
assert.ok(/fr-FR-HenriNeural/.test(ssml('Salut', 'inconnue')) && /&lt;b&gt;/.test(ssml('<b>', 'fr-FR-DeniseNeural')));
assert.ok(/<lang xml:lang="fr-FR">/.test(ssml('Salut', 'fr-FR-RemyMultilingualNeural')));
const f = pcmToFloat(Buffer.from([0x00, 0x80, 0xff, 0x7f])); assert.strictEqual(f[0], -1); assert.ok(Math.abs(f[1] - 1) < 0.001);
assert.strictEqual(speakable('Landing lights on, 9,7 t, TOD dans 12 min.', true), 'Landing lights on, 9,7 tonnes, T O D dans 12 minutes.');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azure-'));
  let calls = 0, sent = null;
  const ok = async (u, o) => { calls++; sent = { u, o }; return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([0, 0, 0, 0x40]).buffer }; };
  const v = new AzureVoice(dir, { fetch: ok });
  const r = await v.speak('Bonjour', { key: 'cle-de-test', region: 'France Central', voice: 'fr-FR-DeniseNeural' });
  assert.strictEqual(r.sampleRate, 24000); assert.strictEqual(r.samples.length, 2);
  assert.ok(/^https:\/\/francecentral\.tts\.speech\.microsoft\.com\//.test(sent.u) && sent.o.headers['X-Microsoft-OutputFormat'] === 'raw-24khz-16bit-mono-pcm');
  await v.speak('Bonjour', { key: 'cle-de-test', region: 'francecentral', voice: 'fr-FR-DeniseNeural' }); assert.strictEqual(calls, 1, 'phrase déjà dite : en cache');
  const bad = new AzureVoice(dir, { fetch: async () => ({ ok: false, status: 401 }) });
  await assert.rejects(bad.speak('Autre', { key: 'x' }), /clé Azure refusée/);
  await assert.rejects(bad.speak('Autre', {}), /pas de clé/);
  console.log('VOIX AZURE : TOUS LES TESTS PASSENT');
})();
