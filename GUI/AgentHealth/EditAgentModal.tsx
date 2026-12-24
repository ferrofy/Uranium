import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Check, FileText, GripVertical, Pencil, Plus, Tags, X } from 'lucide-react'
import { formatRoles, getErrorMessage } from '../Common/format'
import { ipcCall } from '../Common/ipc'
import { Logo } from '../Common/Logo'
import { Modal } from '../Common/Modal'
import {
  AGENT_COLORS,
  getUnlockedModels,
  hexToRgba,
  isValidHexColor,
  normalizeEffortOptions,
  normalizeHexColor,
  resolveProvider,
} from '../Common/providers'
import {
  type AgentRecord,
  type ModelOption,
} from '../Common/types'
import { useWorkspace } from '../Common/workspace'

interface EditAgentModalProps {
  agent: AgentRecord
  maxPos?: number
  availableRoles: string[]
  onClose: () => void
  onOpenTaskMd: (agent: AgentRecord) => void
  onOpenRoleManager: () => void
  onRolesChanged?: (roles: string[]) => void
}

function toHexCandidate(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`
}

export function EditAgentModal({
  agent,
  availableRoles,
  onClose,
  onOpenTaskMd,
  onOpenRoleManager,
  onRolesChanged,
}: EditAgentModalProps) {
  const { refreshState, notify } = useWorkspace()
  const meta = resolveProvider(agent.provider)

  const [label, setLabel] = useState(agent.label || agent.agentKey)
  const [roles, setRoles] = useState<string[]>(() =>
    formatRoles(agent.roles, agent.role || meta.defaultRole),
  )
  const [customRole, setCustomRole] = useState('')
  const [editingRole, setEditingRole] = useState<string | null>(null)
  const [roleDraft, setRoleDraft] = useState('')
  const initialColor = normalizeHexColor(agent.color, meta.color)
  const [color, setColor] = useState(initialColor)
  const [hexInput, setHexInput] = useState(initialColor.toUpperCase())
  const [model, setModel] = useState(agent.model || '')
  const [effort, setEffort] = useState(agent.effort || '')
  const [modelOptions, setModelOptions] = useState<ModelOption[]>(() =>
    getUnlockedModels(agent),
  )
  const [modelsFetched, setModelsFetched] = useState(false)
  const [modelsError, setModelsError] = useState('')
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const submitLock = useRef(false)
  const roleLock = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!agent.installed || !agent.connected || agent.explicitLoggedOut) {
      setModelsFetched(false)
      setModelsError('')
      return
    }
    let active = true
    setModelsError('')
    ipcCall<ModelOption[]>('models', { agentKey: agent.agentKey })
      .then((res) => {
        if (!active || !Array.isArray(res)) return
        const unlocked = getUnlockedModels({ availableModels: res })
        setModelOptions(unlocked)
        setModelsFetched(true)
        setModel((prev) => {
          if (!prev) return prev
          return unlocked.find((item) => item.id === prev || item.baseId === prev ||
            Object.values(item.variants || {}).includes(prev))?.id || ''
        })
      })
      .catch((err) => {
        if (!active) return
        setModelsError(getErrorMessage(err))
      })
    return () => {
      active = false
    }
  }, [agent.agentKey, agent.installed, agent.connected, agent.explicitLoggedOut])

  const validModelOptions = modelOptions.filter((opt) => opt.available !== false)
  function effortsFor(modelId: string) {
    const selected = validModelOptions.find((item) => modelId ? item.id === modelId : item.default)
    return normalizeEffortOptions(selected?.efforts?.length ? selected.efforts : selected?.levels)
  }
  const allowedEfforts = effortsFor(model.trim())
  const allowedEffortIds = allowedEfforts.map((item) => item.id)
  const hexCandidate = toHexCandidate(hexInput)
  const hexValid = isValidHexColor(hexCandidate)

  useEffect(() => {
    if (!modelsFetched) return
    if (effort && !allowedEffortIds.includes(effort)) {
      setEffort('')
    }
  }, [modelsFetched, effort, allowedEffortIds])

  function applyColor(nextHex: string) {
    const normalized = normalizeHexColor(nextHex, color)
    setColor(normalized)
    setHexInput(normalized.toUpperCase())
    setFormError('')
  }

  function handleHexInputChange(raw: string) {
    setHexInput(raw.toUpperCase())
    const candidate = toHexCandidate(raw)
    if (isValidHexColor(candidate)) {
      setColor(candidate.toLowerCase())
      setFormError('')
    }
  }

  function handleModelChange(nextModel: string) {
    setModel(nextModel)
    if (effort && !effortsFor(nextModel).some((item) => item.id === effort)) {
      setEffort('')
    }
  }

  function togglePresetRole(preset: string) {
    const key = preset.toLowerCase()
    setRoles((prev) => {
      const exists = prev.some((r) => r.toLowerCase() === key)
      if (exists) return prev.filter((r) => r.toLowerCase() !== key)
      return [...prev, preset]
    })
  }

  function addCustomRole() {
    const trimmed = customRole.trim().slice(0, 40)
    if (!trimmed) return
    const key = trimmed.toLowerCase()
    setRoles((prev) => (prev.some((r) => r.toLowerCase() === key) ? prev : [...prev, trimmed]))
    setCustomRole('')
  }

  function removeRole(target: string) {
    setRoles((prev) => prev.filter((r) => r !== target))
    if (editingRole === target) setEditingRole(null)
  }

  async function saveInlineRoleRename(oldRole: string) {
    if (roleLock.current) return
    const trimmed = roleDraft.trim().slice(0, 40)
    if (!trimmed) return
    if (trimmed === oldRole) {
      setEditingRole(null)
      return
    }
    const oldKey = oldRole.toLowerCase()
    const isGlobal = availableRoles.some((r) => r.toLowerCase() === oldKey)
    if (isGlobal) {
      roleLock.current = true
      try {
        const res = await ipcCall<{ roles?: string[] } | string[]>('editRole', {
          oldRole,
          newRole: trimmed,
        })
        const nextPresets = Array.isArray(res)
          ? res
          : Array.isArray(res?.roles)
            ? res.roles
            : availableRoles.map((r) => (r.toLowerCase() === oldKey ? trimmed : r))
        onRolesChanged?.(nextPresets)
        await refreshState()
      } catch (err) {
        const message = getErrorMessage(err)
        if (mountedRef.current) setFormError(message)
        notify(message)
        return
      } finally {
        roleLock.current = false
      }
    }
    if (!mountedRef.current) return
    setRoles((prev) => {
      const next: string[] = []
      const seen = new Set<string>()
      for (const item of prev) {
        const mapped = item.toLowerCase() === oldKey ? trimmed : item
        const key = mapped.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        next.push(mapped)
      }
      return next
    })
    setEditingRole(null)
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (saving || submitLock.current) return
    if (!hexValid) {
      setFormError('Enter a valid #RRGGBB hex color.')
      return
    }
    submitLock.current = true
    setFormError('')
    setSaving(true)
    const finalRoles = roles.length ? roles : [meta.defaultRole || 'Other']
    const safeModel = modelsFetched
        ? (validModelOptions.some((opt) => opt.id === model.trim()) ? model.trim() : '')
        : model.trim()
    const safeEffort =
      (!modelsFetched || allowedEffortIds.includes(effort)) ? effort.trim() : ''
    try {
      const safeColor = normalizeHexColor(hexCandidate, meta.color)
      await ipcCall('updateAgent', {
        agentKey: agent.agentKey,
        label: label.trim() || agent.label || agent.agentKey,
        role: finalRoles.join(', '),
        roles: finalRoles,
        color: safeColor,
        model: safeModel,
        effort: safeEffort,
      })
      await refreshState()
      notify('Agent updated.')
      onClose()
    } catch (err) {
      const message = getErrorMessage(err)
      if (mountedRef.current) setFormError(message)
      notify(message)
    } finally {
      submitLock.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  const accentVars = {
    '--agent-accent': color,
    '--agent-soft': hexToRgba(color, 0.16),
    '--agent-border': hexToRgba(color, 0.42),
    '--agent-glow': hexToRgba(color, 0.36),
  } as CSSProperties

  return (
    <Modal
      title="Edit Agent"
      onClose={onClose}
      accentColor={hexToRgba(color, 0.5)}
    >
      <form onSubmit={handleSubmit} style={accentVars}>
        <div className="u-modal-body">
          {formError && (
            <div className="u-modal-error" role="alert">
              <span>{formError}</span>
            </div>
          )}
          <div className="u-edit-hero">
            <div className="u-edit-hero-avatar">
              <Logo provider={agent.provider} size={24} />
              <i
                className="u-edit-hero-dot"
                style={{
                  backgroundColor: color,
                  boxShadow: `0 0 10px ${hexToRgba(color, 0.85)}`,
                }}
              />
            </div>
            <div className="u-edit-hero-meta">
              <strong className="u-clip">{label.trim() || agent.label || agent.agentKey}</strong>
            </div>
            <span className="u-edit-hero-pos" title="Reorder by dragging cards">
              <GripVertical size={12} style={{ color }} />
              <span>#{agent.pos ?? 1} · Drag</span>
            </span>
          </div>

          <section className="u-edit-section" style={{ '--stagger-i': 0 } as CSSProperties}>
            <span className="u-edit-section-label">Identity</span>
            <label className="u-field">
              <span>Display Name</span>
              <input
                value={label}
                maxLength={64}
                placeholder={agent.agentKey}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
          </section>

          <section className="u-edit-section" style={{ '--stagger-i': 1 } as CSSProperties}>
            <div className="u-field-head">
              <span className="u-edit-section-label">Roles</span>
              <button
                type="button"
                className="u-btn u-btn-ghost u-inline-link-btn"
                onClick={() => {
                  onClose()
                  onOpenRoleManager()
                }}
              >
                <Tags size={12} />
                <span>Manage</span>
              </button>
            </div>

            <div className="u-role-chip-list">
              {roles.map((r) =>
                editingRole === r ? (
                  <div key={r} className="u-role-edit-inline">
                    <input
                      value={roleDraft}
                      maxLength={40}
                      autoFocus
                      onChange={(e) => setRoleDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          saveInlineRoleRename(r)
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          e.nativeEvent.stopPropagation()
                          setEditingRole(null)
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="u-role-chip-icon"
                      aria-label="Save role name"
                      onClick={() => saveInlineRoleRename(r)}
                    >
                      <Check size={12} />
                    </button>
                    <button
                      type="button"
                      className="u-role-chip-icon danger"
                      aria-label="Cancel role edit"
                      onClick={() => setEditingRole(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <span
                    key={r}
                    className="u-role-chip selected"
                    style={{
                      borderColor: hexToRgba(color, 0.54),
                      background: hexToRgba(color, 0.18),
                    }}
                  >
                    <i className="u-role-chip-dot" style={{ backgroundColor: color, color }} />
                    <span>{r}</span>
                    <button
                      type="button"
                      className="u-role-chip-icon"
                      aria-label={`Rename ${r}`}
                      onClick={() => {
                        setEditingRole(r)
                        setRoleDraft(r)
                      }}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      className="u-role-chip-icon danger"
                      aria-label={`Remove ${r}`}
                      onClick={() => removeRole(r)}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ),
              )}
              {roles.length === 0 && <span className="u-role-empty-hint">Pick or add a role</span>}
            </div>

            {availableRoles.length > 0 && (
              <div className="u-role-presets">
                {availableRoles.map((preset) => {
                  const active = roles.some((r) => r.toLowerCase() === preset.toLowerCase())
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`u-role-preset ${active ? 'active' : ''}`}
                      style={
                        active
                          ? {
                              borderColor: hexToRgba(color, 0.55),
                              background: hexToRgba(color, 0.16),
                              color: '#ffffff',
                            }
                          : undefined
                      }
                      onClick={() => togglePresetRole(preset)}
                    >
                      {preset}
                    </button>
                  )
                })}
              </div>
            )}

            <div className="u-role-add-row">
              <input
                value={customRole}
                maxLength={40}
                placeholder="Add custom role"
                onChange={(e) => setCustomRole(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addCustomRole()
                  }
                }}
              />
              <button
                type="button"
                className="u-btn"
                disabled={!customRole.trim()}
                onClick={addCustomRole}
              >
                <Plus size={13} />
                <span>Add</span>
              </button>
            </div>
          </section>

          <section className="u-edit-section" style={{ '--stagger-i': 2 } as CSSProperties}>
            <div className="u-field-head">
              <span className="u-edit-section-label">Color</span>
              <div className="u-hex-controls">
                <input
                  type="color"
                  className="u-color-native"
                  aria-label="Pick hex color"
                  value={isValidHexColor(color) ? color : meta.color}
                  onChange={(e) => applyColor(e.target.value)}
                />
                <input
                  type="text"
                  className={`u-hex-input ${hexValid ? '' : 'invalid'}`.trim()}
                  maxLength={7}
                  value={hexInput}
                  aria-label="Hex color code"
                  aria-invalid={!hexValid}
                  placeholder="#38BDF8"
                  onChange={(e) => handleHexInputChange(e.target.value)}
                  onBlur={() => {
                    setHexInput(color.toUpperCase())
                    if (formError === 'Enter a valid #RRGGBB hex color.') setFormError('')
                  }}
                />
              </div>
            </div>
            <div className="u-swatch-grid-rich">
              {AGENT_COLORS.map((hex) => {
                const active = color.toLowerCase() === hex.toLowerCase()
                return (
                  <button
                    key={hex}
                    type="button"
                    className={`u-swatch-rich ${active ? 'active' : ''}`}
                    style={
                      {
                        backgroundColor: hex,
                        '--swatch-glow': hexToRgba(hex, 0.55),
                      } as CSSProperties
                    }
                    aria-label={hex}
                    onClick={() => applyColor(hex)}
                  >
                    {active && <Check size={13} strokeWidth={2.8} />}
                  </button>
                )
              })}
            </div>
          </section>

          <section className="u-edit-section" style={{ '--stagger-i': 4 } as CSSProperties}>
            <div className="u-form-row-2">
              <label className="u-field">
                <span>Model</span>
                <select
                  aria-label="Model"
                  value={validModelOptions.some((opt) => opt.id === model) ? model : ''}
                  disabled={validModelOptions.length === 0}
                  onChange={(e) => handleModelChange(e.target.value)}
                >
                  <option value="">Default</option>
                  {validModelOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label || opt.name || opt.id}
                    </option>
                  ))}
                </select>
                {modelsError ? (
                  <span className="u-field-note">{modelsError}</span>
                ) : modelsFetched && validModelOptions.length === 0 ? (
                  <span className="u-field-note">No unlocked models.</span>
                ) : null}
              </label>

              <label className="u-field">
                <span>Effort</span>
                <select
                  aria-label="Effort"
                  value={allowedEffortIds.includes(effort) ? effort : ''}
                  disabled={allowedEfforts.length === 0}
                  onChange={(e) => setEffort(e.target.value)}
                >
                  <option value="">Default</option>
                  {allowedEfforts.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </section>
        </div>

        <div className="u-modal-foot u-modal-foot-split">
          <button
            type="button"
            className="u-btn u-btn-ghost"
            onClick={() => {
              onClose()
              onOpenTaskMd(agent)
            }}
          >
            <FileText size={13} />
            <span>Task.md</span>
          </button>
          <div className="u-modal-foot-actions">
            <button type="button" className="u-btn u-btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="u-btn u-btn-primary u-btn-save"
              disabled={saving || !hexValid}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
