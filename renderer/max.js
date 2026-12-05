'use strict';
/* global afv */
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
const KEEP_MS = 90000; // une bulle disparaît après 1 min 30 au plus
const HOLD_MS = 4000, FADE_MS = 3000; // une fois le message dit : visible 4 s, puis il s'efface en 3 s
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
    // message fini (écrit en entier, voix terminée) : il reste un peu, puis s'efface progressivement
    const saying = speech && speech.text === it.text && n < text.length;
    if (!dots && !saying && n >= text.length) { if (!st.doneAt) st.doneAt = now; } else st.doneAt = 0;
    const fade = st.doneAt ? Math.max(0, Math.min(1, 1 - (now - st.doneAt - HOLD_MS) / FADE_MS)) : 1;
    if (!fade) return '';
    const cls = 'bub' + (me ? ' me' : RED.test(text) ? ' red' : '') + (st.fresh ? ' new' : '');
    st.fresh = false;
    const op = Math.round((i === arr.length - 1 ? 1 : i === arr.length - 2 ? 0.8 : 0.6) * fade * 100) / 100;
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
// la carte de roulage se déplace aussi : glisser sa barre de titre (avec le copilote, qui reste à côté)
{
  const bar = document.querySelector('#tmap .tt');
  bar.style.cursor = 'grab'; bar.title = 'Glisse pour déplacer la carte';
  bar.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; drag = { x: e.screenX, y: e.screenY }; bar.setPointerCapture(e.pointerId); bar.style.cursor = 'grabbing'; });
  bar.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.screenX - drag.x, dy = e.screenY - drag.y;
    if (dx || dy) { drag = { x: e.screenX, y: e.screenY }; afv.maxAction({ type: 'moveBy', dx, dy }); }
  });
  const end = () => { if (drag) { drag = null; bar.style.cursor = 'grab'; afv.maxAction({ type: 'moveBy', dx: 0, dy: 0, end: true }); } };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
}

// ---------- carte de roulage (chemin tracé par le tracker, l'avion avance en direct) ----------
let tm = null; let tmBig = false; let tmFollow = false;
// « Suivre mon avion » : la carte reste centrée sur l'avion (zoom d'environ 900 m de large), jusqu'à ce qu'on la déplace à la main
function followMe(first) {
  if (!tm || !tm.me) return;
  const v = tm.vb, w = first ? Math.min(v[2], 900) : v[2], h = w * (v[3] / v[2]); // garde le zoom choisi à la molette
  tm.vb = [tm.me[0] - w / 2, tm.me[1] - h / 2, w, h];
}
function setFollow(on) {
  tmFollow = on; $('tmFollow').setAttribute('aria-pressed', String(on));
  if (on && tm) { followMe(true); $('tmSvg').setAttribute('viewBox', tm.vb.join(' ')); }
}
function taxiShow(t) {
  if (!t) { if (tm) { tm = null; $('tmap').hidden = true; afv.maxAction({ type: 'taxiSize', on: false }); } return; }
  if (!tm || tm.key !== t.key) {
    tm = { key: t.key, vb: t.vb.slice(), base: t.vb.slice(), fresh: true }; $('tmap').hidden = false; afv.maxAction({ type: 'taxiSize', on: true, big: tmBig });
    setTimeout(() => { if (tm) { tm.vb = fitBox(tm.base, $('tmSvg')); $('tmSvg').setAttribute('viewBox', tm.vb.join(' ')); } }, 500); // une fois la fenêtre agrandie
  }
  $('tmT').textContent = t.title || 'Carte de roulage'; $('tmS').textContent = t.sub || '';
  // le chemin en gros, dans l'ordre : W → B → Q → piste
  $('tmLegs').innerHTML = (t.legs || []).map((l) => '<b>' + esc(l) + '</b>').join('<i>→</i>');
  $('tmSay').textContent = t.say || '';
  const svg = $('tmSvg');
  svg.innerHTML = t.svg; // dessin fait par le tracker (données OpenStreetMap, textes échappés)
  if (tm.fresh !== false) { tm.vb = fitBox(tm.vb, svg); tm.fresh = false; } // la carte remplit le cadre, centrée sur le chemin
  tm.me = t.me || null;
  if (tmFollow) followMe();
  svg.setAttribute('viewBox', tm.vb.join(' '));
}
// cadre de la carte : même centre que le chemin, proportions de la zone d'affichage (pas de bandes vides)
function fitBox(vb, svg) {
  const w = svg.clientWidth, h = svg.clientHeight; if (!w || !h) return vb;
  const r = h / w, cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
  let W = vb[2], H = vb[3];
  if (H / W < r) H = W * r; else W = H / r;
  return [cx - W / 2, cy - H / 2, W, H];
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
  svg.addEventListener('pointerdown', (ev) => { if (!tm) return; if (tmFollow) setFollow(false); /* déplacée à la main : on ne suit plus */ dr = { x: ev.clientX, y: ev.clientY, vb: tm.vb.slice() }; svg.setPointerCapture(ev.pointerId); });
  svg.addEventListener('pointermove', (ev) => { if (!dr || !tm) return; const r = svg.getBoundingClientRect(); tm.vb = [dr.vb[0] - ((ev.clientX - dr.x) / r.width) * dr.vb[2], dr.vb[1] - ((ev.clientY - dr.y) / r.height) * dr.vb[3], dr.vb[2], dr.vb[3]]; svg.setAttribute('viewBox', tm.vb.join(' ')); });
  svg.addEventListener('pointerup', () => { dr = null; });
})();
$('tmX').addEventListener('click', () => afv.maxAction({ type: 'taxiClose' }));
$('tmTr').addEventListener('click', () => afv.maxAction({ type: 'taxiBig' }));
$('tmFollow').addEventListener('click', () => setFollow(!tmFollow));
$('tmBig').addEventListener('click', () => {
  tmBig = !tmBig; $('tmBig').setAttribute('aria-pressed', String(tmBig)); afv.maxAction({ type: 'taxiSize', on: true, big: tmBig });
  setTimeout(() => { if (tm) { tm.vb = fitBox(tm.base, $('tmSvg')); $('tmSvg').setAttribute('viewBox', tm.vb.join(' ')); } }, 400);
});
$('prY').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'yes' }));
$('prN').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'no' }));
$('mute').addEventListener('click', () => afv.maxAction({ type: 'mute' }));
$('close').addEventListener('click', () => afv.maxAction({ type: 'close' }));
$('mute').innerHTML = SPK;

afv.maxAction({ type: 'ready' });
