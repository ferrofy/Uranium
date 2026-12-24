import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpCircle, ExternalLink, LoaderCircle, RefreshCw, ServerOff, WifiOff } from 'lucide-react'
import { ipcCall } from '../Common/ipc'
import { Modal } from '../Common/Modal'
import { useWorkspace } from '../Common/workspace'
import { getErrorMessage } from '../Common/format'

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/

export function VersionNotice() {
  const {
    state: { profile, versionCheck: check },
    notify,
  } = useWorkspace()
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [opening, setOpening] = useState(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const currentVersion = String(profile?.version || '1.0.0').trim().replace(/^v/i, '') || '1.0.0'
  const rawRemote = typeof check?.remote === 'string' ? check.remote.trim() : ''
  const safeRemote = rawRemote.length <= 64 && SEMVER_RE.test(rawRemote) ? rawRemote : ''

  if (!check || check.status === 'current' || (check.status === 'update' && safeRemote === currentVersion)) {
    return <span title="Version">v{currentVersion}</span>
  }
  if (check.status === 'checking') {
    return (
      <span className="u-version" role="status">
        <LoaderCircle size={12} className="u-spin" />
        Checking…
      </span>
    )
  }

  async function handleRetry() {
    if (retrying) return
    setRetrying(true)
    try {
      await ipcCall('retryVersion')
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setRetrying(false)
    }
  }

  if (check.status !== 'update' || !safeRemote) {
    const offline = check.status === 'offline'
    return (
      <button
        type="button"
        className="u-version warn"
        disabled={retrying}
        onClick={handleRetry}
        title="Retry update check"
      >
        {offline ? <WifiOff size={13} /> : <ServerOff size={13} />}
        <span role="status">{offline ? 'Offline' : 'Update unavailable'}</span>
        <RefreshCw size={11} className={retrying ? 'u-spin' : ''} />
      </button>
    )
  }

  const close = () => setDismissed(check.id)

  async function handleOpenUpdate() {
    if (opening) return
    setOpening(true)
    try {
      await ipcCall('openUpdate')
      if (mountedRef.current) close()
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setOpening(false)
    }
  }

  return (
    <>
      <button type="button" className="u-version available" onClick={() => setDismissed(null)}>
        <ArrowUpCircle size={14} /> v{safeRemote}
      </button>
      {dismissed !== check.id &&
        createPortal(
          <Modal
            title="Update available"
            onClose={close}
            subtitle={`${currentVersion} → ${safeRemote}`}
          >
            <div className="u-modal-body">
              <p>Download Uranium {safeRemote} from GitHub.</p>
            </div>
            <div className="u-modal-foot">
              <button type="button" className="u-btn u-btn-ghost" onClick={close}>
                Later
              </button>
              <button
                type="button"
                className="u-btn u-btn-primary"
                disabled={opening}
                autoFocus
                onClick={handleOpenUpdate}
              >
                Update <ExternalLink size={14} />
              </button>
            </div>
          </Modal>,
          document.body,
        )}
    </>
  )
}
