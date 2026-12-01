'use strict'
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('fig', {
  loadBoard: () => ipcRenderer.invoke('board:load'),
  refresh: () => ipcRenderer.invoke('board:refresh'),
  collect: () => ipcRenderer.invoke('board:collect'),
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  setPrefs: (patch) => ipcRenderer.invoke('prefs:set', patch),
  search: (text, sort) => ipcRenderer.invoke('search:query', { text, sort }),
  collapse: () => ipcRenderer.invoke('win:collapse'),
  expand: () => ipcRenderer.invoke('win:expand'),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
  openReader: (url, opts) => ipcRenderer.invoke('reader:open', url, opts),
  retranslate: () => ipcRenderer.invoke('reader:translate'),
  getReadme: (repo, opts) => ipcRenderer.invoke('readme:get', repo, opts),
  translateTexts: (texts) => ipcRenderer.invoke('translate:texts', texts),
  copy: (text) => ipcRenderer.invoke('clip:write', text),
  hide: () => ipcRenderer.invoke('win:hide'),
  onBoardChanged: (cb) => {
    const handler = () => cb()
    ipcRenderer.on('board:changed', handler)
    return () => ipcRenderer.removeListener('board:changed', handler)
  },
  onCollapsed: (cb) => {
    const handler = (_e, v) => cb(!!v)
    ipcRenderer.on('win:collapsed', handler)
    return () => ipcRenderer.removeListener('win:collapsed', handler)
  },
  onPrefs: (cb) => {
    const handler = (_e, p) => cb(p)
    ipcRenderer.on('prefs:changed', handler)
    return () => ipcRenderer.removeListener('prefs:changed', handler)
  },
})
