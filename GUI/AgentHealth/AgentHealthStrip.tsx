import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { ArrowRight, ChevronDown, Clock, Pencil } from 'lucide-react'
import { formatCountdown, formatPct, formatRetryCountdown, formatRoles } from '../Common/format'
import { Logo } from '../Common/Logo'
import { StatusDot } from '../Common/StatusDot'
import { getQuotaDisplayWindows, hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import {
  DEFAULT_QUOTA_THRESHOLD,
  type AgentRecord,
  type HandoffState,
  type QuotaWindow,
} from '../Common/types'
import { useWorkspace } from '../Common/workspace'
import './agentHealth.css'

export interface AgentHealthStripProps {
  handoff?: HandoffState | null
  nextRefreshAt?: number | null
  hideToggle?: boolean
  hidden?: boolean
  onToggleHidden?: () => void
  onEdit?: (agent: AgentRecord) => void
}

function getCreditsLeftPct(agent: AgentRecord): number | null {
  if (typeof agent.creditsLeftPct === 'number' && Number.isFinite(agent.creditsLeftPct)) {
    return agent.creditsLeftPct
  }
  const quota = getQuotaDisplayWindows(agent)
  if (quota.kind === 'dual') {
    const values = [quota.primary?.left, quota.secondary?.left].filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    )
    return values.length ? Math.min(...values) : null
  }
  return quota.primary && Number.isFinite(quota.primary.left) ? quota.primary.left : null
}

function renderStripQuotaRow(
  label: string,
  win: QuotaWindow | null,
  accentColor: string,
  thresholdPct: number,
  nowMs: number,
) {
  const hasLeft =
    win !== null &&
    win !== undefined &&
    typeof win.left === 'number' &&
    Number.isFinite(win.left)
  const leftVal = hasLeft ? Math.max(0, Math.min(100, win.left)) : null
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const safeThreshold = Number.isFinite(thresholdPct)
    ? Math.max(0, Math.min(95, thresholdPct))
    : DEFAULT_QUOTA_THRESHOLD
  const resetText =
    win?.reset && Number.isFinite(win.reset) ? formatCountdown(win.reset, safeNowMs) : ''
  const isZero = leftVal !== null && leftVal <= 0
  const isUnder = leftVal !== null && leftVal <= safeThreshold
  const fillColor =
    leftVal === null ? 'transparent' : isZero ? '#f43f5e' : isUnder ? '#f59e0b' : accentColor

  return (
    <div key={label} className="u-quota-row">
      <div className="u-quota-meta">
        <span className="u-quota-label">{label}</span>
        {resetText && <span className="u-timer">{resetText}</span>}
        <strong className={`u-quota-pct ${isZero ? 'danger' : isUnder ? 'warn' : ''}`.trim()}>
          {formatPct(leftVal)}
        </strong>
      </div>
      <div className="u-quota-bar u-quota-bar-rel">
        <div
          className="u-quota-fill"
          style={{
            width: `${leftVal ?? 0}%`,
            backgroundColor: fillColor,
            boxShadow: leftVal && leftVal > 0 ? `0 0 8px ${hexToRgba(fillColor, 0.4)}` : undefined,
          }}
        />
        {safeThreshold > 0 && safeThreshold < 100 && (
          <i className="u-quota-threshold-tick" style={{ left: `${safeThreshold}%` }} />
        )}
      </div>
    </div>
  )
}

