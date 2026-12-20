'use strict';
// 预加载脚本：向渲染进程暴露最小 API（连接设置用）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cloudplay', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveUrl: (url) => ipcRenderer.invoke('save-url', url),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
});
