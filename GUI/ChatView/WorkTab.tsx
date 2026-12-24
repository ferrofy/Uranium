import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { AlertCircle, Clock, RefreshCw } from 'lucide-react'
import { formatPct, formatRetryCountdown, formatShortDuration } from '../Common/format'
import { Logo } from '../Common/Logo'
import {
  getUnlockedModels,
  hexToRgba,
} from '../Common/providers'
import type { AgentRecord, WorkEntry } from '../Common/types'
import { useWorkspace } from '../Common/workspace'

function resolveDisplayModel(agent: AgentRecord | undefined, candidate: string): string {
  if (!agent || !candidate) return candidate
  const found = getUnlockedModels(agent).find(
    m => m.id === candidate || m.name === candidate || m.baseId === candidate,
  )
  return found?.label || found?.name || candidate
}

export function WorkTab({ work }: { work: WorkEntry[] }) {
  const { state, quotaThreshold } = useWorkspace()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const entries = useMemo(() => {
    const agents = new Map(state.agents.map(a => [a.agentKey, a]))
    const priority = (entry: WorkEntry) =>
      ['running', 'streaming', 'waiting', 'retrying'].includes(entry.status) ? 0 :
        entry.input || entry.output || entry.error ? 1 : 2
    return [...work].sort((a, b) => priority(a) - priority(b)).map(item => {
      const agent = agents.get(item.agentKey || item.agentId)
      return {
        ...item,
        model: resolveDisplayModel(agent, item.model),
        name: agent?.label || item.name,
        color: agent?.color || item.color,
      }
    })
  }, [state.agents, work])

  const shouldTick = entries.some(
    (entry) =>
      entry.status === 'running' ||
      entry.status === 'streaming' ||
      entry.status === 'waiting' ||
      entry.status === 'retrying',
  )

  useEffect(() => {
    if (!shouldTick) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [shouldTick])

  if (!entries.length) {
    return <div className="u-empty-state">No agents registered.</div>
  }

  return (
    <div className="u-work-grid">
      {entries.map((entry, idx) => {
        const isRunning = entry.status === 'running' || entry.status === 'streaming'
        const isRetrying = entry.status === 'retrying'
        const isError = entry.status === 'error' || entry.status === 'failed'
        const isDone = entry.status === 'done' || entry.status === 'completed'
        const isWaiting = entry.status === 'waiting'
        const started = typeof entry.startedAt === 'number'
          ? entry.startedAt : Date.parse(entry.startedAt || '')
        const elapsed = (isRunning || isRetrying || isWaiting) && Number.isFinite(started)
          ? Math.max(entry.elapsedMs, nowMs - started) : entry.elapsedMs
        const accent = isRetrying ? '#f59e0b' : isError ? '#f43f5e' : entry.color
        const dotColor = isRetrying
          ? '#f59e0b'
          : isError
            ? '#f43f5e'
            : isDone
              ? '#10b981'
              : isRunning || isWaiting
                ? entry.color
                : '#555c6b'
        const retryFallback =
          typeof entry.retryInSec === 'number' &&
          Number.isFinite(entry.retryInSec) &&
          entry.retryInSec > 0
            ? `${Math.ceil(entry.retryInSec)}s`
            : '60s'
        const retryText = isRetrying
          ? formatRetryCountdown(entry.retryAt, nowMs) || retryFallback
          : ''
        const statusLabel = isRetrying
          ? retryText
            ? `Retrying in ${retryText}`
            : 'retrying'
          : isRunning
            ? 'working'
            : isDone
              ? 'done'
              : entry.status
        const quotaVal =
          entry.quotaPercent !== null && Number.isFinite(entry.quotaPercent)
            ? Math.max(0, Math.min(100, entry.quotaPercent))
            : null
        const quotaColor =
          quotaVal === null
            ? 'transparent'
            : quotaVal <= 0
              ? '#f43f5e'
              : quotaVal <= quotaThreshold
                ? '#f59e0b'
                : entry.color

        const cardStyle = {
          '--stagger-i': Math.min(idx, 10),
          '--agent-color': accent,
          '--agent-border-hover': hexToRgba(accent, 0.45),
          '--agent-glow': hexToRgba(accent, 0.14),
          borderLeftColor: entry.color,
          background: `linear-gradient(135deg, ${hexToRgba(entry.color, 0.06)} 0%, var(--surface) 42%)`,
        } as CSSProperties

        return (
          <article
            key={entry.agentId}
            className={`u-work-card ${isRunning ? 'is-running' : ''} ${isRetrying ? 'is-retrying' : ''} ${isError ? 'is-error' : ''}`}
            style={cardStyle}
          >
            <div className="u-work-head">
              <div className="u-work-id">
                <span
                  className={`u-live-status-dot ${isRunning || isRetrying ? 'is-pulse' : ''}`}
                  style={{ backgroundColor: dotColor }}
                  aria-hidden="true"
                />
                <Logo provider={entry.provider} size={16} color={entry.color} />
                <strong className="u-clip" style={{ color: entry.color }}>
                  {entry.name}
                </strong>
                <span className="u-runtime-tag" title={entry.runtime === 'wsl' ? entry.wslDistro : undefined}>{entry.runtime === 'wsl' ? 'WSL' : 'Win'}</span>
                {entry.model && <span className="u-work-badge" title={entry.model}>{entry.model}</span>}
                {entry.effort && <span className="u-work-badge">{entry.effort === 'xhigh' ? 'Extra High' : entry.effort}</span>}
              </div>

              <span
                className={`u-pill ${isRunning ? 'u-pill-live' : isRetrying || isWaiting ? 'u-pill-warn' : isError ? 'u-pill-danger' : isDone ? 'u-pill-ok' : ''}`}
              >
                {isRetrying && <RefreshCw size={10} className="u-spin" />}
                {statusLabel}
              </span>
            </div>

            {(entry.currentTask || entry.input || entry.output || isRunning || isRetrying || isWaiting) && (
              <>
            <div className="u-work-task">
              <span className="u-work-k">Task</span>
              <span className="u-work-v u-clip" title={entry.currentTask}>{entry.currentTask || '—'}</span>
            </div>

            <div className="u-work-io">
              <div className="u-work-io-box">
                <span className="u-work-k">Input</span>
                <pre className="u-work-pre">{entry.input.trim() || '—'}</pre>
              </div>
              <div className="u-work-io-box">
                <span className="u-work-k">Output</span>
                <pre className="u-work-pre">{entry.output.trim() || '—'}</pre>
              </div>
            </div>

              </>
            )}
            {entry.error && (
              <div className={`u-work-alert ${isRetrying ? 'is-warn' : 'is-danger'}`}>
                {isRetrying ? <RefreshCw size={12} className="u-spin" /> : <AlertCircle size={12} />}
                <span className="u-work-alert-text">
                  {entry.error}
                </span>
              </div>
            )}

            <div className="u-work-foot">
              <span className="u-turn-duration">
                <Clock size={11} />
                {formatShortDuration(elapsed)}
              </span>

              <div className="u-work-quota">
                <div className="u-quota-bar u-work-quota-bar">
                  <div
                    className="u-quota-fill"
                    style={{
                      width: `${quotaVal ?? 0}%`,
                      backgroundColor: quotaColor,
                    }}
                  />
                </div>
                <span className="u-work-quota-pct">{formatPct(quotaVal)}</span>
              </div>
            </div>
          </article>
        )
      })}
    </div>
  )
}
