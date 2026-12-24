import { useEffect, useState } from 'react'
import { Copy, Minus, Square, X } from 'lucide-react'
import { ipcCall } from '../Common/ipc'

function detectMaximized(): boolean {
  const availW = window.screen?.availWidth || 0
  const availH = window.screen?.availHeight || 0
  if (availW <= 0 || availH <= 0) return false
  return window.outerWidth >= availW - 2 && window.outerHeight >= availH - 2
}

export function WindowControls() {
  const [maximized, setMaximized] = useState(detectMaximized)

  useEffect(() => {
    const sync = () => setMaximized(detectMaximized())
    sync()
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])

  function handleMax() {
    ipcCall<boolean>('max')
      .then((ok) => {
        if (ok === false) return
        window.requestAnimationFrame(() => setMaximized(detectMaximized()))
      })
      .catch(() => {})
  }

  return (
    <div className="u-win-controls">
      <button
        type="button"
        className="u-win-btn min"
        aria-label="Minimize"
        onClick={() => {
          ipcCall('min').catch(() => {})
        }}
      >
        <Minus size={14} />
      </button>
      <button
        type="button"
        className="u-win-btn max"
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
        onClick={handleMax}
      >
        {maximized ? <Copy size={11} /> : <Square size={11} />}
      </button>
      <button
        type="button"
        className="u-win-btn close"
        aria-label="Close"
        onClick={() => {
          ipcCall('close').catch(() => {})
        }}
      >
        <X size={14} />
      </button>
    </div>
  )
}
