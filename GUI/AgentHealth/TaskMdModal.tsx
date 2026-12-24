import { useCallback, useEffect, useRef, useState } from 'react'
import { ipcCall } from '../Common/ipc'
import { formatRoles, getErrorMessage } from '../Common/format'
import { Modal } from '../Common/Modal'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { AgentRecord } from '../Common/types'
import { useWorkspace } from '../Common/workspace'

const MAX_TASK_MD_LEN = 12000

interface TaskMdModalProps {
  agent: AgentRecord
  onClose: () => void
}

export function TaskMdModal({ agent, onClose }: TaskMdModalProps) {
  const { refreshState, notify } = useWorkspace()
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const saveLock = useRef(false)
  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)
  const meta = resolveProvider(agent.provider)
  const color = normalizeHexColor(agent.color, meta.color)
  const roleSubtitle = formatRoles(agent.roles, agent.role || meta.name).join(' · ')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadTaskMd = useCallback(() => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setLoadError('')
    setSaveError('')
    ipcCall<string | { content?: string }>('getTaskMd', { agentKey: agent.agentKey })
      .then((res) => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        setContent(typeof res === 'string' ? res : res?.content || '')
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== loadSeqRef.current) return
        setLoadError(getErrorMessage(err))
      })
      .finally(() => {
        if (mountedRef.current && seq === loadSeqRef.current) setLoading(false)
      })
  }, [agent.agentKey])

  useEffect(() => {
    loadTaskMd()
  }, [loadTaskMd])

  async function save() {
    if (loading || loadError || saving || saveLock.current) return
    saveLock.current = true
    setSaveError('')
    setSaving(true)
    try {
      await ipcCall('saveTaskMd', { agentKey: agent.agentKey, content })
      await refreshState()
      notify('Task.md saved.')
      onClose()
    } catch (err) {
      const message = getErrorMessage(err)
      if (mountedRef.current) setSaveError(message)
      notify(message)
    } finally {
      saveLock.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  return (
    <Modal
      title={`${agent.agentKey} · Task.md`}
      subtitle={roleSubtitle}
      wide
      onClose={onClose}
      accentColor={hexToRgba(color, 0.5)}
    >
      <div className="u-modal-body">
        {loadError && (
          <div className="u-modal-error" role="alert">
            <span>{loadError}</span>
            <button type="button" className="u-btn u-chip-action" onClick={loadTaskMd}>
              Retry
            </button>
          </div>
        )}
        {saveError && (
          <div className="u-modal-error" role="alert">
            <span>{saveError}</span>
          </div>
        )}
        <textarea
          className="u-field-code u-anim-fade-in"
          rows={14}
          maxLength={MAX_TASK_MD_LEN}
          disabled={loading || Boolean(loadError)}
          value={content}
          placeholder={loading ? 'Loading Task.md…' : 'Role and collaboration instructions'}
          onChange={(e) => {
            setContent(e.target.value)
            if (saveError) setSaveError('')
          }}
        />
      </div>
      <div className="u-modal-foot">
        <button type="button" className="u-btn u-btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="u-btn u-btn-primary u-btn-save"
          disabled={loading || saving || Boolean(loadError)}
          onClick={save}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Modal>
  )
}
