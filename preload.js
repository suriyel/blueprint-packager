'use strict';
// preload.js — 暴露原生文件/目录选择给渲染进程（纯 web 模式下 window.packagerAPI 不存在，UI 退化为手填路径）。

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('packagerAPI', {
  pickFile: (filters) => ipcRenderer.invoke('pick', { dir: false, filters }),
  pickDir: () => ipcRenderer.invoke('pick', { dir: true }),
});
