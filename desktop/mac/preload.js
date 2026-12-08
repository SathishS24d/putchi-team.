const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('DesktopApp', { setIcon: (url) => ipcRenderer.send('set-icon', String(url || '')) });
