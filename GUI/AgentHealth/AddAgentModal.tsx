import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Check, Plus, X } from 'lucide-react'
import { getErrorMessage } from '../Common/format'
import { ipcCall } from '../Common/ipc'
import { Logo } from '../Common/Logo'
import { Modal } from '../Common/Modal'
import {
  AGENT_COLORS,
  DEFAULT_ROLES,
  PROVIDERS,
  hexToRgba,
  isValidHexColor,
  normalizeHexColor,
  resolveProvider,
  type WireProviderId,
} from '../Common/providers'
import {
  DEFAULT_WSL_DISTRO,
  type AgentRecord,
  type AgentRuntime,
} from '../Common/types'
import { useWorkspace } from '../Common/workspace'

interface AddAgentModalProps {
  onClose: () => void
  agents?: AgentRecord[]
  roles?: string[]
}

function nextAgentSlot(agents: AgentRecord[], provider: WireProviderId): string {
  const used = new Set<number>()
  for (const agent of agents) {
    if (resolveProvider(agent.provider).wireId !== provider) continue
    const match = /^Agent_(\d+)$/.exec(agent.agentFolder || '')
    if (match) {
      used.add(Number(match[1]))
      continue
    }
    const keyMatch = /Agent_(\d+)$/.exec(agent.agentKey || '')
    if (keyMatch) used.add(Number(keyMatch[1]))
  }
  let num = 1
  while (used.has(num)) num += 1
  return `Agent_${num}`
}

const WSL_DISTRO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/

