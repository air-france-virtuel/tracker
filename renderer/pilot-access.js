'use strict';

/* global trackerAccess */
const form = document.getElementById('access-form');
const submit = document.getElementById('access-submit');
const label = document.getElementById('access-name');
const input = document.getElementById('pilot-name');
const id = document.getElementById('access-id');
const status = document.getElementById('access-status');

function render(state) {
  const messages = {
    checking: 'Vérification de ton compte pilote…',
    active: 'Accès confirmé. Ouverture du Tracker…',
    needsName: 'Indique ton nom pour demander ton accès à la Direction.',
    pending: 'Ton compte attend l’activation par la Direction. Communique-lui ton matricule.',
    suspended: 'Ton accès est suspendu. Contacte la Direction avec ton matricule.',
    unavailable: 'Impossible de vérifier ton accès. Vérifie ta connexion Internet ou contacte la Direction.'
  };
  status.textContent = messages[state.status] || messages.unavailable;
  id.hidden = !state.matricule;
  id.textContent = state.matricule ? 'Matricule ' + state.matricule : '';
  label.hidden = state.status !== 'needsName';
  input.required = !label.hidden;
  submit.textContent = label.hidden ? 'Vérifier mon accès' : 'Demander mon accès';
}

trackerAccess.onChange(render);
trackerAccess.state().then(render);
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  submit.disabled = true;
  try { render(await trackerAccess.check(label.hidden ? undefined : input.value)); }
  catch { status.textContent = 'La vérification a échoué. Réessaie dans un instant.'; }
  finally { submit.disabled = false; }
});
