import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react'
import {
  ArrowRight,
  Clock,
  FileWarning,
  Plus,
  RotateCw,
  SlidersHorizontal,
  Tags,
} from 'lucide-react'
import { formatCountdown, getErrorMessage } from '../Common/format'
import { copyProviderLoginUrl, copyToClipboard, ipcCall } from '../Common/ipc'
import { COMING_SOON_LABEL, DEFAULT_ROLES, resolveProvider } from '../Common/providers'
import { DEFAULT_QUOTA_THRESHOLD, type AgentRecord, type HandoffState } from '../Common/types'
import { useWorkspace } from '../Common/workspace'
import { AgentCard } from './AgentCard'
import { EditAgentModal } from './EditAgentModal'
import { RoleManagerModal } from './RoleManagerModal'
import './agentHealth.css'

interface AgentHealthViewProps {
  roles?: string[]
  handoff?: HandoffState | null
  nextRefreshAt?: number | null
}

const MIN_QUOTA_THRESHOLD = 0
const MAX_QUOTA_THRESHOLD = 95

function clampQuotaThreshold(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_QUOTA_THRESHOLD
  return Math.max(MIN_QUOTA_THRESHOLD, Math.min(MAX_QUOTA_THRESHOLD, Math.round(value)))
}

function sortAgentsByPos(list: AgentRecord[]): AgentRecord[] {
  return [...list].sort((a, b) => {
    const posA = typeof a.pos === 'number' && Number.isFinite(a.pos) ? a.pos : 999
    const posB = typeof b.pos === 'number' && Number.isFinite(b.pos) ? b.pos : 999
    if (posA !== posB) return posA - posB
    return a.agentKey.localeCompare(b.agentKey)
  })
}

function raceStatusLabel(handoff: HandoffState): string {
  switch (handoff.raceStatus) {
    case 'waiting_reset':
      return 'Waiting reset'
    case 'claimed_by_fallback':
      return 'Claimed'
    case 'original_recovered':
      return 'Recovered'
    default:
      return handoff.state === 'stopped' ? 'Paused' : 'Active'
  }
}

