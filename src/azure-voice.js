'use strict';
// Voix de Max en qualité Microsoft Azure (réglage « Voix Azure ») : plus naturelle que la voix installée sur le PC.
// La clé Azure du pilote reste sur son PC (réglages), jamais dans le journal de bugs. Sans clé ou en cas d'échec,
// le tracker reprend la voix installée (Pierre). Audio en PCM 24 kHz : mêmes lèvres qui bougent qu'avec Pierre.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VOICES = [
  { id: 'fr-FR-HenriNeural', name: 'Henri (homme)' },
  { id: 'fr-FR-RemyMultilingualNeural', name: 'Rémy (homme, multilingue)' },
  { id: 'fr-FR-AlainNeural', name: 'Alain (homme)' },
  { id: 'fr-FR-ClaudeNeural', name: 'Claude (homme)' },
  { id: 'fr-FR-JeromeNeural', name: 'Jérôme (homme)' },
  { id: 'fr-FR-DeniseNeural', name: 'Denise (femme)' },
  { id: 'fr-FR-VivienneMultilingualNeural', name: 'Vivienne (femme, multilingue)' }
];
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
function ssml(text, voice) {
  const v = VOICES.some((x) => x.id === voice) ? voice : VOICES[0].id;
  const inner = '<prosody rate="+4%">' + esc(text) + '</prosody>';
  const body = /Multilingual/.test(v) ? '<lang xml:lang="fr-FR">' + inner + '</lang>' : inner;
  return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="fr-FR"><voice name="' + v + '">' + body + '</voice></speak>';
}
// PCM 16 bits → Float32 (-1..1)
function pcmToFloat(buf) {
  const n = Math.floor(buf.length / 2), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(i * 2) / 32768;
  return out;
}

class AzureVoice {
  constructor(dir, opts) { this.dir = path.join(dir, 'voix-azure'); this.fetch = (opts && opts.fetch) || globalThis.fetch; this.error = ''; }
  // → { samples, sampleRate } ; lève une erreur claire (clé refusée, quota, réseau)
  async speak(text, o) {
    const key = String((o && o.key) || '').trim(), region = String((o && o.region) || 'francecentral').trim().toLowerCase().replace(/\s+/g, '');
    if (!key) throw new Error('pas de clé Azure');
    const body = ssml(text, o && o.voice);
    const id = crypto.createHash('sha1').update(region + body).digest('hex');
    const file = path.join(this.dir, id + '.pcm');
    let pcm = null;
    try { pcm = fs.readFileSync(file); } catch (e) { /* pas encore en cache */ }
    if (!pcm) {
      const r = await this.fetch('https://' + region + '.tts.speech.microsoft.com/cognitiveservices/v1', {
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'raw-24khz-16bit-mono-pcm', 'User-Agent': 'Tracker-LAT' },
        body, signal: AbortSignal.timeout(15000)
      });
      if (!r.ok) throw new Error(r.status === 401 ? 'clé Azure refusée (vérifie la clé et la région)' : r.status === 429 ? 'quota Azure atteint pour le moment' : 'Azure a répondu ' + r.status);
      pcm = Buffer.from(await r.arrayBuffer());
      try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(file, pcm); } catch (e) { /* cache facultatif */ }
    }
    return { samples: pcmToFloat(pcm), sampleRate: 24000, playbackRate: 1 };
  }
}
module.exports = { AzureVoice, VOICES, ssml, pcmToFloat };
