'use strict';
(function (root) {
  function code(value) { return String(value || '').trim().toUpperCase(); }
  function cs(value) { return code(value).replace(/[^A-Z0-9]/g, '').replace(/^TRICOLORE(?=\d)/, 'LAT'); }
  function runway(value) {
    const m = /^(\d{1,2})([LRC]?)$/.exec(code(value));
    return m && +m[1] >= 1 && +m[1] <= 36 ? m[1].padStart(2, '0') + m[2] : '';
  }
  function key(p) {
    return p && !p.demo && cs(p.callsign || p.flightNumber) && p.origin?.icao && p.destination?.icao ?
      JSON.stringify([cs(p.callsign || p.flightNumber), code(p.origin.icao), code(p.destination.icao), Number(p.generatedAt) || 0]) : '';
  }
  function clearance(plan, packet) {
    const d = packet?.departure;
    if (!d || packet.app !== 'ATC' || packet.schema !== 1 || !key(plan)) return null;
    const k = key({ callsign: d.callsign, origin: { icao: d.origin }, destination: { icao: d.dest }, generatedAt: d.generatedAt });
    const rwy = runway(d.rwy);
    if (!rwy || k !== key(plan)) return null;
    const sid = code(d.sid);
    return { key: k, rwy, sid: /^[A-Z0-9]{2,9}$/.test(sid) ? sid : '', source: 'clairance ATC LAT' };
  }
  function choice(plan, estimate, received, taxi) {
    if (received && received.key === key(plan)) return received;
    const taxiRwy = runway(taxi?.rwy);
    if (taxiRwy) return { rwy: taxiRwy, sid: '', source: 'instruction de roulage ATC' };
    const estimated = runway(estimate?.rwy);
    const planned = runway(plan?.origin?.rwy);
    return { rwy: estimated || planned, sid: '', source: estimated ? 'estimation' : 'simbrief' };
  }
  function sidLabel(plan, selection, legacy, advice) {
    if (selection.source === 'clairance ATC LAT') return selection.sid ? selection.sid + ' (clairance ATC LAT)' : 'Non indiquée dans la clairance';
    if (selection.source === 'instruction de roulage ATC') return 'Non confirmée par le contrôle';
    if (legacy) return legacy + ' (donnée par le contrôle)';
    const planned = runway(plan?.origin?.rwy), sid = code(plan?.sid);
    if (advice) return advice + ' (pour la piste ' + selection.rwy + ')';
    if (!sid) return '';
    return sid + (selection.rwy && planned !== selection.rwy ? ' (plan SimBrief, piste ' + (planned || 'non indiquée') + ')' : ' (plan SimBrief)');
  }
  const api = { key, runway, clearance, choice, sidLabel };
  if (typeof module !== 'undefined') module.exports = api;
  else root.MaxDeparture = api;
}(globalThis));
