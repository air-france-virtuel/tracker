'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Liveries } = require('../src/liveries');
const { livrees } = require('../src/data/livrees.json');
const item = livrees.find(l => l.id === 'lat-a359-prestige-fatri');
assert.equal(item.type, 'A359');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lat-prestige-'));
const com = path.join(root, 'Community');
const pkg = path.join(com, item.folder);
const digest = crypto.createHash('sha256');
async function download(url) {
  const part = item.parts.indexOf(url);
  if (part === -1) return Response.json({ livrees: [] });
  const reply = await fetch(url,{signal:AbortSignal.timeout(60000)});
  assert.equal(reply.status,200);
  const bytes = Buffer.from(await reply.arrayBuffer());
  digest.update(bytes);
  return new Response(bytes);
}
async function run() {
  const manager = new Liveries({ bundled: livrees, getCommunity: () => com, tmpDir: path.join(root,'tmp'), fetch: download });
  fs.mkdirSync(com);
  const image = await fetch(item.image,{signal:AbortSignal.timeout(30000)});
  assert.equal(image.status,200);
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('ascii',8,12),'WEBP');
  await manager.install(item.id);
  assert.equal(manager.jobs[item.id].state, 'done', manager.jobs[item.id].error);
  assert.equal(digest.digest('hex'),'4e04bacb5254c7ae3c9341fb5eb8a073481dc64dfa2aabcc2f201e60317f424e');
  assert.equal(require(path.join(pkg,'manifest.json')).package_version,item.version);
  assert.equal(manager.installed(item,com).version,item.version);
  const layout = require(path.join(pkg,'layout.json'));
  const files = new Map(fs.readdirSync(pkg,{recursive:true}).map(f => [f.split(path.sep).join('/').toLowerCase(),f]));
  assert.equal(layout.content.length,63);
  for (const e of layout.content) assert.equal(fs.statSync(path.join(pkg,files.get(e.path.toLowerCase()))).size,e.size);
  await manager.remove(item.id,livrees);
  assert(!fs.existsSync(pkg));
  console.log('Prestige F-ATRI : image, ZIP, installation, 63 fichiers et désinstallation vérifiés.');
}
run().catch(e=>{ console.error(e); process.exitCode=1; }).finally(()=>fs.rmSync(root,{recursive:true,force:true}));