function toHexCandidate(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`
}

export function AddAgentModal({ onClose, agents: propAgents, roles: propRoles }: AddAgentModalProps) {
  const { state, refreshState, notify } = useWorkspace()
  const [provider, setProvider] = useState<WireProviderId>(PROVIDERS[0].wireId)
  const [fetchedRoles, setFetchedRoles] = useState<string[] | null>(null)
  const [name, setName] = useState('')
  const [roles, setRoles] = useState<string[]>(() => [PROVIDERS[0].defaultRole])
  const [rolesTouched, setRolesTouched] = useState(false)
  const [customRole, setCustomRole] = useState('')
  const [color, setColor] = useState(PROVIDERS[0].color)
  const [hexInput, setHexInput] = useState(PROVIDERS[0].color.toUpperCase())
  const [colorTouched, setColorTouched] = useState(false)
  const [preferredRuntime, setRuntime] = useState<AgentRuntime>('wsl')
  const [wslDistro, setWslDistro] = useState(state.workspaceSettings?.defaultWslDistro || DEFAULT_WSL_DISTRO)
  const [taskMd, setTaskMd] = useState('')
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const submitLock = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (propRoles !== undefined || state.roles !== undefined) return
    let active = true
    ipcCall<string[]>('listRoles')
      .then((res) => {
        if (active && Array.isArray(res) && res.length) setFetchedRoles(res)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [propRoles, state.roles])

  const allAgents = propAgents ?? state.agents
  const availableRoles = propRoles ?? state.roles ?? fetchedRoles ?? DEFAULT_ROLES
  const selectedMeta = PROVIDERS.find((p) => p.wireId === provider) || PROVIDERS[0]
  const slotPreview = useMemo(() => nextAgentSlot(allAgents, provider), [allAgents, provider])
  const secondAccount = slotPreview === 'Agent_2'
  const runtime = secondAccount ? 'wsl' : preferredRuntime
  const hexCandidate = toHexCandidate(hexInput)
  const hexValid = isValidHexColor(hexCandidate)
  const trimmedDistro = wslDistro.trim()
  const wslDistroValid = runtime !== 'wsl' || trimmedDistro === '' || WSL_DISTRO_RE.test(trimmedDistro)

  function handleSelectProvider(nextId: WireProviderId) {
    const nextMeta = PROVIDERS.find((p) => p.wireId === nextId) || PROVIDERS[0]
    setProvider(nextId)
    setRuntime('wsl')
    if (!colorTouched) {
      setColor(nextMeta.color)
      setHexInput(nextMeta.color.toUpperCase())
    }
    if (!rolesTouched) setRoles([nextMeta.defaultRole])
  }

  function applyColor(nextHex: string) {
    setColorTouched(true)
    const normalized = normalizeHexColor(nextHex, color)
    setColor(normalized)
    setHexInput(normalized.toUpperCase())
    setFormError('')
  }

  function handleHexInputChange(raw: string) {
    setColorTouched(true)
    setHexInput(raw.toUpperCase())
    const candidate = toHexCandidate(raw)
    if (isValidHexColor(candidate)) {
      setColor(candidate.toLowerCase())
      setFormError('')
    }
  }

  function togglePresetRole(preset: string) {
    setRolesTouched(true)
    const key = preset.toLowerCase()
    setRoles((prev) => {
      if (prev.some((r) => r.toLowerCase() === key)) {
        return prev.filter((r) => r.toLowerCase() !== key)
      }
      return [...prev, preset]
    })
  }

  function addCustomRole() {
    const trimmed = customRole.trim().slice(0, 40)
    if (!trimmed) return
    setRolesTouched(true)
    const key = trimmed.toLowerCase()
    setRoles((prev) => (prev.some((r) => r.toLowerCase() === key) ? prev : [...prev, trimmed]))
    setCustomRole('')
  }

  function removeRole(target: string) {
    setRolesTouched(true)
    setRoles((prev) => prev.filter((r) => r !== target))
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (saving || submitLock.current) return
    if (!hexValid) {
      setFormError('Enter a valid #RRGGBB hex color.')
      return
    }
    if (!wslDistroValid) {
      setFormError('Invalid WSL distro name.')
      return
    }
    submitLock.current = true
    setFormError('')
    setSaving(true)
    const finalRoles = roles.length ? roles : [selectedMeta.defaultRole || 'Other']
    try {
      const safeColor = normalizeHexColor(hexCandidate, selectedMeta.color)
      await ipcCall('createAgent', {
        provider,
        name: name.trim() || undefined,
        role: finalRoles.join(', '),
        roles: finalRoles,
        color: safeColor,
        runtime,
        wslDistro: runtime === 'wsl' ? (trimmedDistro || DEFAULT_WSL_DISTRO) : undefined,
        taskMd: taskMd.trim() || undefined,
      })
      if (runtime === 'wsl' && !state.wslPaused) await ipcCall('refresh').catch(() => undefined)
      await refreshState()
      notify(runtime === 'wsl' ? 'WSL agent added. Sign in from its card in Agent Health.' : 'Agent added.')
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
      title="Add Agent"
      subtitle={`${selectedMeta.name} · ${slotPreview}`}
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
          <section className="u-edit-section" style={{ '--stagger-i': 0 } as CSSProperties}>
            <div className="u-field-head">
              <span className="u-edit-section-label">Provider</span>
              <span className="u-pill">{slotPreview}</span>
            </div>
            <div className="u-provider-pick">
              {PROVIDERS.map((meta) => {
                const active = meta.wireId === provider
                return (
                  <button
                    key={meta.wireId}
                    type="button"
                    className={`u-provider-chip ${active ? 'active' : ''}`}
                    style={
                      active
                        ? {
                            borderColor: meta.color,
                            background: hexToRgba(meta.color, 0.16),
                            boxShadow: `0 0 16px ${hexToRgba(meta.color, 0.22)}`,
                          }
                        : undefined
                    }
                    data-cursor-color={meta.color}
                    onClick={() => handleSelectProvider(meta.wireId)}
                  >
                    <Logo provider={meta.wireId} size={20} />
                    <span className="u-clip" style={{ maxWidth: '100%' }}>
                      {meta.shortName}
                    </span>
                  </button>
                )
              })}
            </div>
            <label className="u-field">
              <span>Name</span>
              <input
                value={name}
                maxLength={60}
                placeholder={`${selectedMeta.name} ${slotPreview.replace('_', ' ')}`}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          </section>

          <section className="u-edit-section" style={{ '--stagger-i': 1 } as CSSProperties}>
            <span className="u-edit-section-label">Roles</span>
            <div className="u-role-chip-list">
              {roles.map((r) => (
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
                    className="u-role-chip-icon danger"
                    aria-label={`Remove ${r}`}
                    onClick={() => removeRole(r)}
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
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
                  value={isValidHexColor(color) ? color : selectedMeta.color}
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

          <section className="u-edit-section" style={{ '--stagger-i': 3 } as CSSProperties}>
            <div className="u-field-head">
              <span className="u-edit-section-label">Runtime</span>
              <div className="u-seg-toggle" role="tablist" aria-label="Runtime">
                <button
                  type="button"
                  role="tab"
                  disabled={secondAccount}
                  aria-selected={runtime === 'windows'}
                  className={runtime === 'windows' ? 'active' : ''}
                  onClick={() => setRuntime('windows')}
                >
                  Windows
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={runtime === 'wsl'}
                  className={runtime === 'wsl' ? 'active' : ''}
                  onClick={() => setRuntime('wsl')}
                >
                  WSL
                </button>
              </div>
            </div>
            {secondAccount && <span className="u-field-note">Account 2 uses WSL to keep your Windows sign-in separate.</span>}
            {runtime === 'wsl' && (
              <label className="u-field">
                <span>Distro</span>
                <input
                  className={!wslDistroValid ? 'u-field-input-invalid' : undefined}
                  maxLength={64}
                  value={wslDistro}
                  aria-invalid={!wslDistroValid}
                  placeholder={DEFAULT_WSL_DISTRO}
                  onChange={(e) => {
                    setWslDistro(e.target.value)
                    if (formError === 'Invalid WSL distro name.') setFormError('')
                  }}
                />
                {!wslDistroValid && (
                  <span className="u-field-note">Use letters, numbers, dot, underscore, or dash.</span>
                )}
              </label>
            )}
          </section>

          <section className="u-edit-section" style={{ '--stagger-i': 4 } as CSSProperties}>
            <span className="u-edit-section-label">Task.md</span>
            <textarea
              className="u-field-code"
              rows={3}
              value={taskMd}
              placeholder="Optional instructions"
              onChange={(e) => setTaskMd(e.target.value)}
            />
          </section>
        </div>

        <div className="u-modal-foot">
          <button type="button" className="u-btn u-btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="u-btn u-btn-primary u-btn-save"
            disabled={saving || !hexValid || !wslDistroValid}
          >
            {saving ? 'Creating…' : 'Create Agent'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
