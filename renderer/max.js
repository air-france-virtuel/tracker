'use strict';
/* global afv, Micro */
// Le copilote par-dessus le simulateur : Max dessiné, sans fenêtre. Il parle en bulles BD avec sa voix,
// ses lèvres suivent le son (et se ferment dès qu'il se tait), il tend le bras quand il agit sur l'avion,
// et la carte de roulage s'ouvre à côté de lui quand BeyondATC donne le roulage.
// Tout vient du tracker principal (voix, données du vol) ; les clics lui sont renvoyés.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SVG = (p) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
const SPK = SVG('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>');
const MUTED = SVG('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M22 9l-6 6M16 9l6 6"/>');
const OK = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1B7A3E" stroke-width="3" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
// message où Max agit sur l'avion (il tend le bras), et action terminée (coche verte)
const ACT = /\b(je (règle|monte|descends|repasse|sors|rentre|mets|coupe|allume|éteins|arme|désarme)|j’ai (allumé|éteint|rallumé|réglé|armé|mis|coupé|sorti|rentré|désarmé)|réglée? au FCU|landing lights|flaps|gear (up|down)|spoilers|seat belts)\b/i;
const DONE = /\b(j’ai|réglée?|armés?|engagé|désarmés?)\b/i;
const RED = /^(attention|stop|alerte)\b/i;
const KEEP_MS = 90000; // une bulle disparaît après 1 min 30
const CPS = 26; // lettres par seconde quand Max n'a pas de voix (voix coupée ou pas installée)

let D = null; // dernières données du tracker
let speech = null; // voix en cours : { id, text, env, t0 }
const shown = new Map(); // bulle (clé) → { start, voiced } : moment où elle a commencé à s'écrire
let lastHtml = '';

afv.on('max:data', (d) => {
  D = d;
  if (d.speech && (!speech || speech.id !== d.speech.id)) speech = Object.assign({}, d.speech, { t0: performance.now() });
  if (!d.speech && speech) speech = null;
  $('mute').setAttribute('aria-pressed', String(!!d.muted));
  $('mute').innerHTML = d.muted ? MUTED : SPK;
  const pr = d.prompt;
  $('pr').hidden = !pr;
  if (pr) { $('prT').textContent = pr.text; $('prY').textContent = pr.yes; $('prN').textContent = pr.no; }
  taxiShow(d.taxi);
});

// bulles visibles : le message en cours puis les deux précédents (récents seulement)
function items() {
  if (!D) return [];
  const now = Date.now();
  const list = [];
  if (D.msg) list.push({ key: (D.msgAt || 0) + '|' + D.msg, text: D.msg, at: D.msgAt || now, cur: true });
  for (const h of (D.hist || []).slice(0, 2)) list.push({ key: (h.at || 0) + '|' + h.text, text: h.text, at: h.at || 0 });
  return list.filter((x) => x.cur ? (!x.at || now - x.at < KEEP_MS) : (x.at && now - x.at < KEEP_MS)).reverse();
}

// une image toutes les 40 ms : lèvres, bras, texte qui s'écrit au rythme de la voix
function frame() {
  const now = performance.now();
  let open = 0, ch = ' ', acting = false, talking = false;
  const html = items().map((it, i, arr) => {
    const me = /^Toi : /.test(it.text);
    const text = me ? it.text.slice(6) : it.text;
    let st = shown.get(it.key);
    if (!st) { st = { start: now, fresh: true }; shown.set(it.key, st); }
    let n = text.length, dots = false;
    if (!me && it.cur) {
      if (speech && speech.text === it.text) {
        // la voix dit ce message : le texte et la bouche suivent le son
        const t = (now - speech.t0) / 1000, dur = speech.env.length * 0.04;
        n = Math.round(text.length * Math.min(1, t / dur));
        open = speech.env[Math.floor(t / 0.04)] || 0;
        st.voiced = true;
      } else if (!st.voiced && !st.done) {
        const age = now - st.start;
        const waitVoice = D && D.voice && age < 4000; // la voix arrive en général en moins d'une seconde
        if (waitVoice) { n = 0; dots = true; } else {
          // pas de voix : Max écrit à un rythme normal, la bouche bouge avec les lettres
          const t0 = st.start + (D && D.voice ? 4000 : 0);
          n = Math.min(text.length, Math.round(((now - t0) / 1000) * CPS));
          if (n < text.length) open = /[aeiouyàâéèêîôù]/i.test(text[n] || '') ? 6 : 2; else st.done = true;
        }
      }
      if (n < text.length && !dots) { talking = true; ch = text[n] || ' '; }
      if (ACT.test(text) && (talking || dots)) acting = true;
    }
    const cls = 'bub' + (me ? ' me' : RED.test(text) ? ' red' : '') + (st.fresh ? ' new' : '');
    st.fresh = false;
    const op = i === arr.length - 1 ? 1 : i === arr.length - 2 ? 0.8 : 0.6;
    const body = dots ? '<span class="dots"><i></i><i></i><i></i></span>' : '<span>' + esc(text.slice(0, Math.max(1, n))) + '</span>';
    const tick = !me && !dots && n >= text.length && ACT.test(text) && DONE.test(text) ? OK : '';
    return '<div class="' + cls + '" style="opacity:' + op + '">' + tick + body + '</div>';
  }).join('');
  if (html !== lastHtml) { $('bubs').innerHTML = html; lastHtml = html; }
  for (const k of shown.keys()) if (!items().some((x) => x.key === k)) shown.delete(k);
  mouth(talking ? open : 0, ch);
  $('guy').classList.toggle('act', acting);
}
setInterval(frame, 40);

