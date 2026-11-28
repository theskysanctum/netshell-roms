'use strict'

// The renderer never touches Node, the filesystem or an emulator: it asks the main process over
// these five channels and renders whatever comes back.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('netshellRoms', {
  accent: () => ipcRenderer.invoke('theme:accent'),
  state: () => ipcRenderer.invoke('roms:state'),
  pickRoot: () => ipcRenderer.invoke('roms:pick-root'),
  setEmulator: (slug) => ipcRenderer.invoke('roms:set-emulator', slug),
  clearEmulator: (slug) => ipcRenderer.invoke('roms:clear-emulator', slug),
  launch: (slug, romPath) => ipcRenderer.invoke('roms:launch', slug, romPath),
})
