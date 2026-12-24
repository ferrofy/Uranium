import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { AlertCircle, CheckCircle2, Clock, RefreshCw, RotateCw } from 'lucide-react'
import { formatRetryCountdown } from '../Common/format'
import { Logo } from '../Common/Logo'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { WorkEntry, AgentRecord, ChatSummary } from '../Common/types'

interface LiveActivityStripProps {
  agents: AgentRecord[]
  chat: ChatSummary
  workByAgent: Map<string, WorkEntry>
}

interface AgentActivityItem {
  agent: AgentRecord
  status: string
  label: string
  color: string
  retryText: string
  waitingTarget: string | null
  task: string
  isRetry: boolean
  isRunning: boolean
  isWaiting: boolean
  isError: boolean
  isDone: boolean
}

export function LiveActivityStrip({ agents, chat, workByAgent }: LiveActivityStripProps) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  const items = useMemo<AgentActivityItem[]>(() => {
    const sorted = [...agents].sort((a, b) => {
      const posA = typeof a.pos === 'number' && Number.isFinite(a.pos) ? a.pos : 999
      const posB = typeof b.pos === 'number' && Number.isFinite(b.pos) ? b.pos : 999
      if (posA !== posB) return posA - posB
      return a.agentKey.localeCompare(b.agentKey)
    })

    return sorted.map((agent) => {
      const live = workByAgent.get(agent.agentKey)
      const meta = resolveProvider(agent.provider)
      const color = normalizeHexColor(
        live?.color,
        normalizeHexColor(agent.color, meta.color),
      )
      const waitingTarget = chat.waitingMap?.[agent.agentKey] || null
      const activeInChat = Boolean(chat.activeAgents?.includes(agent.agentKey))
      const rawStatus = String(
        activeInChat && (!live || live.status === 'idle') ? 'running' : live?.status || 'idle',
      ).toLowerCase()
      const status =
        waitingTarget && (rawStatus === 'running' || rawStatus === 'streaming')
          ? 'waiting'
          : rawStatus
      const nextRetryAt = live?.retryAt ?? null
      const retryInSec = live?.retryInSec ?? null
      const retryFallback =
        typeof retryInSec === 'number' && Number.isFinite(retryInSec) && retryInSec > 0
          ? `${Math.ceil(retryInSec)}s`
          : '60s'
      const retryText =
        status === 'retrying' ? formatRetryCountdown(nextRetryAt, nowMs) || retryFallback : ''
      const task = live?.currentTask || ''
      const isRetry = status === 'retrying'
      const isError = status === 'error' || status === 'failed'
      const isDone = status === 'done' || status === 'completed'
      const isWaiting =
        !isRetry && !isError && !isDone && (status === 'waiting' || Boolean(waitingTarget))
      const isRunning = !isWaiting && (status === 'running' || status === 'streaming')

      let label = 'idle'
      if (isRetry) label = retryText ? `Retrying in ${retryText}` : 'retrying'
      else if (isRunning) label = 'working'
      else if (isWaiting) label = waitingTarget ? `waiting · ${waitingTarget}` : 'waiting'
      else if (isError) label = 'error'
      else if (isDone) label = 'done'
      else if (status === 'stopped') label = 'stopped'
      else if (status === 'offline' || !agent.installed || !agent.connected) label = 'offline'

      return {
        agent,
        status,
        label,
        color,
        retryText,
        waitingTarget,
        task,
        isRetry,
        isRunning,
        isWaiting,
        isError,
        isDone,
      }
    })
  }, [agents, chat, workByAgent, nowMs])

  const hasRetry = items.some((item) => item.isRetry)

  useEffect(() => {
    if (!hasRetry) return
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasRetry])

  if (!items.length) return null

  return (
    <div className="u-live-strip" role="status" aria-live="polite">
      {items.map((item, idx) => {
        const toneColor = item.isRetry
          ? '#f59e0b'
          : item.isError
            ? '#f43f5e'
            : item.isDone
              ? '#10b981'
              : item.isRunning || item.isWaiting
                ? item.color
                : '#555c6b'

        const pillClass = [
          'u-live-pill',
          item.isRunning ? 'is-running' : '',
          item.isWaiting ? 'is-waiting' : '',
          item.isRetry ? 'is-retrying' : '',
          item.isError ? 'is-error' : '',
          item.isDone ? 'is-done' : '',
        ]
          .filter(Boolean)
          .join(' ')

        const pillStyle = {
          '--stagger-i': idx,
          '--agent-color': item.color,
          '--agent-tint': hexToRgba(item.isRetry ? '#f59e0b' : item.isError ? '#f43f5e' : item.color, item.isRunning || item.isRetry || item.isError ? 0.12 : 0.06),
          '--agent-border': hexToRgba(item.isRetry ? '#f59e0b' : item.isError ? '#f43f5e' : item.color, item.isRunning || item.isRetry || item.isError ? 0.44 : 0.2),
          '--agent-glow': hexToRgba(item.isRetry ? '#f59e0b' : item.color, 0.22),
          '--agent-glow-strong': hexToRgba(item.isRetry ? '#f59e0b' : item.color, 0.36),
        } as CSSProperties

        return (
          <div
            key={item.agent.agentKey}
            className={pillClass}
            style={pillStyle}
            title={item.task || `${item.agent.label || item.agent.agentKey}: ${item.label}`}
          >
            <span
              className={`u-live-status-dot ${item.isRunning || item.isRetry ? 'is-pulse' : ''}`}
              style={{ backgroundColor: toneColor }}
              aria-hidden="true"
            />
            <Logo provider={item.agent.provider} size={13} color={item.color} />
            <strong className="u-clip" style={{ color: item.color, fontWeight: 600 }}>
              {item.agent.label || item.agent.agentKey}
            </strong>
            <span className="u-live-state">
              {item.isRetry && <RefreshCw size={10} className="u-spin" style={{ color: '#fbbf24' }} />}
              {item.isRunning && <RotateCw size={10} className="u-spin" style={{ color: item.color }} />}
              {item.isWaiting && <Clock size={10} style={{ color: item.color }} />}
              {item.isDone && <CheckCircle2 size={10} style={{ color: '#34d399' }} />}
              {item.isError && <AlertCircle size={10} style={{ color: '#fb7185' }} />}
              <span className="u-clip">{item.label}</span>
            </span>
          </div>
        )
      })}
    </div>
  )
}