// bouche : forme selon la lettre, ouverture selon le volume ; fermée (petit sourire) dès que Max se tait
function mouth(open, ch) {
  const o = $('mOpen'), t = $('mTeeth'), s = $('mShut');
  ch = String(ch || ' ').toLowerCase();
  if (open <= 1 || 'mbp'.includes(ch)) {
    o.setAttribute('visibility', 'hidden'); t.setAttribute('visibility', 'hidden'); s.setAttribute('visibility', 'visible');
    s.setAttribute('d', open > 0 ? 'M95 121 H125' : 'M92 116 C100 128 120 128 128 116');
    return;
  }
  let m = [11, 7];
  if ('aàâ'.includes(ch)) m = [14, 13]; else if ('oôuù'.includes(ch)) m = [8, 11]; else if ('eéèêiîy'.includes(ch)) m = [15, 6];
  const k = open / 9, rx = Math.round(m[0] * (0.7 + 0.3 * k)), ry = Math.max(2, Math.round(m[1] * k));
  o.setAttribute('rx', rx); o.setAttribute('ry', ry); o.setAttribute('cy', 121 + Math.round(ry / 3)); o.setAttribute('visibility', 'visible');
  s.setAttribute('visibility', 'hidden');
  if (ry >= 10) { t.setAttribute('d', 'M' + (110 - rx + 4) + ' ' + (121 - ry + 4) + ' H' + (110 + rx - 4) + ' V' + (121 - ry + 8) + ' H' + (110 - rx + 4) + ' Z'); t.setAttribute('visibility', 'visible'); }
  else t.setAttribute('visibility', 'hidden');
}

// ---------- clics : seulement sur le copilote, ses bulles et la carte (ailleurs, ils passent au simulateur) ----------
let hover = false, drag = null;
document.addEventListener('mousemove', (e) => {
  const on = !!(e.target && e.target.closest && e.target.closest('.hit')) || !!drag;
  if (on !== hover) { hover = on; afv.maxAction({ type: 'mouse', on }); }
});
document.addEventListener('mouseleave', () => { if (hover && !drag) { hover = false; afv.maxAction({ type: 'mouse', on: false }); } });
// le copilote se déplace en le faisant glisser
$('guy').addEventListener('pointerdown', (e) => { drag = { x: e.screenX, y: e.screenY }; $('guy').setPointerCapture(e.pointerId); });
$('guy').addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
  if (dx || dy) { drag = { x: e.screenX, y: e.screenY }; afv.maxAction({ type: 'moveBy', dx, dy }); }
});
$('guy').addEventListener('pointerup', () => { if (drag) { drag = null; afv.maxAction({ type: 'moveBy', dx: 0, dy: 0, end: true }); } });

// ---------- carte de roulage (chemin tracé par le tracker, l'avion avance en direct) ----------
let tm = null; let tmBig = false;
function taxiShow(t) {
  if (!t) { if (tm) { tm = null; $('tmap').hidden = true; afv.maxAction({ type: 'taxiSize', on: false }); } return; }
  if (!tm || tm.key !== t.key) { tm = { key: t.key, vb: t.vb.slice() }; $('tmap').hidden = false; afv.maxAction({ type: 'taxiSize', on: true, big: tmBig }); }
  $('tmT').textContent = t.title || 'Carte de roulage'; $('tmS').textContent = t.sub || '';
  const svg = $('tmSvg');
  svg.innerHTML = t.svg; // dessin fait par le tracker (données OpenStreetMap, textes échappés)
  svg.setAttribute('viewBox', tm.vb.join(' '));
}
(function () {
  const svg = $('tmSvg');
  const toMap = (ev) => { const r = svg.getBoundingClientRect(), v = tm.vb; return [v[0] + ((ev.clientX - r.left) / r.width) * v[2], v[1] + ((ev.clientY - r.top) / r.height) * v[3]]; };
  svg.addEventListener('wheel', (ev) => {
    if (!tm) return; ev.preventDefault();
    const [mx, my] = toMap(ev), v = tm.vb, f = ev.deltaY > 0 ? 1.25 : 0.8;
    const w = Math.min(12000, Math.max(150, v[2] * f)), h = w * (v[3] / v[2]);
    tm.vb = [mx - (mx - v[0]) * (w / v[2]), my - (my - v[1]) * (h / v[3]), w, h]; svg.setAttribute('viewBox', tm.vb.join(' '));
  }, { passive: false });
  let dr = null;
  svg.addEventListener('pointerdown', (ev) => { if (!tm) return; dr = { x: ev.clientX, y: ev.clientY, vb: tm.vb.slice() }; svg.setPointerCapture(ev.pointerId); });
  svg.addEventListener('pointermove', (ev) => { if (!dr || !tm) return; const r = svg.getBoundingClientRect(); tm.vb = [dr.vb[0] - ((ev.clientX - dr.x) / r.width) * dr.vb[2], dr.vb[1] - ((ev.clientY - dr.y) / r.height) * dr.vb[3], dr.vb[2], dr.vb[3]]; svg.setAttribute('viewBox', tm.vb.join(' ')); });
  svg.addEventListener('pointerup', () => { dr = null; });
})();
$('tmX').addEventListener('click', () => afv.maxAction({ type: 'taxiClose' }));
$('tmTr').addEventListener('click', () => afv.maxAction({ type: 'taxiBig' }));
$('tmBig').addEventListener('click', () => { tmBig = !tmBig; $('tmBig').setAttribute('aria-pressed', String(tmBig)); afv.maxAction({ type: 'taxiSize', on: true, big: tmBig }); });
$('prY').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'yes' }));
$('prN').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'no' }));
$('mute').addEventListener('click', () => afv.maxAction({ type: 'mute' }));
$('close').addEventListener('click', () => afv.maxAction({ type: 'close' }));
$('mute').innerHTML = SPK;

