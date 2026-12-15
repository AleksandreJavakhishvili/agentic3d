const { contextBridge, ipcRenderer } = require('electron')
function call(command, input) {
  const reply = ipcRenderer.sendSync('game:tick', command, input)
  if (reply.error) throw Error(reply.error)
  return reply.value
}
contextBridge.exposeInMainWorld('gameHost', {
  start: () => ipcRenderer.invoke('game:start'),
  step: (input) => call('step', input),
  snapshot: () => call('snapshot'),
  free: () => call('free'),
})