export function AgentHealthStrip({
  handoff: propHandoff,
  nextRefreshAt: propNextRefreshAt,
  hideToggle,
  hidden: propHidden,
  onToggleHidden,
  onEdit,
}: AgentHealthStripProps = {}) {
  const { state, liveByAgent, quotaThreshold, setRoute } = useWorkspace()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [internalHidden, setInternalHidden] = useState(false)

  const isControlled = typeof propHidden === 'boolean'
  const isHidden = isControlled ? propHidden : internalHidden
  const showToggle = hideToggle !== false

  const handoff = propHandoff ?? state.handoff ?? null
  const isAlert = handoff?.state === 'handoff' || handoff?.state === 'stopped'
  const timerTarget = isAlert
    ? (handoff?.nextResetAt ?? propNextRefreshAt ?? state.nextRefreshAt ?? null)
    : null

  const hasLiveTimer = useMemo(() => {
    if (typeof timerTarget === 'number' && Number.isFinite(timerTarget) && timerTarget > 0) {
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
  }, [timerTarget, state.agents, liveByAgent])

  useEffect(() => {
    if (!hasLiveTimer) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasLiveTimer])

  const sortedAgents = useMemo(
    () =>
      [...state.agents].sort((a, b) => {
        const posA = typeof a.pos === 'number' && Number.isFinite(a.pos) ? a.pos : 999
        const posB = typeof b.pos === 'number' && Number.isFinite(b.pos) ? b.pos : 999
        if (posA !== posB) return posA - posB
        return a.agentKey.localeCompare(b.agentKey)
      }),
    [state.agents],
  )

  const timerText =
    typeof timerTarget === 'number' && Number.isFinite(timerTarget)
      ? formatCountdown(timerTarget, nowMs)
      : ''
  const isStopped = handoff?.state === 'stopped'

  function handleToggle() {
    if (onToggleHidden) {
      onToggleHidden()
      return
    }
    setInternalHidden((prev) => !prev)
  }

  return (
    <section className="u-health-strip">
      <div className="u-health-strip-head">
        <div className="u-health-strip-left">
          <span className="u-strip-label">Agents ({sortedAgents.length})</span>
          {isAlert && handoff && (
            <span
              className={`u-pill ${isStopped ? 'u-pill-danger' : 'u-pill-warn'} u-pill-danger-pulse`}
            >
              <Clock size={10} />
              {handoff.fileName || (isStopped ? 'Stopped.md' : 'Continue.md')}
              {timerText ? ` · ${timerText}` : ''}
            </span>
          )}
        </div>
        <div className="u-health-strip-right">
          {showToggle && (
            <button
              type="button"
              className="u-btn u-btn-ghost u-strip-toggle-btn"
              onClick={handleToggle}
              aria-expanded={!isHidden}
            >
              <span>{isHidden ? 'Show' : 'Hide'}</span>
              <ChevronDown
                size={13}
                className={`u-strip-chevron ${isHidden ? 'collapsed' : ''}`.trim()}
              />
            </button>
          )}
          <button
            type="button"
            className="u-btn u-btn-ghost"
            style={{ height: 26, padding: '0 8px', fontSize: '11.5px' }}
            onClick={() => setRoute('health')}
          >
            <span>Manage</span>
            <ArrowRight size={13} />
          </button>
        </div>
      </div>

      <div className={`u-strip-collapse ${isHidden ? 'is-hidden' : ''}`.trim()} inert={isHidden} aria-hidden={isHidden}>
        <div className="u-strip-collapse-inner">
          <ol className="u-strip-list" aria-label="Agents in priority order">
            {sortedAgents.map((agent, idx) => {
              const meta = resolveProvider(agent.provider)
              const color = normalizeHexColor(agent.color, meta.color)
              const live = liveByAgent[agent.agentKey]
              const status = live?.status || agent.status
              const isRetrying = status === 'retrying'
              const retryAt = live?.nextRetryAt || agent.nextRetryAt
              const retryText = retryAt
                ? formatRetryCountdown(retryAt, nowMs)
                : `${Math.max(0, Math.ceil(live?.retryInSec ?? agent.retryInSec ?? 60))}s`
              const signedIn = agent.connected && !agent.explicitLoggedOut
              const roles = formatRoles(agent.roles, agent.role || meta.defaultRole || meta.name)
                .filter(role => role !== agent.label && role !== agent.agentKey)
                .join(' · ')
              const quota = getQuotaDisplayWindows(agent)
              const threshold = agent.thresholdPct ?? quotaThreshold ?? DEFAULT_QUOTA_THRESHOLD
              const creditsLeft = getCreditsLeftPct(agent)
              const isLow = !!agent.belowThreshold
              const isEmpty = isLow && creditsLeft !== null && creditsLeft <= 0
              const running = status === 'running'
              const statusText = agent.connecting ? 'Signing in' : isRetrying ? `Retry ${retryText}`
                : running ? 'Working' : !signedIn ? (agent.installed ? 'Sign in' : 'Offline')
                : isEmpty ? 'Empty' : isLow ? 'Low quota' : 'Ready'
              const displayName = agent.label || agent.agentKey
              const runtime = agent.runtime === 'wsl' ? 'WSL' : 'Windows'
              const accent = isEmpty ? '#f43f5e' : isRetrying || isLow ? '#f59e0b' : color
              const style = {
                '--agent-accent': color,
                '--agent-soft': hexToRgba(color, 0.09),
                '--agent-border': hexToRgba(accent, 0.3),
                '--stagger-i': Math.min(idx, 6),
              } as CSSProperties

              return (
                <li key={agent.agentKey} className="u-strip-card" style={style}>
                  <span className="u-strip-rank">#{agent.pos ?? idx + 1}</span>
                  <span className="u-agent-logo-frame">
                    <Logo provider={agent.provider} size={22} />
                  </span>
                  <div className="u-strip-identity">
                    <button
                      type="button"
                      className="u-strip-card-name"
                      aria-label={`Manage ${displayName}`}
                      onClick={() => setRoute('health')}
                    >
                      <span className="u-clip" title={displayName}>{displayName}</span>
                    </button>
                    {roles && <span className="u-clip" title={roles}>{roles}</span>}
                  </div>
                  <span className="u-strip-runtime" title={agent.wslDistro && runtime === 'WSL' ? agent.wslDistro : runtime}>
                    {runtime}
                  </span>
                  <span
                    className={`u-strip-status ${isEmpty ? 'danger' : isLow || isRetrying ? 'warn' : ''}`}
                    title={isLow ? `Handoff threshold: ${threshold}%` : statusText}
                  >
                    <StatusDot
                      color={accent}
                      active={signedIn || running || isRetrying}
                      pulse={running || isRetrying || !!agent.connecting}
                      size={7}
                    />
                    {statusText}
                  </span>
                  {signedIn ? (
                    <div className="u-strip-card-quota">
                      {quota.kind === 'dual' ? (
                        <>
                          {renderStripQuotaRow('5h', quota.primary, color, threshold, nowMs)}
                          {renderStripQuotaRow('Weekly', quota.secondary, color, threshold, nowMs)}
                        </>
                      ) : (
                        renderStripQuotaRow('Usage', quota.primary, color, threshold, nowMs)
                      )}
                    </div>
                  ) : (
                    <span className="u-strip-connect">
                      {agent.installed ? 'Connect' : 'Check setup'} <ArrowRight size={13} />
                    </span>
                  )}
                  {onEdit && (
                    <button
                      type="button"
                      className="u-icon-btn u-strip-edit-btn"
                      aria-label={`Edit ${displayName}`}
                      onClick={() => onEdit(agent)}
                    >
                      <Pencil size={14} />
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </section>
  )
}
