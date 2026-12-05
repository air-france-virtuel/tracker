'use strict';
/* global afv */
// Briefing de Max détaché du tracker : fenêtre toujours au-dessus du simulateur, mise à jour en direct par le tracker
const $ = (id) => document.getElementById(id);
let last = '';
afv.on('brief:data', (d) => {
  if (!d) return;
  $('sub').textContent = d.sub || '';
  if (d.html !== last) { const b = $('body'), keep = b.parentElement.scrollTop; b.innerHTML = d.html || ''; b.parentElement.scrollTop = keep; last = d.html; } // contenu fait par le tracker (textes échappés)
});
$('listen').addEventListener('click', () => afv.briefAction({ type: 'listen' }));
$('close').addEventListener('click', () => afv.briefAction({ type: 'close' }));
$('op').addEventListener('input', (e) => afv.briefAction({ type: 'opacity', v: +e.target.value / 100 }));
afv.briefAction({ type: 'ready' });