// ---------- micro : on clique, on parle, Max répond ----------
let mic = null; let micBusy = false; let hintT = null;
const hint = (t, ms) => { clearTimeout(hintT); $('hint').hidden = !t; $('hint').textContent = t || ''; if (t && ms) hintT = setTimeout(() => { $('hint').hidden = true; }, ms); };
const micUi = (st, t, ms) => { $('mic').classList.toggle('rec', st === 'rec'); $('mic').classList.toggle('busy', st === 'busy'); $('mic').setAttribute('aria-pressed', String(st === 'rec')); hint(t, ms); };
function micSetup(st) {
  $('micSet').hidden = false;
  if (st.downloading) { $('micSetTx').textContent = 'Téléchargement de la reconnaissance vocale : ' + (st.percent || 0) + ' %. Tu peux continuer à voler.'; $('micDl').hidden = true; $('micNo').textContent = 'Masquer'; }
  else { $('micSetTx').textContent = (st.error ? 'Le téléchargement a échoué (' + st.error + '). ' : '') + 'Pour t’écouter, je dois télécharger la reconnaissance vocale (environ ' + (st.sizeMb || 640) + ' Mo, une seule fois). Elle fonctionne ensuite sans Internet.'; $('micDl').hidden = false; $('micDl').textContent = st.error ? 'Réessayer' : 'Télécharger'; $('micNo').textContent = 'Plus tard'; }
}
afv.on('ecoute:status', (st) => {
  if ($('micSet').hidden) return;
  if (st.installed && !st.downloading) { $('micSet').hidden = true; micUi('', 'C’est prêt : clique sur le micro et parle-moi.', 6000); } else micSetup(st);
});
$('micDl').addEventListener('click', () => { afv.ecouteDownload(); micSetup({ downloading: true, percent: 0 }); });
// filet de sécurité : on redemande l'état toutes les 3 secondes tant que l'encart est affiché
setInterval(async () => {
  if ($('micSet').hidden) return;
  const st = await afv.ecouteStatus();
  if (st.installed && !st.downloading) { $('micSet').hidden = true; micUi('', 'C’est prêt : clique sur le micro et parle-moi.', 6000); } else if (st.downloading || st.error) micSetup(st);
}, 3000);
$('micNo').addEventListener('click', () => { $('micSet').hidden = true; });
async function heard(samples, rate) {
  mic = null;
  if (!samples) { micUi('', 'Je n’ai rien entendu. Clique sur le micro et parle.', 4000); return; }
  micBusy = true; micUi('busy', 'Je réfléchis…');
  const r = await afv.ecouteText(Array.from(samples), rate);
  micBusy = false;
  if (r && r.text) { micUi(''); afv.maxAction({ type: 'ask', q: r.text.slice(0, 160), voice: true }); }
  else micUi('', r && r.error ? 'Écoute impossible : ' + r.error : 'Je n’ai pas compris. Réessaie.', 5000);
}
$('mic').addEventListener('click', async () => {
  if (micBusy) return;
  if (mic) { mic.stop(); return; } // deuxième clic : j'ai fini de parler
  const st = await afv.ecouteStatus();
  if (!st.installed) { micSetup(st); return; }
  afv.maxAction({ type: 'listen' }); // Max se tait pour ne pas s'entendre lui-même
  afv.ecouteWarm();
  try { micUi('rec', 'Je t’écoute… (clique encore sur le micro quand tu as fini)'); mic = await Micro.listen(heard); }
  catch (e) { mic = null; micUi('', 'Micro introuvable ou bloqué : vérifie le micro dans les paramètres de confidentialité de Windows.', 7000); }
});
afv.maxAction({ type: 'ready' });
