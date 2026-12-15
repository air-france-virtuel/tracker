'use strict';
const version=require('../package.json').version;
function configure(updater) {
  const isTest=/-test\./.test(version);
  const owner='tedchalosse';
  const repo=isTest?'tracker-test':'tracker';
  updater.setFeedURL({provider:'github',owner,repo});
  updater.channel=isTest?'test':'latest';
  updater.allowPrerelease=isTest;
  updater.allowDowngrade=false;
  return 'https://github.com/'+owner+'/'+repo+'/releases/'+(isTest?'':'latest/download/LesAilesTricolores-Tracker-Setup.exe');
}
function busy(state) {return ['checking','downloading','ready','blocked'].includes(state);}
module.exports={configure,busy};
