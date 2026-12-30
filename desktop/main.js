const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

let win = null;
const REMOTE_URL = process.env.MODHUB_URL || '';

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 720, minHeight: 560,
    backgroundColor: '#12263f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (REMOTE_URL) {
    win.loadURL(REMOTE_URL);
  } else {
    win.loadFile(path.join(__dirname, '..', 'index.html'));
  }

  // 外链统一走系统浏览器，避免桌面壳内跳走
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

ipcMain.handle('desktop-info', () => ({
  platform: process.platform,
  version: app.getVersion(),
  mode: REMOTE_URL ? 'remote' : 'local'
}));

// 桌面壳更新检查框架：读取站点 update.json 中的 launcher 版本
ipcMain.handle('check-desktop-update', () => new Promise(resolve => {
  const url = (REMOTE_URL || 'https://openomsi-download.j13524256835.workers.dev') + '/update.json';
  https.get(url, { timeout: 8000 }, res => {
    let body = '';
    res.on('data', c => { body += c; });
    res.on('end', () => {
      try {
        const data = JSON.parse(body);
        resolve({ ok: true, launcher: data.launcher || null });
      } catch (e) { resolve({ ok: false, error: '更新清单格式错误' }); }
    });
  }).on('timeout', function () { this.destroy(); resolve({ ok: false, error: '检查更新超时' }); })
    .on('error', e => resolve({ ok: false, error: e.message }));
}));
