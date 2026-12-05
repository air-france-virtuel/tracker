'use strict';
// Journal de bugs : lignes datées, secrets masqués, taille limitée, export avec en-tête
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Journal, clean } = require('../src/journal');
assert.ok(!/abc123/.test(clean('webhook https://discord.com/api/webhooks/1/abc123')));
assert.ok(!/eyJhbGciOiJIUzI1NiJ9/.test(clean('jeton eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop')));
assert.ok(!/pilote@exemple\.fr/.test(clean('mail pilote@exemple.fr')));
assert.ok(!/\n/.test(clean('a\nb')));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-'));
const j = new Journal(dir, '1.1.0-test');
j.add('max', 'Flaps one.'); j.add('erreur', 'TypeError: x');
const out = j.export('Simulateur connecté');
assert.ok(/Version 1\.1\.0-test/.test(out) && /\[max\] Flaps one\./.test(out) && /\[erreur\] TypeError: x/.test(out) && /Simulateur connecté/.test(out));
fs.writeFileSync(j.file, 'x'.repeat(2 * 1024 * 1024 + 10)); j.add('vol', 'après rotation');
assert.ok(fs.existsSync(j.old) && fs.statSync(j.file).size < 1000, 'ancien journal mis de côté');
console.log('JOURNAL DE BUGS : TOUS LES TESTS PASSENT');
