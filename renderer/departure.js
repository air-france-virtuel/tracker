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
  const runwaySources = { observed: 'trafic réel', simbrief: 'SimBrief', manual: 'choix manuel' };
  const changeReasons = { pilot_request: 'demande du pilote', runway_unavailable: 'piste précédente indisponible', atc_update: 'nouvelle consigne ATC' };
  function assignment(plan, packet, field) {
    const d = packet?.[field];
    if (!d || packet.app !== 'ATC' || packet.schema !== 1 || !key(plan)) return null;
    const k = key({ callsign: d.callsign, origin: { icao: d.origin }, destination: { icao: d.dest }, generatedAt: d.generatedAt });
    const rwy = runway(d.rwy);
    if (!rwy || k !== key(plan)) return null;
    if (field === 'arrivalUnavailable') return { key: k, rwy };
    const provenance = Object.hasOwn(runwaySources, d.source) ? runwaySources[d.source] : '';
    if (field === 'arrival') {
      if (!['expected', 'approach', 'landing'].includes(d.status)) return null;
      const star = code(d.star);
      return { key: k, rwy, star: /^[A-Z0-9]{2,9}$/.test(star) ? star : '', status: d.status, ...(provenance ? {provenance} : {}),
        ...(runway(d.previous) && Object.hasOwn(changeReasons, d.reason) ? {previous: runway(d.previous), reason: changeReasons[d.reason]} : {}) };
    }
    const sid = code(d.sid);
    return { key: k, rwy, sid: /^[A-Z0-9]{2,9}$/.test(sid) ? sid : '', source: 'clairance ATC LAT', ...(provenance ? {provenance} : {}) };
  }
  const clearance = (plan, packet) => assignment(plan, packet, 'departure');
  const arrival = (plan, packet) => assignment(plan, packet, 'arrival');
  const arrivalUnavailable = (plan, packet) => assignment(plan, packet, 'arrivalUnavailable');
  const arrivalLabel = a => (a?.status === 'landing' ? 'atterrissage autorisé par l’ATC LAT' :
    a?.status === 'approach' ? 'approche autorisée par l’ATC LAT' : 'annoncée par l’ATC LAT') +
    (a?.provenance ? ' · ' + a.provenance : '');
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
  const api = { key, runway, clearance, arrival, arrivalUnavailable, arrivalLabel, choice, sidLabel };
  if (typeof module !== 'undefined') module.exports = api;
  else root.MaxDeparture = api;
}(globalThis));
