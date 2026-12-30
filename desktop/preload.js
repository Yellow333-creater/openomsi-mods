const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  info: () => ipcRenderer.invoke('desktop-info'),
  checkUpdate: () => ipcRenderer.invoke('check-desktop-update')
});
