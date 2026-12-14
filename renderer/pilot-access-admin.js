'use strict';

/* global afv */
(() => {
  const panel = document.getElementById('pilot-access-admin');
  const reload = document.getElementById('pilot-access-reload');
  const result = document.getElementById('pilot-access-result');
  const list = document.getElementById('pilot-access-list');
  const labels = { pending: 'En attente', active: 'Actif', suspended: 'Suspendu' };
  let busy = false;

  async function load(code, active) {
    if (busy) return;
    busy = true;
    reload.disabled = true;
    for (const button of list.querySelectorAll('button')) button.disabled = true;
    try {
      const reply = await afv.pilotAccessManage(code, active);
      if (!reply.ok) { result.textContent = reply.error; return; }
      result.textContent = reply.pilots.length ? '' : 'Aucun compte pilote à gérer.';
      list.replaceChildren(...reply.pilots.map(pilot => {
        const entry = document.createElement('li');
        const text = document.createElement('span');
        text.textContent = [pilot.matricule, pilot.pseudo, labels[pilot.state]].join(' · ');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn small ghost';
        button.textContent = pilot.state === 'active' ? 'Suspendre' : pilot.state === 'suspended' ? 'Réactiver' : 'Activer';
        button.addEventListener('click', () => load(pilot.matricule, pilot.state !== 'active'));
        entry.className = 'row between wrap';
        entry.append(text, button);
        return entry;
      }));
    } catch { result.textContent = 'Impossible de charger les accès des pilotes.'; }
    finally {
      busy = false;
      reload.disabled = false;
      for (const button of list.querySelectorAll('button')) button.disabled = false;
    }
  }

  reload.addEventListener('click', () => load());
  afv.pilotAccess().then(state => {
    document.getElementById('pilotMatricule').textContent = state.matricule;
    panel.hidden = !state.admin;
    if (state.admin) load();
  }).catch(() => {});
})();
