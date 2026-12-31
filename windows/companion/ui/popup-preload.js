'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pop', { act: (...a) => ipcRenderer.send('sende-popup', ...a), on: fn => ipcRenderer.on('cards', (_e, c) => fn(c)) });
