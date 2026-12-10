'use strict';
/* global afv */
// Carte de roulage dans sa propre fenêtre, toujours au-dessus du simulateur : on la déplace et on l'agrandit
// comme on veut, séparée du petit Max. Le dessin vient du tracker principal (chemin, points de passage, avion en direct).
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let tm = null, tmFollow = true; // suit l'avion dès l'ouverture

// « Suivre mon avion » : la carte reste centrée sur l'avion, jusqu'à ce qu'on la déplace à la main
function followMe(first) {
  if (!tm || !tm.me) return;
  const v = tm.vb, w = first ? Math.min(v[2], 700) : v[2], h = w * (v[3] / v[2]); // garde le zoom choisi à la molette
  tm.vb = [tm.me[0] - w / 2, tm.me[1] - h / 2, w, h];
}
function setFollow(on) {
  tmFollow = on; $('tmFollow').setAttribute('aria-pressed', String(on));
  if (on && tm) { followMe(true); setVb(); }
}
// cadre de la carte : même centre, proportions de la zone d'affichage (pas de bandes vides)
function fitBox(vb, svg) {
  const w = svg.clientWidth, h = svg.clientHeight; if (!w || !h) return vb;
  const r = h / w, cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
  let W = vb[2], H = vb[3];
  if (H / W < r) H = W * r; else W = H / r;
  return [cx - W / 2, cy - H / 2, W, H];
}
// étiquettes, flèches et avion gardent la même taille à l'écran quel que soit le zoom
function sizeLabels() {
  const svg = $('tmSvg'); if (!tm || !tm.lw || !svg.clientWidth) return;
  const k = (tm.vb[2] / svg.clientWidth) / tm.lw;
  for (const g of svg.querySelectorAll('.lb')) g.setAttribute('transform', g.getAttribute('data-t') + ' scale(' + k.toFixed(3) + ')');
}
function setVb() { $('tmSvg').setAttribute('viewBox', tm.vb.join(' ')); sizeLabels(); }
function taxiShow(t) {
  if (!t) return;
  const svg = $('tmSvg');
  if (!tm || tm.key !== t.key) tm = { key: t.key, vb: t.vb.slice(), fresh: true, followed: false };
  tm.lw = t.lw || null;
  $('tmT').textContent = t.title || 'Carte de roulage'; $('tmS').textContent = t.sub || '';
  // le chemin en gros, dans l'ordre : W → B → Q → piste
  $('tmLegs').innerHTML = (t.legs || []).map((l) => '<b>' + esc(l) + '</b>').join('<i>→</i>');
  $('tmSay').textContent = t.say || '';
  svg.innerHTML = t.svg; // dessin fait par le tracker (données OpenStreetMap, textes échappés)
  if (tm.fresh) { tm.vb = fitBox(tm.vb, svg); tm.fresh = false; }
  tm.me = t.me || null;
  if (tmFollow) { followMe(!tm.followed); if (tm.me) tm.followed = true; }
  setVb();
}
// prochaine consigne du guidage (virage, piste à traverser, porte)
afv.on('taxi:guide', (g) => {
  $('tmNext').hidden = !g;
  if (!g) return;
  $('tmArw').textContent = g.arrived ? '✓' : g.gate ? '◉' : g.rwy ? '✋' : g.straight ? '↑' : g.side === 'droite' ? '↱' : g.side === 'gauche' ? '↰' : '↑';
  $('tmNextT').textContent = g.text;
  $('tmNextD').textContent = g.arrived ? '' : g.dist > 0 ? 'dans ' + g.dist + ' m' : 'maintenant';
  $('tmThen').textContent = g.then ? 'puis ' + g.then : (g.left ? 'reste ' + (g.left >= 1000 ? (g.left / 1000).toFixed(1).replace('.', ',') + ' km' : g.left + ' m') : '');
});
afv.on('taxi:data', taxiShow);
// fenêtre agrandie ou rétrécie : même centre, nouvelles proportions
window.addEventListener('resize', () => { if (tm) { tm.vb = fitBox(tm.vb, $('tmSvg')); setVb(); } });
(function () {
  const svg = $('tmSvg');
  const toMap = (ev) => { const r = svg.getBoundingClientRect(), v = tm.vb; return [v[0] + ((ev.clientX - r.left) / r.width) * v[2], v[1] + ((ev.clientY - r.top) / r.height) * v[3]]; };
  svg.addEventListener('wheel', (ev) => {
    if (!tm) return; ev.preventDefault();
    const [mx, my] = toMap(ev), v = tm.vb, f = ev.deltaY > 0 ? 1.25 : 0.8;
    const w = Math.min(12000, Math.max(150, v[2] * f)), h = w * (v[3] / v[2]);
    tm.vb = [mx - (mx - v[0]) * (w / v[2]), my - (my - v[1]) * (h / v[3]), w, h];
    if (tmFollow) followMe();
    setVb();
  }, { passive: false });
  let dr = null;
  svg.addEventListener('pointerdown', (ev) => { if (!tm) return; if (tmFollow) setFollow(false); /* déplacée à la main : on ne suit plus */ dr = { x: ev.clientX, y: ev.clientY, vb: tm.vb.slice() }; svg.setPointerCapture(ev.pointerId); });
  svg.addEventListener('pointermove', (ev) => {
    if (!dr || !tm) return;
    const r = svg.getBoundingClientRect();
    tm.vb = [dr.vb[0] - ((ev.clientX - dr.x) / r.width) * dr.vb[2], dr.vb[1] - ((ev.clientY - dr.y) / r.height) * dr.vb[3], dr.vb[2], dr.vb[3]];
    setVb();
  });
  svg.addEventListener('pointerup', () => { dr = null; });
})();
$('tmX').addEventListener('click', () => afv.maxAction({ type: 'taxiClose' }));
$('tmTr').addEventListener('click', () => afv.maxAction({ type: 'taxiBig' }));
$('tmFollow').addEventListener('click', () => setFollow(!tmFollow));
$('tmOp').addEventListener('input', (e) => afv.maxAction({ type: 'taxiOpacity', v: +e.target.value / 100 }));
afv.maxAction({ type: 'taxiReady' });
