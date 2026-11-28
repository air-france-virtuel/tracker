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
});
$('ask').addEventListener('submit', (e) => { e.preventDefault(); const q = $('askIn').value.trim(); if (q) { afv.maxAction({ type: 'ask', q: q.slice(0, 160) }); $('askIn').value = ''; } });
$('prY').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'yes' }));
$('prN').addEventListener('click', () => afv.maxAction({ type: 'prompt', answer: 'no' }));
$('mute').addEventListener('click', () => afv.maxAction({ type: 'mute' }));
$('close').addEventListener('click', () => afv.maxAction({ type: 'close' }));
$('mini').addEventListener('click', () => { mini = !mini; document.body.classList.toggle('mini', mini); $('mini').setAttribute('aria-pressed', String(mini)); afv.maxAction({ type: 'mini', on: mini }); });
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
