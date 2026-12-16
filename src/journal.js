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
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[adresse masquée]')
    .replace(/\bBearer\s+[^\s"',;]+/gi, '[jeton masqué]')
    .replace(/\b(password|passphrase|mot de passe|secret|token|matricule|pilot(?:Name|Id)?|username|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1=[masqué]')
    .replace(/(?:[A-Z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\\/\s"']+/gi, '[profil masqué]')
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
      const line = new Date().toISOString() + ' [' + (String(kind).replace(/[^\p{L}0-9:_-]/gu, '').slice(0, 20) || 'info') + '] ' + clean(text) + '\n';
      if (size + Buffer.byteLength(line) > MAX_BYTES) { try { fs.rmSync(this.old, { force: true }); fs.renameSync(this.file, this.old); } catch (e) { return; } }
      fs.appendFileSync(this.file, line);
    } catch (e) { /* le journal ne doit jamais gêner le tracker */ }
  }
  recent(limit = 80) {
    const n = Math.min(100, Math.max(1, Number(limit) || 80));
    return this.lines(this.file, 96 * 1024).slice(-n).join('\n');
  }
  lines(file, limit = MAX_BYTES) {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size, start = Math.max(0, size - limit);
      const b = Buffer.alloc(size - start);
      const lines = b.subarray(0, fs.readSync(fd, b, 0, b.length, start)).toString('utf8').split(/\r?\n/);
      if (start) lines.shift();
      return lines.filter(Boolean).map(clean);
    } catch (e) { return []; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  // texte complet à envoyer : en-tête (version, système) + ancien journal + journal actuel
  export(head) {
    let out = '=== Journal du tracker Les Ailes Tricolores ===\nVersion ' + this.version + ' · ' + process.platform + ' ' + process.arch + ' · exporté le ' + new Date().toISOString() + '\n' + (head ? clean(head) + '\n' : '') + '\n';
    for (const f of [this.old, this.file]) { for (const line of this.lines(f)) out += line + '\n'; }
    return out;
  }
}
module.exports = { Journal, clean };
