import { useRef, useState, type FormEvent } from 'react'
import { ipcCall } from '../Common/ipc'
import { getErrorMessage } from '../Common/format'
import { Modal } from '../Common/Modal'
import type { ChatSummary } from '../Common/types'
import { useWorkspace } from '../Common/workspace'

export function RenameChatModal({ chat, onClose }: { chat: ChatSummary; onClose: () => void }) {
  const { refreshState, notify } = useWorkspace()
  const [title, setTitle] = useState(chat.title || '')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!title.trim() || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    try {
      await ipcCall('renameChat', { projectId: chat.projectId, chatId: chat.chatId, title: title.trim() })
      await refreshState()
      notify('Chat renamed.')
      onClose()
    } catch (err) {
      notify(getErrorMessage(err))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <Modal title="Rename Chat" onClose={onClose} dismissable={!saving}>
      <form onSubmit={save}>
        <div className="u-modal-body">
          <label className="u-field">
            <span>Title</span>
            <input autoFocus maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
        </div>
        <div className="u-modal-foot">
          <button type="button" className="u-btn u-btn-ghost" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="u-btn u-btn-primary" disabled={!title.trim() || saving}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function DeleteChatModal({
  chat,
  onDeleted,
  onClose,
}: {
  chat: ChatSummary
  onDeleted: (chatId: string) => void
  onClose: () => void
}) {
  const { state, refreshState, notify } = useWorkspace()
  const [deleting, setDeleting] = useState(false)
  const deletingRef = useRef(false)
  const parent = state.projects.find(p => p.id === chat.projectId)?.dirName || chat.projectName
  const historyLabel = `History/${parent}/${chat.dirName || chat.chatId}`

  async function confirm() {
    if (deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    try {
      await ipcCall('deleteChat', { projectId: chat.projectId, chatId: chat.chatId, deleteHistory: true })
      onDeleted(chat.chatId)
      await refreshState()
      notify('Chat & History deleted.')
      onClose()
    } catch (err) {
      notify(getErrorMessage(err))
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  return (
    <Modal title="Delete Chat?" onClose={onClose} dismissable={!deleting}>
      <div className="u-modal-body">
        <p style={{ fontSize: 13, color: 'var(--text-soft)', overflowWrap: 'anywhere' }}>
          Delete <strong>{chat.title}</strong> and its <code>{historyLabel}</code> folder?
        </p>
      </div>
      <div className="u-modal-foot">
        <button type="button" className="u-btn u-btn-ghost" autoFocus disabled={deleting} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="u-btn u-btn-danger" disabled={deleting} onClick={confirm}>
          {deleting ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </Modal>
  )
}
