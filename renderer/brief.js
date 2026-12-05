'use strict';
/* global afv */
// Briefing de Max détaché du tracker : fenêtre toujours au-dessus du simulateur, mise à jour en direct par le tracker
const $ = (id) => document.getElementById(id);
// même fenêtre pour le tracker de vol détaché (?kind=vol) : pas de bouton Écouter
const KIND = new URLSearchParams(location.search).get('kind') === 'vol' ? 'vol' : 'brief';
if (KIND === 'vol') { document.title = 'Tracker de vol'; document.body.classList.add('vol'); $('ttl').textContent = 'Tracker de vol'; $('listen').hidden = true; $('close').title = 'Fermer (le vol reste suivi dans le tracker)'; $('body').innerHTML = '<div class="bw-empty">Le suivi du vol arrive…</div>'; }
const act = (a) => afv.briefAction(Object.assign({ kind: KIND }, a));
let last = '';
afv.on('brief:data', (d) => {
  if (!d) return;
  $('sub').textContent = d.sub || '';
  if (KIND === 'brief') { $('listen').textContent = d.talking ? 'Arrêter' : 'Écouter'; $('listen').title = d.talking ? 'Couper la voix de Max' : 'Max lit le briefing'; }
  if (d.html !== last) { const b = $('body'), keep = b.parentElement.scrollTop; b.innerHTML = d.html || ''; b.parentElement.scrollTop = keep; last = d.html; } // contenu fait par le tracker (textes échappés)
});
$('listen').addEventListener('click', () => act({ type: 'listen' }));
$('close').addEventListener('click', () => act({ type: 'close' }));
$('op').addEventListener('input', (e) => act({ type: 'opacity', v: +e.target.value / 100 }));
act({ type: 'ready' });
