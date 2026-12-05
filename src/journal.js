'use strict';
// Journal de bugs du tracker : erreurs, ce que Max dit et fait, états du simulateur, du Fenix et de GSX pendant le vol.
// Gardé sur le PC (journal.log, 2 Mo au plus, l'ancien dans journal-ancien.log) ; « Exporter le journal » en fait un
// fichier à envoyer pour comprendre un bug. Jamais de mot de passe, de jeton ni d'adresse de webhook dedans.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;
// retire tout ce qui ressemble à un secret (jetons, clés, adresses de webhook, e-mails)
function clean(s) {
  return String(s == null ? '' : s)
    .replace(/https?:\/\/(?:discord(?:app)?\.com|[^\s/]*supabase\.co)[^\s"']*/gi, '[adresse masquée]')
    .replace(/\b(?:eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})\b/g, '[jeton masqué]')
    .replace(/\b(?:sk|pk|key|token|secret|password|apikey)[-_=: "']+[\w.-]{8,}/gi, '[secret masqué]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[e-mail masqué]')
    .replace(/[\r\n]+/g, ' ⏎ ')
    .slice(0, 2000);
}

class Journal {
  constructor(dir, version) { this.dir = dir; this.version = version; this.file = path.join(dir, 'journal.log'); this.old = path.join(dir, 'journal-ancien.log'); }
  add(kind, text) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      let size = 0; try { size = fs.statSync(this.file).size; } catch (e) { /* pas encore de journal */ }
      if (size > MAX_BYTES) { try { fs.renameSync(this.file, this.old); } catch (e) { /* rien */ } }
      fs.appendFileSync(this.file, new Date().toISOString() + ' [' + kind + '] ' + clean(text) + '\n');
    } catch (e) { /* le journal ne doit jamais gêner le tracker */ }
  }
  // texte complet à envoyer : en-tête (version, système) + ancien journal + journal actuel
  export(head) {
    let out = '=== Journal du tracker Les Ailes Tricolores ===\nVersion ' + this.version + ' · ' + process.platform + ' ' + process.arch + ' · exporté le ' + new Date().toISOString() + '\n' + (head ? clean(head) + '\n' : '') + '\n';
    for (const f of [this.old, this.file]) { try { out += fs.readFileSync(f, 'utf8'); } catch (e) { /* absent */ } }
    return out;
  }
}
module.exports = { Journal, clean };
