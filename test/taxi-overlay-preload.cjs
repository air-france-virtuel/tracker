'use strict';

const { contextBridge } = require('electron');
const handlers = new Map();
contextBridge.exposeInMainWorld('afv', {
  on(event, handler) { handlers.set(event, handler); },
  maxAction() {}
});
contextBridge.exposeInMainWorld('taxiTest', {
  fire(event, packet) { handlers.get(event)(packet); }
});
