'use strict';
// Hub du pilote : donné tout seul par le tracker. Mêmes hubs qu'Air France : depuis son départ d'Orly (2026),
// Air France n'a plus qu'un hub, Paris-Charles de Gaulle. Pour en ajouter un, il suffit de compléter la liste.
const HUBS = [
  { icao: 'LFPG', name: 'Paris-Charles de Gaulle', short: 'Paris-CDG' }
];
const byIcao = (icao) => HUBS.find((h) => h.icao === String(icao || '').toUpperCase()) || null;
// le même pilote garde le même hub (tirage fixe sur son nom s'il y a plusieurs hubs)
function assign(current, pilot) {
  if (byIcao(current)) return byIcao(current).icao;
  let h = 7; for (const c of String(pilot || '')) h = (h * 31 + c.charCodeAt(0)) % 1000003;
  return HUBS[h % HUBS.length].icao;
}
module.exports = { HUBS, byIcao, assign };
