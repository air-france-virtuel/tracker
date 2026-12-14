'use strict';
function configure(updater) {
  updater.setFeedURL({ provider: 'github', owner: 'air-france-virtuel', repo: 'tracker' });
  updater.channel = 'latest';
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  return 'https://github.com/air-france-virtuel/tracker/releases/latest/download/LesAilesTricolores-Tracker-Setup.exe';
}
function busy(state) {
  return ['checking', 'downloading', 'ready', 'blocked'].includes(state);
}
module.exports = { configure, busy };