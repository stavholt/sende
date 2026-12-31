'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('sende', {
  act: async (name, ...args) => { const r = await ipcRenderer.invoke('act', name, ...args); if (r.error) throw new Error(r.error); return r.value; },
  on: (what, fn) => { if (['met', 'extra'].includes(what)) ipcRenderer.on(what, (_e, x) => fn(x)); },
  onState: fn => ipcRenderer.on('state', (_e, s) => fn(s)),
  wrong: text => ipcRenderer.send('wrong', text),
  pathOf: file => webUtils.getPathForFile(file),
});
