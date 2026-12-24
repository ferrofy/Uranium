import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { getErrorMessage } from '../Common/format'
import { ipcCall } from '../Common/ipc'
import { Modal } from '../Common/Modal'
import { useWorkspace } from '../Common/workspace'

interface RoleManagerModalProps {
  roles: string[]
  onRolesChange: (roles: string[]) => void
  onClose: () => void
}

function extractRoles(result: unknown, fallback: string[]): string[] {
  if (Array.isArray(result)) return result.map(String).filter(Boolean)
  if (result && typeof result === 'object' && 'roles' in result) {
    const next = (result as { roles?: unknown }).roles
    if (Array.isArray(next)) return next.map(String).filter(Boolean)
  }
  return fallback
}

export function RoleManagerModal({ roles, onRolesChange, onClose }: RoleManagerModalProps) {
  const { refreshState, notify } = useWorkspace()
  const [newRole, setNewRole] = useState('')
  const [editingRole, setEditingRole] = useState<string | null>(null)
  const [draftName, setDraftName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyLock = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function handleAdd(e: FormEvent) {
    e.preventDefault()
    const trimmed = newRole.trim()
    if (!trimmed || busy || busyLock.current) return
    if (roles.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      setError('Role already exists.')
      return
    }
    busyLock.current = true
    setError('')
    setBusy(true)
    try {
      const res = await ipcCall<string[] | { roles?: string[] }>('addRole', { role: trimmed })
      onRolesChange(extractRoles(res, [...roles, trimmed]))
      if (mountedRef.current) setNewRole('')
      await refreshState()
      notify('Role added.')
    } catch (err) {
      const message = getErrorMessage(err)
      if (mountedRef.current) setError(message)
      notify(message)
    } finally {
      busyLock.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  function startEdit(role: string) {
    setError('')
    setEditingRole(role)
    setDraftName(role)
  }

  async function saveEdit(oldRole: string) {
    const trimmed = draftName.trim()
    if (!trimmed || busy || busyLock.current) return
    if (trimmed === oldRole) {
      setError('')
      setEditingRole(null)
      return
    }
    if (
      trimmed.toLowerCase() !== oldRole.toLowerCase() &&
      roles.some((r) => r.toLowerCase() === trimmed.toLowerCase())
    ) {
      setError('Role already exists.')
      return
    }
    busyLock.current = true
    setError('')
    setBusy(true)
    try {
      const res = await ipcCall<{ roles?: string[] } | string[]>('editRole', {
        oldRole,
        newRole: trimmed,
      })
      onRolesChange(
        extractRoles(
          res,
          roles.map((r) => (r === oldRole ? trimmed : r)),
        ),
      )
      if (mountedRef.current) setEditingRole(null)
      await refreshState()
      notify('Role updated.')
    } catch (err) {
      const message = getErrorMessage(err)
      if (mountedRef.current) setError(message)
      notify(message)
    } finally {
      busyLock.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleDelete(role: string) {
    if (busy || busyLock.current) return
    busyLock.current = true
    setError('')
    setBusy(true)
    try {
      const res = await ipcCall<{ roles?: string[] } | string[]>('deleteRole', { role })
      onRolesChange(
        extractRoles(
          res,
          roles.filter((r) => r !== role),
        ),
      )
      if (mountedRef.current && editingRole === role) setEditingRole(null)
      await refreshState()
      notify('Role deleted.')
    } catch (err) {
      const message = getErrorMessage(err)
      if (mountedRef.current) setError(message)
      notify(message)
    } finally {
      busyLock.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <Modal title="Roles" subtitle={`${roles.length} presets`} onClose={onClose}>
      <div className="u-modal-body">
        {error && (
          <div className="u-modal-error" role="alert">
            <span>{error}</span>
          </div>
        )}
        <form className="u-role-add-row" onSubmit={handleAdd}>
          <input
            value={newRole}
            maxLength={40}
            placeholder="New role"
            disabled={busy}
            onChange={(e) => {
              setNewRole(e.target.value)
              if (error) setError('')
            }}
          />
          <button
            type="submit"
            className="u-btn u-btn-primary"
            disabled={busy || !newRole.trim()}
          >
            <Plus size={14} />
            <span>Add</span>
          </button>
        </form>

        <div className="u-role-list">
          {roles.length === 0 ? (
            <div className="u-role-empty">No roles</div>
          ) : (
            roles.map((role, idx) => {
              const editing = editingRole === role
              return (
                <div
                  key={role}
                  className="u-role-row"
                  style={{ '--stagger-i': Math.min(idx, 12) } as CSSProperties}
                >
                  {editing ? (
                    <>
                      <input
                        className="u-role-row-input"
                        value={draftName}
                        maxLength={40}
                        autoFocus
                        disabled={busy}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            saveEdit(role)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            e.nativeEvent.stopPropagation()
                            setEditingRole(null)
                            setError('')
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="u-icon-btn"
                        aria-label={`Save ${role}`}
                        disabled={busy || !draftName.trim()}
                        onClick={() => saveEdit(role)}
                      >
                        <Check size={14} />
                      </button>
                      <button
                        type="button"
                        className="u-icon-btn"
                        aria-label="Cancel rename"
                        disabled={busy}
                        onClick={() => {
                          setEditingRole(null)
                          setError('')
                        }}
                      >
                        <X size={14} />
                      </button>
                    </>
                  ) : (
                    <>
                      <i className="u-role-row-dot" aria-hidden="true" />
                      <span className="u-role-row-name u-clip">{role}</span>
                      <button
                        type="button"
                        className="u-icon-btn"
                        aria-label={`Edit ${role}`}
                        disabled={busy}
                        onClick={() => startEdit(role)}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="u-icon-btn u-role-row-delete"
                        aria-label={`Delete ${role}`}
                        disabled={busy}
                        onClick={() => handleDelete(role)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>

      <div className="u-modal-foot">
        <button type="button" className="u-btn u-btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  )
}
