'use strict';

const text = (kind, fields) => [kind, ...Object.entries(fields).filter(([, value]) => value !== '').map(([key, value]) => key + '=' + value)].join(' ');
const code = (value, re) => typeof value === 'string' && re.test(value) ? value : '';
const airport = (value) => code(value, /^[A-Z0-9]{4}$/);
const runway = (value) => code(value, /^(?:0[1-9]|[12][0-9]|3[0-6])[LRC]?$/);
function runwayDecision(d, cached) {
  return text('estimation', { aéroport: airport(d?.icao), type: code(d?.kind, /^(?:dep|arr)$/),
    piste: runway(d?.rwy) || 'inconnue', plan: runway(d?.planRwy), source: code(d?.source, /^(?:trafic|sens|vent|plan)$/) || 'aucune',
    NOTAM: code(d?.notamSource, /^(?:live|simbrief)$/), cache: !!cached, statut: d?.error ? 'erreur' : 'ok' });
}
function taxiDecision(ap, rwy, opts, status, result) {
  return text('carte', { aéroport: airport(ap?.icao), piste: runway(rwy), estimation: runway(opts?.estimate), type: opts?.to === 'park' ? 'arr' : 'dep',
    source: code(opts?.source, /^(?:atc-lat|beyondatc|estimation|simbrief|inconnue)$/) || (opts?.atc ? 'atc' : ''),
    statut: code(status, /^(?:sans-plan|aperçu-provisoire|position-manquante|parking-inconnu|seuil-inconnu|route-calculée|route-approximative|route-impossible|chargement-en-échec)$/),
    guidage: !!result?.guide });
}
module.exports = { runwayDecision, taxiDecision };
