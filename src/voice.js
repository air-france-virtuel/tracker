'use strict';
// Voix de Max : « Pierre 25 ans », synthèse vocale française hors ligne.
// Voix Piper fr_FR « upmc » (locuteur Pierre), exécutée avec sherpa-onnx.
// L'archive (environ 80 Mo, 92 Mo une fois installée) est téléchargée une seule fois dans le dossier de l'utilisateur.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const ARCHIVE_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-fr_FR-upmc-medium.tar.bz2';
const ARCHIVE_SIZE = 80422639;
const ARCHIVE_SHA256 = 'e9830a331a16f6cc5ef3116a287065e015d3495c3f56b974889a266da7f89a7f';
const MODEL = 'fr_FR-upmc-medium.onnx';
const IDLE_MS = 3 * 60000;

// « Pierre 25 ans » : locuteur Pierre (n° 1), joué 10 % plus aigu et plus vif pour un copilote de 25 ans.
const VOICE = { sid: 1, speed: 1.0, playbackRate: 1.10 };
const OLD_KOKORO = 'kokoro-v1.0.onnx'; // ancienne voix (325 Mo) : supprimée à l'installation de Pierre

// ---------- texte → phrase prononçable ----------
const DIGITS = ['zéro', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf'];
const spellDigits = (s) => s.split('').map((d) => DIGITS[+d]).join(' ');
// « 1 heure », « 15 heures 05 » (minutes lues sans le zéro), « midi » et « minuit » restent des heures normales
function heures(h, m) {
  const n = +h, mm = m == null ? 0 : +m;
  return n + (n <= 1 ? ' heure' : ' heures') + (mm ? ' ' + mm : '');
}
// « GE6 » → « Golf Echo 6 »
const NATO = { A: 'Alfa', B: 'Bravo', C: 'Charlie', D: 'Delta', E: 'Echo', F: 'Foxtrot', G: 'Golf', H: 'Hôtel', I: 'India', J: 'Juliett', K: 'Kilo', L: 'Lima', M: 'Mike', N: 'November', O: 'Oscar', P: 'Papa', Q: 'Québec', R: 'Roméo', S: 'Sierra', T: 'Tango', U: 'Uniform', V: 'Victor', W: 'Whisky', X: 'X-ray', Y: 'Yankee', Z: 'Zoulou' };
function nato(tok) { const m = /^([A-Z]+)(\d*)$/.exec(tok); return m ? m[1].split('').map((c) => NATO[c]).join(' ') + (m[2] ? ' ' + m[2] : '') : tok; }
// Annonces du copilote en anglais (comme dans le cockpit) : écrites pour que la voix française les dise à l'anglaise
const EN_CALLS = [
  [/\bGo around, positive climb\b/g, 'gô araounde, pozitive claïme'], [/\bPositive climb\b/g, 'pozitive claïme'],
  [/\bPassing flight level one hundred\b/g, 'passingue flaïte lèvel ouane honedrède'], [/\bFlight level one hundred\b/g, 'flaïte lèvel ouane honedrède'],
  [/\bOne thousand to go\b/g, 'ouane tâouzande tou gô'], [/\bTransition level, QNH\b/g, 'trannezichone lèvel, Q N H'],
  [/\bTwo thousand five hundred\b/g, 'tou tâouzande faïve honedrède'], [/\bOne thousand, not stabilized\. Go around\?/g, 'ouane tâouzande, notte stébilaïzde. Gô araounde ?'],
  [/\bOne thousand, stabilized\b/g, 'ouane tâouzande, stébilaïzde'], [/\bFive hundred\b/g, 'faïve honedrède'], [/\bOne hundred above\b/g, 'ouane honedrède abeuve'],
  [/\bMinimum\b/g, 'minimome'], [/\bSeventy knots\b/g, 'sèveunti notse'],
  [/\bGround spoilers (armed|disarmed)\b/g, (_m, w) => 'graounde spoïleurz ' + (w === 'armed' ? 'armde' : 'disarmde')], [/\bSpoilers\.$/g, 'spoïleurz.'],
  [/\bLanding lights (on|off)\b/g, (_m, w) => 'lèndinng laïte ' + (w === 'on' ? 'onne' : 'ofe')],
  [/\bRunway turn off lights (on|off)\b/g, (_m, w) => 'reunouè teurne ofe laïtse ' + (w === 'on' ? 'onne' : 'ofe')],
  [/\bStrobes (on|auto)\b/g, (_m, w) => 'strôbze ' + (w === 'on' ? 'onne' : 'ôtô')], [/\bBeacon (on|off)\b/g, (_m, w) => 'bicone ' + (w === 'on' ? 'onne' : 'ofe')],
  [/\bTCAS TA\/RA\b/g, 'ti-kasse ti-é ar-é'], [/\bTCAS standby\b/g, 'ti-kasse stannebaï'], [/\bTransponder auto\b/g, 'trannesepondeur ôtô'],
  [/\bRefueling, boarding and baggage complete\b/g, 'rifiouelinng, bôrdinng ènde bagaidje compliite'],
  [/\bRefueling complete, seat belts on\b/g, 'rifiouelinng compliite, sîte bèltse onne'], [/\bRefueling\b/g, 'rifiouelinng'], [/\bSeat belts (on|off)\b/g, (_m, w) => 'sîte bèltse ' + (w === 'on' ? 'onne' : 'ofe')],
  [/\bAPU (start|off|master on|bleed off)\b/g, (_m, w) => 'A P U ' + ({ start: 'starte', off: 'ofe', 'master on': 'masteur onne', 'bleed off': 'blide ofe' })[w]],
  [/\bAutobrake (max|low|medium)\b/g, (_m, w) => 'ôtô brèque ' + ({ max: 'max', low: 'lo', medium: 'médium' })[w]],
  [/\bQNH set\b/g, 'Q N H sète'], [/\bQNH (\d{4}) set(, both sides)?/g, (_m, n, b) => 'Q N H ' + n + ' sète' + (b ? ', bôte saïdze' : '')], [/\bStandard set\b/g, 'standarde sète'], [/\bSquawk ([0-7]{4}) set\b/g, (_m, c) => 'scouôk ' + c.split('').join(' ') + ' sète'],
  [/\bFlaps (zero|one|two|three|full)\b/g, (_m, w) => 'flapse ' + ({ zero: 'ziro', one: 'ouane', two: 'tou', three: 'tri', full: 'foule' })[w]],
  [/\bGear down\b/g, 'guire daoune']
];
// neural : voix Azure (elle lit bien l'anglais) → sans les prononciations « à la française » prévues pour Pierre
function speakable(text, neural) {
  const raw = String(text || '');
  if (neural) return speakNeural(raw);
  return EN_CALLS.reduce((s, [re, by]) => s.replace(re, by), raw)
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    // masses : « 9,7 t » → « 9,7 tonnes » (et pas la lettre T)
    .replace(/(\d) ?t\b(?![-'’])/g, '$1 tonnes')
    // heures : « 15h », « 12h28 UTC », « 11:45Z », durées « 4 h 15 » → « 15 heures », « 12 heures 28 UTC »…
    .replace(/\b(\d{1,2}):(\d{2})\s?Z\b/g, (_m, h, m) => heures(h, m) + ' UTC')
    .replace(/\b(\d{1,2})\s?[hH]\s?(\d{2})\b/g, (_m, h, m) => heures(h, m))
    .replace(/\b(\d{1,2})\s?[hH]\b(?!\d)/g, (_m, h) => heures(h))
    .replace(/\bFL\s?(\d{2,3})\b/g, (_m, n) => 'niveau ' + spellDigits(n))
    .replace(/\b(?:piste|RWY)\s+(\d{2})([LRC]?)\b/gi, (_m, n, s) => 'piste ' + spellDigits(n) + (s ? { L: ' gauche', R: ' droite', C: ' centre' }[s.toUpperCase()] : ''))
    .replace(/\b(0[1-9]|[12]\d|3[0-6])([LRC])\b/g, (_m, n, s) => n + { L: ' gauche', R: ' droite', C: ' centre' }[s]) // « la 27L » sans le mot piste
    // taxiways et portes en alphabet aéronautique : « sur B » → « sur Bravo », « porte A12 » → « porte Alfa 12 »
    .replace(/\b(sur|via|porte|place|parking|stand|arrêt|taxiway)\s+([A-Z]{1,3}\d{0,3}(?:(?:\s*,\s*|\s+(?:et|puis|à)\s+)[A-Z]{1,3}\d{0,3})*)(?![\w’'])/g, (_m, w, list) => w + ' ' + list.replace(/[A-Z]{1,3}\d{0,3}/g, nato))
    .replace(/(\d)\s?ft\/min\b/g, '$1 pieds par minute')
    .replace(/(\d)\s?ft\b/g, '$1 pieds')
    .replace(/(\d)\s?kt\b/g, '$1 nœuds')
    .replace(/(\d)\s?NM\b/g, '$1 nautiques')
    .replace(/\b(\d+)\s?min\b(?!\s*\/)/g, (_m, n) => n + (+n <= 1 ? ' minute' : ' minutes')) // « 12 min » → « 12 minutes »
    .replace(/(\d)\s?km(?![\wÀ-ÿ])/g, '$1 kilomètres')
    .replace(/(\d)\s?m(?![\wÀ-ÿ²³])/g, '$1 mètres') // « 953 m » → « 953 mètres »
    .replace(/(\d)\s?°/g, '$1 degrés')
    .replace(/(\d)\s?%/g, '$1 pour cent')
    .replace(/(\d)\s(?=\d{3}\b)/g, '$1') // 10 000 → 10000
    .replace(/\bMETARS?\b/g, 'métar') // « métar », pas M-E-T-A-R
    .replace(/\bSim\s?Brief\b/gi, 'simebrif') // « simebrif », pas « simbriefe »
    .replace(/\bFMS\b/g, 'F M S')
    .replace(/\bbeacons?\b/gi, 'bicones') // « bicone », comme en anglais
    .replace(/\bNose light (taxi|T\.O|off)\b/g, (_m, w) => 'nôze laïte ' + ({ taxi: 'taxi', 'T.O': 'ti-o', off: 'ofe' })[w]) // à l'anglaise, comme dans le cockpit
    .replace(/\bauto-?brakes?\b/gi, 'auto brèque') // comme en anglais, pas « auto-brak »
    .replace(/\bMEDIUM\b/g, 'médium').replace(/\bLOW\b/g, 'lo').replace(/\bMAX\b/g, 'max')
    .replace(/\b(transpondeur(?: sur)?|squawk)\s+([0-7]{4})\b/gi, (_m, w, c) => w + ' ' + c.split('').join(' ')) // « 4 5 2 1 », pas « quatre mille… »
    .replace(/\bILS\b/g, 'I L S') // pas « ils »
    .replace(/\bRNAV\b/g, 'ère-nav')
    .replace(/\bDME\b/g, 'D M E')
    .replace(/\bSTAR\b/g, 'star')
    .replace(/\b([A-Z]{2,5})(\d)([A-Z])\b/g, (_m, a, n, l) => a + ' ' + n + ' ' + NATO[l]) // STAR « GALD1A » → « GALD 1 A »
    .replace(/\bTOD\b/g, 'tode') // « tod » en un seul mot, pas T-O-D
    .replace(/[→·•]/g, ',')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function speakNeural(raw) {
  return raw.replace(/<[^>]+>/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/(\d) ?t\b(?![-'’])/g, '$1 tonnes')
    .replace(/\b(\d{1,2}):(\d{2})\s?Z\b/g, (_m, h, m) => heures(h, m) + ' UTC')
    .replace(/\bFL\s?(\d{2,3})\b/g, (_m, n) => 'niveau ' + spellDigits(n))
    .replace(/\b(?:piste|RWY)\s+(\d{2})([LRC]?)\b/gi, (_m, n, s) => 'piste ' + spellDigits(n) + (s ? { L: ' gauche', R: ' droite', C: ' centre' }[s.toUpperCase()] : ''))
    .replace(/\b(0[1-9]|[12]\d|3[0-6])([LRC])\b/g, (_m, n, s) => n + { L: ' gauche', R: ' droite', C: ' centre' }[s]) // « la 27L » sans le mot piste
    .replace(/(\d)\s?ft\/min\b/g, '$1 pieds par minute').replace(/(\d)\s?ft\b/g, '$1 pieds')
    .replace(/(\d)\s?kt\b/g, '$1 nœuds').replace(/(\d)\s?NM\b/g, '$1 nautiques')
    .replace(/\b(\d+)\s?min\b(?!\s*\/)/g, (_m, n) => n + (+n <= 1 ? ' minute' : ' minutes'))
    .replace(/(\d)\s?km(?![\wÀ-ÿ])/g, '$1 kilomètres').replace(/(\d)\s?m(?![\wÀ-ÿ²³])/g, '$1 mètres')
    .replace(/(\d)\s?°/g, '$1 degrés').replace(/(\d)\s?%/g, '$1 pour cent')
    .replace(/\bTOD\b/g, 'T O D')
    .replace(/[→·•]/g, ',').replace(/\s+/g, ' ').trim();
}

// ---------- installation : archive .tar.bz2 lue en flux, vérifiée, extraite dans le dossier de la voix ----------
async function extractAll(input, dir, onBytes) {
  const { Readable } = require('stream');
  const bz2 = require('unbzip2-stream');
  const tar = require('tar-stream');
  const ex = tar.extract();
  const hash = crypto.createHash('sha256');
  let size = 0;
  const done = new Promise((resolve, reject) => {
    ex.on('entry', (h, stream, next) => {
      stream.on('error', reject); // archive coupée : erreur propre, pas de plantage
      // on enlève le premier dossier de l'archive (vits-piper-fr_FR-upmc-medium/)
      const rel = h.name.split('/').slice(1).join('/');
      if (!rel || h.type !== 'file' || rel.split('/').includes('..')) { stream.on('end', next); stream.resume(); return; }
      if (!(rel === MODEL || rel === 'tokens.txt' || rel.startsWith('espeak-ng-data/'))) { stream.on('end', next); stream.resume(); return; }
      const dest = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const out = fs.createWriteStream(dest);
      stream.pipe(out);
      out.on('error', reject);
      out.on('finish', next);
    });
    ex.on('finish', resolve);
    ex.on('error', reject);
  });
  const src = input.on ? input : Readable.from(input);
  src.on('data', (c) => { hash.update(c); size += c.length; if (onBytes) onBytes(c.length); });
  const unz = bz2();
  let fail = null;
  const stop = (e) => { if (!fail) { fail = e; ex.destroy(e); } };
  unz.on('error', stop);
  src.on('error', stop);
  src.pipe(unz).pipe(ex);
  try { await done; } catch (e) { throw new Error('Téléchargement de la voix interrompu. Réessaie.'); }
  if (size !== ARCHIVE_SIZE || hash.digest('hex') !== ARCHIVE_SHA256) throw new Error('Fichier de voix incomplet ou modifié. Réessaie.');
}

// ---------- moteur ----------
class MaxVoice extends EventEmitter {
  constructor(dir, opts) {
    super();
    this.dir = dir;
    this.voice = Object.assign({}, VOICE, opts || {});
    this.home = path.join(dir, 'pierre');
    this.modelPath = path.join(this.home, MODEL);
    this.okFile = path.join(this.home, 'installe.ok');
    this.tts = null;
    this.downloading = null;
    this.state = { installed: this.isInstalled(), downloading: false, percent: 0, error: '' };
  }

  isInstalled() { return fs.existsSync(this.okFile) && fs.existsSync(this.modelPath); }
  status() { return Object.assign({}, this.state, { installed: this.isInstalled(), sizeMb: Math.round(ARCHIVE_SIZE / 1e6), name: 'Pierre 25 ans' }); }

  async download(url) {
    if (this.isInstalled()) return this.status();
    if (this.downloading) return this.downloading;
    this.downloading = (async () => {
      const tmp = this.home + '.part';
      Object.assign(this.state, { downloading: true, percent: 0, error: '' });
      this.emit('status', this.status());
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        const r = await fetch(url || ARCHIVE_URL);
        if (!r.ok || !r.body) throw new Error('Téléchargement refusé (' + r.status + ').');
        const { Readable } = require('stream');
        let got = 0, lastPct = -1;
        await extractAll(Readable.fromWeb(r.body), tmp, (n) => {
          got += n;
          const pct = Math.min(99, Math.floor((got / ARCHIVE_SIZE) * 100));
          if (pct !== lastPct) { lastPct = pct; this.state.percent = pct; this.emit('status', this.status()); }
        });
        fs.writeFileSync(path.join(tmp, 'installe.ok'), new Date().toISOString());
        fs.rmSync(this.home, { recursive: true, force: true });
        fs.renameSync(tmp, this.home);
        try { fs.unlinkSync(path.join(this.dir, OLD_KOKORO)); } catch (e) { /* pas d'ancienne voix */ }
        Object.assign(this.state, { downloading: false, percent: 100 });
      } catch (e) {
        fs.rmSync(tmp, { recursive: true, force: true });
        Object.assign(this.state, { downloading: false, percent: 0, error: String((e && e.message) || e) });
      } finally {
        this.downloading = null;
        this.emit('status', this.status());
      }
      return this.status();
    })();
    return this.downloading;
  }

  // Quand Max ne parle plus depuis quelques minutes (croisière), la voix est retirée de la mémoire.
  keepAlive() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.unload(), IDLE_MS);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }
  unload() { clearTimeout(this.idleTimer); this.tts = null; }

  remove() {
    this.unload();
    fs.rmSync(this.home, { recursive: true, force: true });
    try { fs.unlinkSync(path.join(this.dir, OLD_KOKORO)); } catch (e) { /* rien */ }
    this.state.percent = 0;
    return this.status();
  }

  async load() {
    if (this.tts) return;
    if (!this.isInstalled()) throw new Error('La voix de Max n’est pas installée.');
    for (const f of [this.modelPath, path.join(this.home, 'tokens.txt'), path.join(this.home, 'espeak-ng-data', 'phontab')]) {
      if (!fs.existsSync(f)) throw new Error('fichier de voix manquant : ' + path.basename(f) + ' (supprime la voix puis réinstalle-la)');
    }
    let sherpa;
    try { sherpa = require('sherpa-onnx-node'); } catch (e) { throw new Error('moteur de voix introuvable : ' + ((e && e.message) || e)); }
    this.tts = new sherpa.OfflineTts({
      model: { vits: { model: this.modelPath, tokens: path.join(this.home, 'tokens.txt'), dataDir: path.join(this.home, 'espeak-ng-data') }, numThreads: 2, provider: 'cpu' },
      maxNumSentences: 2
    });
    this.keepAlive();
  }

  // Renvoie l'audio (Float32) et la vitesse de lecture à appliquer (Pierre rajeuni).
  async speak(text) {
    await this.load();
    this.keepAlive();
    const t = speakable(text);
    if (!t) return null;
    // enableExternalBuffer: false — Electron (le tracker) refuse les tampons « externes » : l'audio est copié
    const a = this.tts.generate({ text: t, sid: this.voice.sid, speed: this.voice.speed, enableExternalBuffer: false });
    if (!a || !a.samples || !a.samples.length) throw new Error('le moteur de voix n’a produit aucun son (sherpa-onnx ' + sherpaVersion() + ')');
    return { sampleRate: a.sampleRate, playbackRate: this.voice.playbackRate, samples: trim(a.samples, a.sampleRate) };
  }
}

function sherpaVersion() { try { return require('sherpa-onnx-node/package.json').version; } catch (e) { return '?'; } }

// Retire le silence au début et à la fin.
function trim(a, rate) {
  const th = 0.01, k = (rate || 22050) / 24000;
  let s = 0; let e = a.length - 1;
  while (s < e && Math.abs(a[s]) < th) s++;
  while (e > s && Math.abs(a[e]) < th) e--;
  s = Math.max(0, s - Math.round(480 * k)); e = Math.min(a.length, e + Math.round(2400 * k));
  return Float32Array.from(a.subarray(s, e));
}

module.exports = { MaxVoice, speakable, extractAll, ARCHIVE_URL };
