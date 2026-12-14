'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('trackerAccess', {
  state: () => ipcRenderer.invoke('tracker-access:state'),
  check: (name) => ipcRenderer.invoke('tracker-access:check', name),
  onChange: (listener) => ipcRenderer.on('tracker-access:changed', (_event, state) => listener(state))
});
