// Xiaotao Desktop Pet — Preload bridge.
// Safely exposes minimal desktop pet APIs to the renderer via contextBridge.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld(
  'xiaotaoDesktop',
  Object.freeze({
    isDesktop: true,
    platform: process.platform,
    setIgnoreMouseEvents(ignore, options = { forward: true }) {
      return ipcRenderer.invoke('set-ignore-mouse-events', Boolean(ignore), options);
    },
    togglePetMode() {
      return ipcRenderer.invoke('toggle-pet-mode');
    },
    setAlwaysOnTop(flag) {
      return ipcRenderer.invoke('toggle-always-on-top', flag);
    },
    moveWindow(pos) {
      if (!pos || typeof pos !== 'object') return;
      ipcRenderer.send('move-window', pos);
    }
  })
);