export function AgentHealthView({
  roles: propRoles,
  handoff: propHandoff,
  nextRefreshAt: propNextRefreshAt,
}: AgentHealthViewProps = {}) {
  const {
    state,
    project,
    liveByAgent,
    executionMode,
    quotaThreshold,
    setExecutionMode,
    setQuotaThreshold,
    refreshState,
    setRoute,
    openTaskEditor,
    openAddAgent,
    notify,
  } = useWorkspace()

  const [refreshing, setRefreshing] = useState(false)
  const [refreshingTokens, setRefreshingTokens] = useState(false)
  const [localRoles, setLocalRoles] = useState<string[] | null>(null)
  const [localHandoff, setLocalHandoff] = useState<HandoffState | null>(null)
  const [editTarget, setEditTarget] = useState<AgentRecord | null>(null)
  const [roleManagerOpen, setRoleManagerOpen] = useState(false)
  const [localOrder, setLocalOrder] = useState<string[] | null>(null)
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dropState, setDropState] = useState<{
    targetKey: string
    position: 'before' | 'after'
  } | null>(null)
  const safeMode = executionMode === 'parallel' ? 'parallel' : 'one_go'
  const safeQuotaThreshold = clampQuotaThreshold(quotaThreshold)
  const [thresholdDraft, setThresholdDraft] = useState(() => String(safeQuotaThreshold))
  const [nowMs, setNowMs] = useState(() => Date.now())
  const spinTimers = useRef<number[]>([])
  const mountedRef = useRef(true)

  useEffect(() => {
    setThresholdDraft(String(safeQuotaThreshold))
  }, [safeQuotaThreshold])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      for (const id of spinTimers.current) window.clearTimeout(id)
    }
  }, [])

  useEffect(() => {
    if (propRoles !== undefined || state.roles !== undefined) return
    let active = true
    ipcCall<string[]>('listRoles')
      .then((res) => {
        if (active && Array.isArray(res)) setLocalRoles(res)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [propRoles, state.roles])

  useEffect(() => {
    if (state.roles !== undefined) setLocalRoles(null)
  }, [state.roles])

  useEffect(() => {
    if (propHandoff !== undefined || state.handoff !== undefined) return
    let active = true
    ipcCall<HandoffState | null>('getHandoffState')
      .then((res) => {
        if (active && res && typeof res === 'object') setLocalHandoff(res)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [propHandoff, state.handoff])

  const effectiveRoles = propRoles ?? localRoles ?? state.roles ?? DEFAULT_ROLES
  const effectiveHandoff = propHandoff ?? state.handoff ?? localHandoff ?? null
  const effectiveNextRefreshAt =
    propNextRefreshAt ?? state.nextRefreshAt ?? effectiveHandoff?.nextRefreshAt ?? null
  const showHandoffBanner =
    effectiveHandoff?.state === 'handoff' || effectiveHandoff?.state === 'stopped'

  const hasLiveTimer = useMemo(() => {
    if (
      typeof effectiveNextRefreshAt === 'number' &&
      Number.isFinite(effectiveNextRefreshAt) &&
      effectiveNextRefreshAt > 0
    ) {
      return true
    }
    if (
      typeof effectiveHandoff?.nextResetAt === 'number' &&
      Number.isFinite(effectiveHandoff.nextResetAt) &&
      effectiveHandoff.nextResetAt > 0
    ) {
      return true
    }
    return state.agents.some((agent) => {
      const live = liveByAgent[agent.agentKey]
      return (
        agent.status === 'retrying' ||
        live?.status === 'retrying' ||
        (typeof agent.nextRetryAt === 'number' &&
          Number.isFinite(agent.nextRetryAt) &&
          agent.nextRetryAt > 0) ||
        (typeof live?.nextRetryAt === 'number' &&
          Number.isFinite(live.nextRetryAt) &&
          live.nextRetryAt > 0) ||
        (agent.windows || []).some(
          (win) => Boolean(win) && typeof win.reset === 'number' && Number.isFinite(win.reset) && win.reset > 0,
        ) ||
        Boolean(agent.fiveHourWindow?.reset && Number.isFinite(agent.fiveHourWindow.reset)) ||
        Boolean(agent.weeklyWindow?.reset && Number.isFinite(agent.weeklyWindow.reset)) ||
        Boolean(agent.usageWindow?.reset && Number.isFinite(agent.usageWindow.reset))
      )
    })
  }, [effectiveNextRefreshAt, effectiveHandoff?.nextResetAt, state.agents, liveByAgent])

  useEffect(() => {
    if (!hasLiveTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasLiveTimer])

  const sortedAgents = useMemo(() => {
    const base = sortAgentsByPos(state.agents)
    if (!localOrder) return base
    const byKey = new Map(base.map((agent) => [agent.agentKey, agent]))
    const ordered: AgentRecord[] = []
    for (const key of localOrder) {
      const found = byKey.get(key)
      if (!found) continue
      ordered.push(found)
      byKey.delete(key)
    }
    for (const rest of byKey.values()) ordered.push(rest)
    return ordered
  }, [state.agents, localOrder])

  useEffect(() => {
    if (!localOrder) return
    const currentKeys = sortAgentsByPos(state.agents).map((a) => a.agentKey)
    if (
      currentKeys.length === localOrder.length &&
      currentKeys.every((key, idx) => key === localOrder[idx])
    ) {
      setLocalOrder(null)
    }
  }, [state.agents, localOrder])

  const providerCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const agent of state.agents) {
      const id = resolveProvider(agent.provider).id
      counts.set(id, (counts.get(id) || 0) + 1)
    }
    return counts
  }, [state.agents])

  function finishWithMinSpin(start: number, setter: (value: boolean) => void) {
    if (!mountedRef.current) return
    const elapsed = Date.now() - start
    const wait = Math.max(0, 420 - elapsed)
    if (wait === 0) {
      setter(false)
      return
    }
    const id = window.setTimeout(() => {
      if (mountedRef.current) setter(false)
    }, wait)
    spinTimers.current.push(id)
  }

  async function handleRefresh() {
    if (refreshing) return
    const start = Date.now()
    setRefreshing(true)
    try {
      await ipcCall('refresh')
      await refreshState()
    } catch (err) {
      notify(getErrorMessage(err))
    } finally {
      finishWithMinSpin(start, setRefreshing)
    }
  }

  async function handleRefreshTokens() {
    if (refreshingTokens) return
    const start = Date.now()
    setRefreshingTokens(true)
    try {
      await ipcCall('refreshTokensNow', project ? { projectId: project.id } : {})
      await refreshState()
      if (propHandoff === undefined && state.handoff === undefined) {
        ipcCall<HandoffState | null>('getHandoffState')
          .then((res) => {
            if (mountedRef.current && res && typeof res === 'object') setLocalHandoff(res)
          })
          .catch(() => {})
      }
    } catch (err) {
      notify(getErrorMessage(err))
    } finally {
      finishWithMinSpin(start, setRefreshingTokens)
    }
  }

  async function handleLogout(agentKey: string) {
    try {
      await ipcCall('logout', { agentKey })
      await refreshState()
      notify('Logged out.')
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  async function handleSignIn(agentKey: string, method: 'system' | 'browser') {
    try {
      await ipcCall('signIn', { agentKey, method })
      await refreshState()
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  async function handleCopyLink(agentKey: string, start: boolean): Promise<boolean> {
    try {
      const res = await copyProviderLoginUrl(agentKey, start)
      if (res?.copied) {
        if (res.live || start) await refreshState()
        notify('Link copied.')
        return true
      }
      notify('Copy failed.')
      return false
    } catch (err) {
      notify(getErrorMessage(err))
      return false
    }
  }

  async function handleCopyCode(text: string) {
    const ok = await copyToClipboard(text)
    notify(ok ? 'Code copied.' : 'Copy failed.')
  }

  async function handleCancelLogin(agentKey: string) {
    try {
      await ipcCall('cancelLogin', { agentKey })
      await refreshState()
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  async function handleOpenLoginUrl(agentKey: string) {
    try {
      await ipcCall('openLoginUrl', { agentKey })
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  async function handleSubmitCode(agentKey: string, code: string) {
    try {
      await ipcCall('submitLoginCode', { agentKey, code })
      await refreshState()
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  async function handleRemove(agentKey: string) {
    try {
      await ipcCall('removeAgent', { agentKey })
      await refreshState()
      notify('Agent removed.')
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  function handleDragStart(agentKey: string) {
    setDraggingKey(agentKey)
    setDropState(null)
  }

  function handleDragOver(e: DragEvent<HTMLElement>, targetKey: string) {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (!draggingKey || draggingKey === targetKey) {
      setDropState(null)
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const position = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
    setDropState((prev) =>
      prev && prev.targetKey === targetKey && prev.position === position
        ? prev
        : { targetKey, position },
    )
  }

  async function handleDrop(e: DragEvent<HTMLElement>, targetKey: string) {
    e.preventDefault()
    const sourceKey = draggingKey || e.dataTransfer.getData('text/plain')
    const position = dropState?.targetKey === targetKey ? dropState.position : 'before'
    setDraggingKey(null)
    setDropState(null)
    if (!sourceKey || sourceKey === targetKey) return

    const currentKeys = sortedAgents.map((agent) => agent.agentKey)
    const fromIdx = currentKeys.indexOf(sourceKey)
    const targetIdx = currentKeys.indexOf(targetKey)
    if (fromIdx < 0 || targetIdx < 0) return

    const nextKeys = currentKeys.filter((key) => key !== sourceKey)
    let insertIdx = nextKeys.indexOf(targetKey)
    if (position === 'after') insertIdx += 1
    nextKeys.splice(Math.max(0, insertIdx), 0, sourceKey)

    if (nextKeys.every((key, idx) => key === currentKeys[idx])) return

    setLocalOrder(nextKeys)
    try {
      await ipcCall('reorderAgents', { orderedKeys: nextKeys })
      await refreshState()
    } catch (err) {
      setLocalOrder(null)
      notify(getErrorMessage(err))
    }
  }

  function handleDragEnd() {
    setDraggingKey(null)
    setDropState(null)
  }

  const refreshCountdown = effectiveNextRefreshAt
    ? formatCountdown(effectiveNextRefreshAt, nowMs)
    : ''
  const handoffResetEta = effectiveHandoff?.nextResetAt
    ? formatCountdown(effectiveHandoff.nextResetAt, nowMs)
    : ''
  const isStopped = effectiveHandoff?.state === 'stopped'

  return (
    <section className="u-health-page">
      <div className="u-health-inner">
        <div className="u-health-head">
          <div className="u-health-title">
            <h1>Agent Health</h1>
            <span className="u-health-count">{sortedAgents.length}</span>
          </div>
          <div className="u-health-tools">
            <div className="u-seg-toggle" role="tablist" aria-label="Execution mode">
              <button
                type="button"
                role="tab"
                aria-selected={safeMode === 'one_go'}
                className={safeMode === 'one_go' ? 'active' : ''}
                onClick={() => void setExecutionMode('one_go')}
              >
                One Go
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={safeMode === 'parallel'}
                className={safeMode === 'parallel' ? 'active' : ''}
                onClick={() => void setExecutionMode('parallel')}
              >
                Parallel
              </button>
            </div>
            <label className="u-threshold-chip" title="Quota handoff threshold">
              <span>≤</span>
              <input
                type="number"
                min={MIN_QUOTA_THRESHOLD}
                max={MAX_QUOTA_THRESHOLD}
                value={thresholdDraft}
                onChange={(e) => {
                  const raw = e.target.value
                  setThresholdDraft(raw)
                  if (raw.trim() === '') return
                  const val = Number(raw)
                  if (!Number.isFinite(val)) return
                  const clamped = clampQuotaThreshold(val)
                  setThresholdDraft(String(clamped))
                  void setQuotaThreshold(clamped)
                }}
                onBlur={() => {
                  const raw = thresholdDraft.trim()
                  if (!raw) {
                    setThresholdDraft(String(safeQuotaThreshold))
                    return
                  }
                  const clamped = clampQuotaThreshold(Number(raw))
                  setThresholdDraft(String(clamped))
                  if (clamped !== safeQuotaThreshold) void setQuotaThreshold(clamped)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur()
                  }
                }}
              />
              <span>%</span>
            </label>
            <div className="u-health-refresh-chip">
              {refreshCountdown && (
                <span className="u-timer">
                  <Clock size={12} />
                  {refreshCountdown}
                </span>
              )}
              <button
                type="button"
                className="u-btn u-btn-ghost u-chip-btn"
                disabled={refreshingTokens}
                onClick={handleRefreshTokens}
              >
                <RotateCw size={13} className={refreshingTokens ? 'u-spin' : ''} />
                <span>Refresh</span>
              </button>
            </div>
            <button type="button" className="u-btn" onClick={() => setRoleManagerOpen(true)}>
              <Tags size={14} />
              <span>Roles</span>
            </button>
            <button type="button" className="u-btn" onClick={() => setRoute('onboarding')}>
              <SlidersHorizontal size={14} />
              <span>Setup</span>
            </button>
            <button type="button" className="u-btn" disabled={refreshing} onClick={handleRefresh}>
              <RotateCw size={14} className={refreshing ? 'u-spin' : ''} />
              <span>Rescan</span>
            </button>
          </div>
        </div>

        {showHandoffBanner && effectiveHandoff && (
          <div className={`u-handoff-banner ${isStopped ? 'danger' : 'warn'}`}>
            <div className="u-handoff-left">
              <span
                className={`u-pill ${isStopped ? 'u-pill-danger' : 'u-pill-warn'} u-pill-danger-pulse`}
              >
                <FileWarning size={11} />
                {effectiveHandoff.fileName || (isStopped ? 'Stopped.md' : 'Continue.md')}
              </span>
              <span className="u-handoff-route">
                {isStopped ? (
                  'All low'
                ) : (
                  <>
                    <strong>{effectiveHandoff.fromAgentKey || '—'}</strong>
                    <ArrowRight size={12} />
                    <strong>{effectiveHandoff.toAgentKey || '—'}</strong>
                  </>
                )}
              </span>
              <span className={`u-pill ${isStopped ? 'u-pill-danger' : 'u-pill-warn'}`}>
                {raceStatusLabel(effectiveHandoff)}
              </span>
            </div>
            <div className="u-handoff-right">
              {handoffResetEta && <span className="u-timer">Reset {handoffResetEta}</span>}
              <button
                type="button"
                className="u-btn u-chip-action"
                disabled={refreshingTokens}
                onClick={handleRefreshTokens}
              >
                <RotateCw size={12} className={refreshingTokens ? 'u-spin' : ''} />
                <span>Refresh</span>
              </button>
            </div>
          </div>
        )}

        <div className="u-health-grid">
          {sortedAgents.map((agent, idx) => {
            const canRemove = (providerCounts.get(resolveProvider(agent.provider).id) || 0) > 1
            return (
              <AgentCard
                key={agent.agentKey}
                agent={agent}
                live={liveByAgent[agent.agentKey]}
                displayPos={idx + 1}
                index={idx}
                canRemove={canRemove}
                nowMs={nowMs}
                dragging={draggingKey === agent.agentKey}
                dropPosition={
                  dropState?.targetKey === agent.agentKey ? dropState.position : null
                }
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDrop={handleDrop}
                onDragEnd={handleDragEnd}
                onSignIn={handleSignIn}
                onCopyLink={handleCopyLink}
                onCancelLogin={handleCancelLogin}
                onOpenLoginUrl={handleOpenLoginUrl}
                onSubmitCode={handleSubmitCode}
                onCopyCode={handleCopyCode}
                onLogout={handleLogout}
                onEdit={setEditTarget}
                onEditTask={openTaskEditor}
                onRemove={handleRemove}
              />
            )
          })}

          <div
            className="u-coming-soon"
            style={
              {
                flexDirection: 'column',
                alignItems: 'flex-start',
                justifyContent: 'center',
                animation: 'uFadeUp var(--dur-slow, 420ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)) backwards',
                animationDelay: `${sortedAgents.length * 48}ms`,
              } as CSSProperties
            }
          >
            <span className="u-pill">Planned</span>
            <span>{state.comingSoon?.label || COMING_SOON_LABEL}</span>
          </div>

          <button
            type="button"
            className="u-add-agent-card"
            aria-label="Add agent"
            style={{ '--stagger-i': sortedAgents.length + 1 } as CSSProperties}
            onClick={openAddAgent}
          >
            <span className="u-add-agent-circle">
              <Plus size={20} />
            </span>
            <span>Add Agent</span>
          </button>
        </div>
      </div>

      {editTarget && (
        <EditAgentModal
          agent={editTarget}
          availableRoles={effectiveRoles}
          onClose={() => setEditTarget(null)}
          onOpenTaskMd={openTaskEditor}
          onOpenRoleManager={() => setRoleManagerOpen(true)}
          onRolesChanged={(nextRoles) => setLocalRoles(nextRoles)}
        />
      )}

      {roleManagerOpen && (
        <RoleManagerModal
          roles={effectiveRoles}
          onRolesChange={(nextRoles) => setLocalRoles(nextRoles)}
          onClose={() => setRoleManagerOpen(false)}
        />
      )}
    </section>
  )
}
