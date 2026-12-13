'use strict';
const assert = require('node:assert/strict');
const { configure, busy } = require('../src/channels');
const updater = { setFeedURL(f) { this.feed = f; }, set channel(c) { this.current = c; this.allowDowngrade = true; } };
for (const test of [false, true, false]) {
  const direct = configure(updater, test);
  assert.equal(updater.current, 'latest');
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.allowPrerelease, test);
  assert.equal(updater.feed.provider, test ? 'generic' : 'github');
  assert.equal(direct.includes('tracker-test'), test);
}
for (const state of ['checking','downloading','ready','blocked']) assert.ok(busy(state));
for (const state of ['idle','error','uptodate']) assert.ok(!busy(state));