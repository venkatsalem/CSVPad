const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('csvpad', {
  openDialog: () => ipcRenderer.invoke('file:open-dialog'),
  openPath: (p) => ipcRenderer.invoke('file:open-path', p),
  save: (payload) => ipcRenderer.invoke('file:save', payload),
  saveAs: (payload) => ipcRenderer.invoke('file:save-as', payload),
  recentList: () => ipcRenderer.invoke('recent:list'),
  setDirty: (d) => ipcRenderer.send('doc:dirty', d),
  clipWrite: (t) => ipcRenderer.send('clip:write', t),
  clipRead: () => ipcRenderer.invoke('clip:read'),
  closeNow: () => ipcRenderer.send('app:close-now'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onOpenFromMain: (cb) => ipcRenderer.on('file:open-from-main', (_e, payload) => cb(payload)),
  onSaveThenClose: (cb) => ipcRenderer.on('app:save-then-close', () => cb()),
});
