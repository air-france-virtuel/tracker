'use strict';

const { EventEmitter } = require('node:events');
const PERIOD = 30000;
const LEASE = 60000;
const REQUEST_TIMEOUT = 8000;

async function withTimeout(work) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Vérification indisponible')), REQUEST_TIMEOUT);
      })
    ]);
  } finally { clearTimeout(timer); }
}

class PilotAccess extends EventEmitter {
  constructor(chat) {
    super();
    this.chat = chat;
    this.state = { status: 'checking' };
    this.validUntil = 0;
  }

  get allowed() { return this.state.status === 'active' && Date.now() < this.validUntil; }

  setState(status, pilot = this.state) {
    clearTimeout(this.expiry);
    this.state = { status, matricule: pilot.matricule || '', admin: status === 'active' && !!pilot.admin };
    this.validUntil = status === 'active' ? Date.now() + LEASE : 0;
    if (this.validUntil) {
      this.expiry = setTimeout(() => this.setState('unavailable'), LEASE);
      this.expiry.unref();
    }
    this.emit('change', this.state);
    return this.state;
  }

  check() {
    if (!this.pending) this.pending = this.request().finally(() => { this.pending = null; });
    return this.pending;
  }

  async rpc(name, data) {
    await this.chat.session();
    const result = await this.chat.sb.rpc(name, data).abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT));
    if (result.error) throw result.error;
    return result.data;
  }

  async request() {
    if (!this.chat.cfg) return this.setState('unavailable');
    if (this.chat.profile.pseudo.length < 2) return this.setState('needsName');
    try {
      const [pilot] = await withTimeout(this.rpc('tracker_my_access'));
      if (!pilot || !['active', 'pending', 'suspended'].includes(pilot.state) || !/^LAT\d{3,19}$/.test(pilot.matricule)) {
        return this.setState('unavailable');
      }
      return this.setState(pilot.state, pilot);
    } catch (error) {
      if (error.code === '42501') return this.setState('unavailable');
      // Une coupure momentanée conserve seulement la dernière autorisation, jusqu'à son échéance.
      return this.allowed ? this.state : this.setState('unavailable');
    }
  }

  start() {
    if (!this.poll) {
      this.poll = setInterval(() => this.check(), PERIOD);
      this.poll.unref();
    }
    return this.check();
  }

  async manage(matricule, active) {
    if (!this.allowed || !this.state.admin) return { ok: false, error: 'Réservé à la direction.' };
    try {
      if (matricule !== undefined) {
        if (typeof matricule !== 'string' || !/^LAT\d{3,19}$/.test(matricule) || typeof active !== 'boolean') {
          return { ok: false, error: 'Matricule ou action invalide.' };
        }
        const updated = await withTimeout(this.rpc('tracker_access_set', { p_matricule: matricule, p_active: active }));
        if (!updated) return { ok: false, error: 'Ce compte ne peut pas être modifié.' };
      }
      const pilots = await withTimeout(this.rpc('tracker_access_list'));
      return { ok: true, pilots };
    } catch (error) {
      return { ok: false, error: error.code === '42501' ? 'Réservé à la direction.' : 'Le serveur n’a pas confirmé le résultat. Actualise la liste.' };
    }
  }
}

module.exports = { PilotAccess };
