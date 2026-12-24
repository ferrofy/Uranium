const { ipcRenderer } = require('electron')

const labels = {
  checking: 'Checking for updates…',
  current: 'Uranium is up to date',
  update: 'New version available',
  offline: 'Offline · Update check unavailable',
  server: 'Update server unavailable',
}

let pending = null

function render(payload) {
  if (!payload || typeof payload !== 'object') return
  const stepEl = document.querySelector('#step')
  const versionEl = document.querySelector('#version')
  const footer = document.querySelector('footer')
  if (stepEl && typeof payload.step === 'string') {
    stepEl.textContent = payload.step
  }
  if (versionEl && typeof payload.version === 'string') {
    versionEl.textContent = 'v' + payload.version
  }
  if (footer) {
    const status =
      typeof payload.status === 'string' && Object.prototype.hasOwnProperty.call(labels, payload.status)
        ? payload.status
        : 'checking'
    footer.dataset.state = status
    footer.textContent = labels[status]
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (pending) {
    const data = pending
    pending = null
    render(data)
  }
})

ipcRenderer.on('startup', (_event, payload) => {
  if (document.readyState === 'loading') {
    pending = payload
    return
  }
  render(payload)
})
