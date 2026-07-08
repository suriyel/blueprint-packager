'use strict';
// electron-main.js — 定制打包工具的 Electron 壳（极简）：起内嵌 server → 开窗 → 原生文件对话框。

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');

// 可写数据目录：打包态落 exe 同级 data/，dev 落 packager/.data/。
if (!process.env.PACKAGER_DATA_DIR) {
  process.env.PACKAGER_DATA_DIR = app.isPackaged
    ? path.join(path.dirname(process.execPath), 'data')
    : path.join(__dirname, '.data');
}
// 打包态只需 7zr（偏移保头重封调它，随 extraResources 铺到 resources/tools/7z）。
if (app.isPackaged && !process.env.PACKAGER_TOOLS_7Z) {
  process.env.PACKAGER_TOOLS_7Z = path.join(process.resourcesPath, 'tools', '7z');
}

let win;

async function main() {
  const { start } = require('./server');
  const { port } = await start(0);
  win = new BrowserWindow({
    width: 1040,
    height: 800,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
    title: 'Blueprint Packager · 预置蓝图定制打包',
  });
  win.loadURL(`http://127.0.0.1:${port}`);
}

ipcMain.handle('pick', async (_e, opts = {}) => {
  const r = await dialog.showOpenDialog(win, {
    properties: [opts.dir ? 'openDirectory' : 'openFile'],
    filters: opts.filters,
  });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});

app.whenReady().then(main).catch((e) => { console.error(e); app.quit(); });
app.on('window-all-closed', () => app.quit());
