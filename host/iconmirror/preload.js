'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mirrorAPI', {
  load: () => ipcRenderer.invoke('mirror:load'),
  open: (p) => ipcRenderer.invoke('mirror:open', p),
  context: (payload) => ipcRenderer.invoke('mirror:context', payload),
  onItems: (cb) => ipcRenderer.on('mirror:items', (e, items) => cb(items)),
  onResize: (cb) => ipcRenderer.on('mirror:resize', () => cb()),
  log: (m) => ipcRenderer.send('mirror:log', String(m)),
});
