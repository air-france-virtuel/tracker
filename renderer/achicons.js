'use strict';
// Icônes des succès : dessins vectoriels au trait, aux couleurs du tracker (remplacent les émojis).
(function (root) {
  const S = (p) => '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const num = (n, x = 12, y = 15.2) => '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="' + (String(n).length > 2 ? 5.6 : 6.6) + '" font-weight="800" fill="currentColor" stroke="none" font-family="Segoe UI,system-ui,sans-serif">' + n + '</text>';
  const plane = '<path d="M2 13l8-2 4-8h2l-2 8 6 1v2l-6 1 2 7h-2l-4-7-8-1z"/>';
  const book = (n) => '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/>' + num(n, 12.5, 11.2);
  const clock = '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M10 2h4M12 2v3"/>';
  const glass = '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/>';
  const ICONS = {
    'premier-vol': '<path d="M3 20h18"/><path d="M4 15l5-1.2 3.2-5.6h1.6l-1.5 5 4.5.4 2-2h1.2l-1 3.2L5.5 17z"/>',
    'premier-lat': '<path d="M5 21V4"/><rect x="5" y="4" width="15" height="10" rx="1"/><rect x="5" y="4" width="5" height="10" fill="#1F4FA8" stroke="none"/><rect x="15" y="4" width="5" height="10" fill="#C8102E" stroke="none"/><rect x="5" y="4" width="15" height="10" rx="1"/>',
    'premier-a320': plane,
    'premier-777': '<path d="M12 2c1 0 1.6 1 1.6 2.5V9l8 4.5V16l-8-2.2v4.4l2.4 1.8V22L12 21l-4 1v-2l2.4-1.8v-4.4L2.4 16v-2.5l8-4.5V4.5C10.4 3 11 2 12 2z"/><path d="M6 12.4v2M18 12.4v2"/>',
    'vols-10': book(10), 'vols-50': book(50), 'vols-100': book(100),
    'heures-10': clock, 'heures-100': glass,
    'heures-500': '<circle cx="12" cy="15" r="6"/><path d="M8.5 3h7l-2 7h-3z"/><path d="M12 12.5l.9 1.8 2 .3-1.45 1.4.35 2L12 17l-1.8 1 .35-2-1.45-1.4 2-.3z"/>',
    'vols-lat-25': '<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M12 8l1.3 2.6 2.9.4-2.1 2 .5 2.9L12 14.5l-2.6 1.4.5-2.9-2.1-2 2.9-.4z"/>',
    velours: '<path d="M20 4C12 4 6 9 5 19"/><path d="M20 4c0 7-5 12-12 12"/><path d="M9 11h6M7 15h5M3 21l2-2"/>',
    'velours-10': '<path d="M3 19h18"/><path d="M4 15.5l6-1.5 5 .2 5 1.3"/><path d="M8 11c2-.8 4-.8 6 0M10 7.5c1-.4 2-.4 3 0"/>',
    'serie-douce': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/>',
    'dest-5': '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    'dest-20': '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>',
    'tour-de-france': '<path d="M11 2.5l4.5 2.2 4 1-.8 5 1.3 3.8-3.6 3-2 3.8-4.4-1.6-4.7.6.6-4.3L3 12.2l2.3-3.5-.8-3.8 4-.4z"/><circle cx="11.5" cy="8" r="1" fill="currentColor"/>',
    'long-courrier': '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/>',
    atlantique: '<path d="M2 9c2.5-2 4.5-2 7 0s4.5 2 7 0 4.5-2 6 0"/><path d="M2 14c2.5-2 4.5-2 7 0s4.5 2 7 0 4.5-2 6 0"/><path d="M2 19c2.5-2 4.5-2 7 0s4.5 2 7 0 4.5-2 6 0"/>',
    'outre-mer': '<path d="M12 21c0-5 .5-9 2-12"/><path d="M14 9c-2-3-6-3-8-1M14 9c1-3 5-4 7-2M14 9c-1 2-4 3-6 3M14 9c2 0 5 1 6 4"/><path d="M3 21c3-1.5 6-1.5 9 0s6 1.5 9 0"/>',
    orient: '<path d="M3 18h18M6 21h12"/><path d="M7 18a5 5 0 0 1 10 0"/><path d="M12 4v3M4.9 8.9l2.1 2.1M19.1 8.9 17 11M2 14h2M20 14h2"/>',
    '250kt': '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1.3" fill="currentColor"/><path d="M6.5 11.5l1 .8M12 7v1.3M17.5 11.5l-1 .8"/>',
    roulage: '<rect x="8" y="2" width="8" height="18" rx="3"/><circle cx="12" cy="6.5" r="1.6"/><circle cx="12" cy="11" r="1.6"/><circle cx="12" cy="15.5" r="1.6"/><path d="M12 20v2"/>',
    'a-l-heure': '<circle cx="12" cy="13" r="8"/><path d="M10 2h4M12 2v3"/><path d="M8.5 13l2.5 2.5 4.5-5"/>',
    horloge: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/><path d="M12 3.5v1M20.5 12h-1M12 20.5v-1M3.5 12h1"/>',
    rotation: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16"/><path d="M20 21v-5h-5"/>',
    marathon: '<circle cx="5" cy="18" r="2"/><circle cx="12" cy="6" r="2"/><circle cx="19" cy="16" r="2"/><path d="M6.3 16.4 10.8 7.7M13.4 7.4l4.4 7"/>',
    nuit: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/><path d="M17 3v3M15.5 4.5h3"/>',
    'hub-retour': '<path d="M3 11 12 4l9 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
    'hub-rotation': '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5"/><path d="M20 3.5v5h-5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15.5"/><path d="M4 20.5v-5h5"/><path d="M9.5 13.5 12 11l2.5 2.5V15h-5z"/>',
    'hub-25': '<path d="M12 2.5 8 21M12 2.5 16 21M9.6 14h4.8M10.6 9h2.8M7 21h10"/>',
    'hub-100': '<path d="M3 21h18M5 21V10M9 21V10M15 21V10M19 21V10M3 10h18M12 3 3 8h18z"/>',
    'mission-1': '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 2.5h6v3H9z"/><path d="M8.5 13l2.5 2.5 4.5-5"/>',
    'mission-10': '<path d="M3 7h6l2 2h10v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M3 7V5a1 1 0 0 1 1-1h5l2 2h7"/>',
    'grade-po': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7 11h10M7 15h10" stroke="#E0A800" stroke-width="2.2"/><circle cx="12" cy="6.5" r="1"/>',
    'grade-cdb': '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M7 9.5h10M7 12.5h10M7 15.5h10M7 18.5h10" stroke="#E0A800" stroke-width="1.8"/><circle cx="12" cy="6" r="1"/>'
  };
  const get = (id, fallback) => ICONS[id] ? S(ICONS[id]) : (fallback || '');
  const api = { get, ICONS };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.AchIcons = api;
})(typeof window !== 'undefined' ? window : this);
