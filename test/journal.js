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
assert.match(j.recent(), /après rotation/);
assert.ok(!j.recent().includes('TypeError'));
for (const value of ['alice-secret', 'Xz-8273', 'mypassword', 'alice.tracker', 'gho_abc', 'private.example', 'Bill']) {
  const raw = 'Bearer alice-secret matricule="Xz-8273" "password":"mypassword" {"username":"alice.tracker"} HTTPS://private.example/path?auth=gho_abc C:\\Users\\Bill\\Desktop';
  assert.ok(!clean(raw).includes(value), value);
}
j.add('test]', 'info de fin\nligne');
assert.match(j.recent(1), /\[test\] info de fin ⏎ ligne$/);
assert.equal(j.recent(1).split('\n').length, 1);
const { runwayDecision, taxiDecision } = require('../src/diagnostics');
assert.match(runwayDecision({icao:'EGCC',kind:'arr',rwy:'23R',planRwy:'23L',source:'vent',detail:'password=plain',notamSource:'live'},false), /aéroport=EGCC type=arr piste=23R plan=23L source=vent NOTAM=live cache=false statut=ok/);
assert.ok(!runwayDecision({detail:'password=plain'},false).includes('plain'));
assert.match(taxiDecision({icao:'EGCC',lat:42},'23R',{source:'atc-lat',atc:{holding:'sensitive'}},'route-impossible',null), /aéroport=EGCC piste=23R type=dep source=atc-lat statut=route-impossible guidage=false/);
assert.ok(!taxiDecision({icao:'personal-name'},'invalid-value',{source:'private-id'},'failure with a secret',{}).includes('private'));
fs.rmSync(dir, {recursive:true,force:true});
