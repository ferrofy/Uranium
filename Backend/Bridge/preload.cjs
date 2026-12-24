const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('uranium', {
  call: (op, args) => {
    if (typeof op !== 'string' || !op) {
      return Promise.reject(Error('Invalid IPC action.'))
    }
    return ipcRenderer.invoke('uranium', op, args)
  },
  listen: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const handler = () => callback()
    ipcRenderer.on('changed', handler)
    return () => ipcRenderer.off('changed', handler)
  },
  onEvent: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on('agent-event', handler)
    return () => ipcRenderer.off('agent-event', handler)
  },
})
