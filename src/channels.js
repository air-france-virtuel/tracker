'use strict';
function configure(updater, test) {
  updater.setFeedURL(test
    ? { provider: 'generic', url: 'https://github.com/tedchalosse/tracker-test/releases/latest/download/', channel: 'latest', useMultipleRangeRequest: false }
    : { provider: 'github', owner: 'air-france-virtuel', repo: 'tracker' });
  updater.channel = 'latest';
  updater.allowPrerelease = test;
  updater.allowDowngrade = false;
  return test ? 'https://github.com/tedchalosse/tracker-test/releases/latest'
    : 'https://github.com/air-france-virtuel/tracker/releases/latest/download/LesAilesTricolores-Tracker-Setup.exe';
}
function busy(state) {
  return ['checking', 'downloading', 'ready', 'blocked'].includes(state);
}
module.exports = { configure, busy };