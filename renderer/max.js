'use strict';
/* global afv, Micro */
// Panneau de Max, par-dessus le simulateur : message en cours, derniers messages, TOD et questions.
// Tout vient du tracker principal (qui garde la voix et les données du vol) ; les clics lui sont renvoyés.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let mini = false;
const SVG = (p) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
const SPK = SVG('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>');
const MUTED = SVG('<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M22 9l-6 6M16 9l6 6"/>');
afv.on('max:data', (d) => {
  $('rt').textContent = d.route || 'Prêt quand tu l’es';
  $('ph').hidden = !d.phaseName; $('ph').textContent = (d.phaseName || '').toUpperCase();
  if (d.msg) $('msg').textContent = d.msg;
  $('say').classList.toggle('talk', !!d.talking);
  $('hist').innerHTML = (d.hist || []).map((h) => '<div' + (/^Toi : /.test(h.text) ? ' class="me"' : '') + '>' + esc(h.time) + ' · ' + esc(h.text) + '</div>').join('');
  $('mute').setAttribute('aria-pressed', String(!!d.muted));
  $('mute').innerHTML = d.muted ? MUTED : SPK;
  const pr = d.prompt;
  $('pr').hidden = !pr;
  if (pr) { $('prT').textContent = pr.text; $('prY').textContent = pr.yes; $('prN').textContent = pr.no; }
  // distance et temps avant le TOD, mis à jour en continu
  const tod = d.tod;
  $('tod').hidden = !tod;
  if (tod) { $('tod').classList.toggle('now', !!tod.now); $('todV').textContent = tod.text; }
  taxiShow(d.taxi);
});
// ---------- carte de roulage (chemin tracé par le tracker, l'avion avance en direct) ----------
let tm = null; let tmBig = false;
function taxiShow(t) {
  if (!t) { if (tm) { tm = null; $('tmap').hidden = true; document.body.classList.remove('taxi'); afv.maxAction({ type: 'taxiSize', on: false }); } return; }
  if (!tm || tm.key !== t.key) { tm = { key: t.key, vb: t.vb.slice() }; $('tmap').hidden = false; document.body.classList.add('taxi'); afv.maxAction({ type: 'taxiSize', on: true, big: tmBig }); }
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
  let drag = null;
  svg.addEventListener('pointerdown', (ev) => { if (!tm) return; drag = { x: ev.clientX, y: ev.clientY, vb: tm.vb.slice() }; svg.setPointerCapture(ev.pointerId); });
  svg.addEventListener('pointermove', (ev) => { if (!drag || !tm) return; const r = svg.getBoundingClientRect(); tm.vb = [drag.vb[0] - ((ev.clientX - drag.x) / r.width) * drag.vb[2], drag.vb[1] - ((ev.clientY - drag.y) / r.height) * drag.vb[3], drag.vb[2], drag.vb[3]]; svg.setAttribute('viewBox', tm.vb.join(' ')); });
  svg.addEventListener('pointerup', () => { drag = null; });
})();
$('tmX').addEventListener('click', () => afv.maxAction({ type: 'taxiClose' }));
$('tmTr').addEventListener('click', () => afv.maxAction({ type: 'taxiBig' }));
$('tmBig').addEventListener('click', () => { tmBig = !tmBig; $('tmBig').setAttribute('aria-pressed', String(tmBig)); afv.maxAction({ type: 'taxiSize', on: true, big: tmBig }); });
$('ask').addEventListener('submit', (e) => { e.preventDefault(); const q = $('askIn').value.trim(); if (q) { afv.maxAction({ type: 'ask', q: q.slice(0, 160) }); $('askIn').value = ''; } });
$('prY').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'yes' }));
$('prN').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'no' }));
$('mute').addEventListener('click', () => afv.maxAction({ type: 'mute' }));
$('close').addEventListener('click', () => afv.maxAction({ type: 'close' }));
$('mini').addEventListener('click', () => { mini = !mini; document.body.classList.toggle('mini', mini); $('mini').setAttribute('aria-pressed', String(mini)); afv.maxAction({ type: 'mini', on: mini }); if (!mini && tm) afv.maxAction({ type: 'taxiSize', on: true, big: tmBig }); });
// ---------- micro : on clique, on parle, Max répond ----------
const PH = $('askIn').placeholder;
let mic = null; let micBusy = false;
const micUi = (st, ph) => { $('mic').classList.toggle('rec', st === 'rec'); $('mic').classList.toggle('busy', st === 'busy'); $('mic').setAttribute('aria-pressed', String(st === 'rec')); $('askIn').placeholder = ph || PH; };
function micSetup(st) {
  $('micSet').hidden = false;
  if (st.downloading) { $('micSetTx').textContent = 'Téléchargement de la reconnaissance vocale : ' + (st.percent || 0) + ' %. Tu peux continuer à voler.'; $('micDl').hidden = true; $('micNo').textContent = 'Masquer'; }
  else { $('micSetTx').textContent = (st.error ? 'Le téléchargement a échoué (' + st.error + '). ' : '') + 'Pour t’écouter, je dois télécharger la reconnaissance vocale (environ ' + (st.sizeMb || 640) + ' Mo, une seule fois). Elle fonctionne ensuite sans Internet.'; $('micDl').hidden = false; $('micDl').textContent = st.error ? 'Réessayer' : 'Télécharger'; $('micNo').textContent = 'Plus tard'; }
}
afv.on('ecoute:status', (st) => {
  if ($('micSet').hidden) return;
  if (st.installed && !st.downloading) { $('micSet').hidden = true; micUi('', 'C’est prêt : clique sur le micro et parle-moi.'); setTimeout(() => micUi(''), 6000); } else micSetup(st);
});
$('micDl').addEventListener('click', () => { afv.ecouteDownload(); micSetup({ downloading: true, percent: 0 }); });
// filet de sécurité : on redemande l'état toutes les 3 secondes tant que l'encart est affiché
setInterval(async () => {
  if ($('micSet').hidden) return;
  const st = await afv.ecouteStatus();
  if (st.installed && !st.downloading) { $('micSet').hidden = true; micUi('', 'C’est prêt : clique sur le micro et parle-moi.'); setTimeout(() => micUi(''), 6000); } else if (st.downloading || st.error) micSetup(st);
}, 3000);
$('micNo').addEventListener('click', () => { $('micSet').hidden = true; });
async function heard(samples, rate) {
  mic = null;
  if (!samples) { micUi('', 'Je n’ai rien entendu. Clique sur le micro et parle.'); setTimeout(() => micUi(''), 4000); return; }
  micBusy = true; micUi('busy', 'Je réfléchis…');
  const r = await afv.ecouteText(Array.from(samples), rate);
  micBusy = false;
  if (r && r.text) { micUi(''); afv.maxAction({ type: 'ask', q: r.text.slice(0, 160), voice: true }); }
  else { micUi('', r && r.error ? 'Écoute impossible : ' + r.error : 'Je n’ai pas compris. Réessaie.'); setTimeout(() => micUi(''), 5000); }
}
$('mic').addEventListener('click', async () => {
  if (micBusy) return;
  if (mic) { mic.stop(); return; } // deuxième clic : j'ai fini de parler
  const st = await afv.ecouteStatus();
  if (!st.installed) { micSetup(st); return; }
  afv.maxAction({ type: 'listen' }); // Max se tait pour ne pas s'entendre lui-même
  afv.ecouteWarm();
  try { micUi('rec', 'Je t’écoute… (clique encore quand tu as fini)'); mic = await Micro.listen(heard); }
  catch (e) { mic = null; micUi('', 'Micro introuvable ou bloqué : vérifie le micro dans les paramètres de confidentialité de Windows.'); setTimeout(() => micUi(''), 7000); }
});
document.querySelectorAll('#sugg button').forEach((b) => b.addEventListener('click', () => afv.maxAction({ type: 'ask', q: b.dataset.q })));
afv.maxAction({ type: 'ready' });
