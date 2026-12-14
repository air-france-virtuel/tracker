'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PilotAccess } = require('../src/pilot-access');

function fixture() {
  const account = { matricule: 'LAT002', state: 'pending', admin: false };
  const calls = [];
  const chat = {
    cfg: {}, profile: { pseudo: 'Pilote' },
    async session() {},
    sb: { rpc(name, data) {
      calls.push([name, data]);
      return { abortSignal() {
        if (account.error) return Promise.resolve({ error: account.error });
        const response = {
          tracker_my_access: [account],
          tracker_access_list: [{ matricule: 'LAT004', pseudo: 'Alice', state: 'pending' }],
          tracker_access_set: true
        };
        return Promise.resolve({ data: response[name] });
      } };
    } }
  };
  return { access: new PilotAccess(chat), chat, account, calls };
}

test('première utilisation, validation, suspension puis réactivation', async () => {
  const { access, chat, account, calls } = fixture();
  chat.profile.pseudo = '';
  assert.equal((await access.check()).status, 'needsName');
  assert.equal(calls.length, 0);
  chat.profile.pseudo = 'Pilote';
  assert.deepEqual(await access.check(), { status: 'pending', matricule: 'LAT002', admin: false });
  assert.equal(access.allowed, false);

  account.state = 'active';
  const request = access.check();
  assert.equal(request, access.check());
  assert.equal((await request).status, 'active');
  assert.equal(access.allowed, true);

  account.state = 'suspended';
  assert.equal((await access.check()).status, 'suspended');
  assert.equal(access.allowed, false);

  account.state = 'active';
  assert.equal((await access.check()).matricule, 'LAT002');
  assert.equal(access.allowed, true);
});

test('la connexion perdue conserve seulement une autorisation non expirée', async () => {
  const { access, account } = fixture();
  account.error = { code: 'PGRST202' };
  assert.equal((await access.check()).status, 'unavailable');
  assert.equal(access.allowed, false);
  delete account.error;
  account.state = 'active';
  await access.check();
  account.error = new Error('Réseau déconnecté');
  assert.equal((await access.check()).status, 'active');
  access.validUntil = Date.now() - 1;
  assert.equal(access.allowed, false);
  assert.equal((await access.check()).status, 'unavailable');
});

test('gestion disponible uniquement après validation d’un compte Direction', async () => {
  const { access, account, calls } = fixture();
  account.state = 'active';
  await access.check();
  assert.equal((await access.manage('LAT004', false)).ok, false);
  assert.equal(calls.length, 1);
  account.admin = true;
  await access.check();
  assert.equal((await access.manage('LAT004', 'false')).ok, false);
  const updated = await access.manage('LAT004', false);
  assert.deepEqual(calls.at(-2), ['tracker_access_set', { p_matricule: 'LAT004', p_active: false }]);
  assert.equal(updated.ok, true);
  assert.equal(updated.pilots[0].pseudo, 'Alice');
  account.error = { code: '42501' };
  assert.equal((await access.manage('LAT004', true)).ok, false);
  assert.equal((await access.check()).status, 'unavailable');
});
