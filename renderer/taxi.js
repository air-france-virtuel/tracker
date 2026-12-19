'use strict';
/* global afv */
// Carte de roulage dans sa propre fenêtre, toujours au-dessus du simulateur : on la déplace et on l'agrandit
// comme on veut, séparée du petit Max. Le dessin vient du tracker principal (chemin, points de passage, avion en direct).
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let tm = null, tmFollow = true, tmHeading = true; // suit l'avion dès l'ouverture

// « Suivre mon avion » : la carte reste centrée sur l'avion, jusqu'à ce qu'on la déplace à la main
function followMe(first) {
  if (!tm || !tm.me) return;
  const v = tm.vb, w = first ? Math.min(v[2], 540) : v[2], h = w * (v[3] / v[2]); // garde le zoom choisi à la molette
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
  for (const g of svg.querySelectorAll('.lb')) {
    const upright = g.classList.contains('taxi-tag') ? ' rotate(' + tm.rotation + ')' : '';
    g.setAttribute('transform', g.getAttribute('data-t') + upright + ' scale(' + k.toFixed(3) + ')');
  }
  const bounds = svg.getBoundingClientRect();
  const used = Array.from(svg.querySelectorAll('.taxi-own'), el => el.getBoundingClientRect());
  for (const node of svg.querySelectorAll('.taxi-tag')) {
    node.style.visibility = '';
    const b = node.getBoundingClientRect();
    const fits = b.left >= bounds.left + 5 && b.top >= bounds.top + 5 && b.right <= bounds.right - 5 && b.bottom <= bounds.bottom - 5;
    const free = !used.some(a => b.left < a.right + 5 && b.right > a.left - 5 && b.top < a.bottom + 5 && b.bottom > a.top - 5);
    if (fits && free) used.push(b);
    else node.style.visibility = 'hidden';
  }
}
function setVb() {
  const svg = $('tmSvg');
  svg.setAttribute('viewBox', tm.vb.join(' '));
  tm.rotation = tmFollow && tmHeading && tm.me && Number.isFinite(tm.packet.heading) ? tm.packet.heading : 0;
  const transform = tm.rotation ? 'rotate(' + -tm.rotation + ' ' + tm.me.join(' ') + ')' : '';
  $('tmScene').setAttribute('transform', transform);
  $('tmNorth').style.transform = 'rotate(' + -tm.rotation + 'deg)';
  $('tmHeading').setAttribute('aria-pressed', String(tmFollow && tmHeading));
  sizeLabels();
  renderTurn();
}
function renderTurn() {
  const marker = $('tmTurn'), { turnPoint, unreliable } = tm.packet;
  const info = tm.guide?.info;
  const show = turnPoint && info?.point && tm.packet.guide?.info?.point?.lat === info.point.lat &&
    tm.packet.guide.info.point.lon === info.point.lon && !info.offRoute && !unreliable;
  marker.toggleAttribute('hidden', !show);
  if (!show) return;
  const svg = $('tmSvg'), scale = tm.vb[2] / (svg.clientWidth || 1);
  marker.setAttribute('transform', $('tmScene').getAttribute('transform') + ' translate(' + turnPoint.join(' ') + ') scale(' + scale + ')');
  if (!marker.firstChild) marker.innerHTML = '<circle r="8" fill="#152C46" stroke="white" stroke-width="2"/><circle r="3" fill="#FFD360"/>';
}
function taxiShow(t) {
  if (!t) return;
  const svg = $('tmSvg');
  if (!tm || tm.key !== t.key) {
    tm = { key: t.key, vb: t.vb.slice(), whole: t.vb.slice(), followed: false, guide: null };
    tm.vb = fitBox(tm.vb, svg);
    tmFollow = true;
    $('tmFollow').setAttribute('aria-pressed', 'true');
  }
  tm.lw = t.lw;
  tm.me = t.me;
  tm.packet = t;
  if (!t.guide || tm.guide?.id !== t.guide.id) tm.guide = t.guide;
  $('tmT').textContent = t.title || 'Carte de roulage';
  $('tmS').textContent = t.sub || '';
  $('tmSource').textContent = [t.source, t.mapSource === 'Scène MSFS' ? t.mapSource : '© OpenStreetMap'].filter(Boolean).join(' · ');
  $('tmPathName').textContent = t.unreliable ? 'Tracé indicatif' : t.preview ? 'Aperçu' : 'Trajet';
  $('tmPathKey').style.background = t.unreliable ? '#9A580B' : '#B50F32';
  $('tmFollow').disabled = !tm.me;
  if (tm.svg !== t.svg) { $('tmScene').innerHTML = t.svg; tm.svg = t.svg; }
  if (tmFollow) { followMe(!tm.followed); if (tm.me) tm.followed = true; }
  setVb();
  renderDirection();
}
function renderDirection() {
  const { packet: t, guide } = tm, g = guide?.info;
  const warning = t.unreliable || g?.offRoute;
  const pane = $('tmNext');
  pane.dataset.status = warning ? 'warning' : 'route';
  $('tmArw').textContent = warning ? '!' : g?.arrived ? '✓' : g?.hold || g?.rwy ? '▣' :
    g?.side === 'droite' ? '↱' : g?.side === 'gauche' ? '↰' : '↑';
  $('tmNextT').textContent = g?.text || (t.unreliable ? 'Tracé indicatif' : t.preview ? 'En attente de la clairance' :
    t.me ? 'Suis le chemin affiché' : 'En attente de ta position');
  const dist = g?.dist > 0 ? 'Dans ' + g.dist + ' m' : g?.dist === 0 && !g.arrived ? 'Ici' : '';
  $('tmNextD').textContent = dist;
  const current = g?.current ? 'Sur ' + g.current : '';
  const left = g?.left > 0 ? 'Reste ' + (g.left >= 1000 ? (g.left / 1000).toFixed(1).replace('.', ',') + ' km' : g.left + ' m') : '';
  const detail = g?.detail || (t.unreliable ? 'Suis les voies données par le contrôle' : [current, left].filter(Boolean).join(' · '));
  $('tmThen').textContent = dist && detail ? ' · ' + detail : detail;
  const routeKey = JSON.stringify([t.legs, g?.active]);
  if (routeKey !== tm.legKey) {
    tm.legKey = routeKey;
    tm.legPage = Math.floor(Math.max(0, g?.active ?? 0) / 4);
    renderLegs();
  }
}
function renderLegs() {
  const legs = tm.packet.legs || [], active = tm.guide?.info?.active;
  const first = tm.legPage * 4;
  $('tmLegs').hidden = !legs.length;
  $('tmLegItems').innerHTML = legs.slice(first, first + 4).map((leg, index) =>
    '<b' + (first + index === active ? ' class="active" aria-current="step"' : '') + '>' + esc(leg) + '</b>').join('<i>→</i>');
  $('tmLegPrev').disabled = first === 0;
  $('tmLegNext').disabled = first + 4 >= legs.length;
  $('tmLegPrev').hidden = $('tmLegNext').hidden = legs.length <= 4;
}
$('tmLegPrev').addEventListener('click', () => { tm.legPage -= 1; renderLegs(); });
$('tmLegNext').addEventListener('click', () => { tm.legPage += 1; renderLegs(); });
afv.on('taxi:guide', (packet) => {
  if (!tm || !packet || packet.id !== tm.packet.guide?.id) return;
  tm.guide = packet;
  renderDirection();
  renderTurn();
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
$('tmFollow').addEventListener('click', () => setFollow(true));
$('tmHeading').addEventListener('click', () => {
  if (!tm?.me) return;
  tmHeading = !tmFollow || !tmHeading;
  setFollow(true);
});
$('tmOverview').addEventListener('click', () => {
  if (!tm) return;
  setFollow(false);
  tm.vb = fitBox(tm.whole, $('tmSvg'));
  setVb();
});
$('tmOp').addEventListener('input', (e) => afv.maxAction({ type: 'taxiOpacity', v: +e.target.value / 100 }));
afv.maxAction({ type: 'taxiReady' });
