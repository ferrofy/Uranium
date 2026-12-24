import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import Markdown from 'react-markdown'
import { AlertCircle, Check, ChevronDown, ChevronRight, Clock, Copy, RefreshCw } from 'lucide-react'
import { formatChatPrompt, formatRetryCountdown, formatShortDuration, providerFromAgentKey } from '../Common/format'
import { Logo } from '../Common/Logo'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { WorkEntry, AgentRecord, ChatMessage } from '../Common/types'

interface MessageCardProps {
  message: ChatMessage
  index?: number
  agents?: AgentRecord[]
  work?: WorkEntry
  nowMs?: number
}

function stripNoise(raw: string): string {
  return String(raw ?? '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/[\u001b\u009b]\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    .replace(/^-{4}hr-{6,}$/gm, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .trim()
}

function safeUrlTransform(url: string): string {
  const trimmed = String(url || '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'mailto:'
      ? trimmed
      : ''
  } catch {
    return ''
  }
}

function summarizeError(raw: string): { summary: string; details: string; hasDetails: boolean } {
  const clean = stripNoise(raw)
  if (!clean) {
    return { summary: 'Request failed.', details: '', hasDetails: false }
  }
  const allLines = clean.split('\n')
  const lines = allLines
    .map((line) => line.trim())
    .filter((line) => line && !/^at\s+\S+/.test(line) && !/^[-_=]{3,}$/.test(line))
  const firstMeaningful = (lines[0] || clean)
    .replace(/^(Error|ActionRequiredError|TypeError|RuntimeError):\s*/i, '')
    .replace(/[`#*]+/g, '')
    .trim()
  const wasTruncated = firstMeaningful.length > 160
  const compact = wasTruncated ? `${firstMeaningful.slice(0, 157).trim()}…` : firstMeaningful
  const hasDetails =
    clean !== compact &&
    (wasTruncated || clean.length > compact.length + 12 || allLines.length > 1)
  return { summary: compact || 'Request failed.', details: clean, hasDetails }
}

export function MessageCard({ message, index, agents, work, nowMs = Date.now() }: MessageCardProps) {
  const [copied, setCopied] = useState(false)
  const [expandedDetails, setExpandedDetails] = useState(false)
  const [expandedPrompt, setExpandedPrompt] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const matchedAgent = useMemo(
    () =>
      message.agentKey
        ? (agents || []).find((item) => item.agentKey === message.agentKey) || null
        : null,
    [agents, message.agentKey],
  )

  const staggerStyle =
    index !== undefined ? ({ '--stagger-i': Math.min(index, 10) } as CSSProperties) : undefined

  if (message.sender === 'user') {
    const promptBody = formatChatPrompt((message.promptText || message.response || '').trim(), agents || [])
    const isLong = promptBody.length > 360 || promptBody.split('\n').length > 6
    const shownText = isLong && !expandedPrompt ? `${promptBody.slice(0, 320).trim()}…` : promptBody

    return (
      <div className="u-msg u-user-turn" style={staggerStyle}>
        <div className="u-user-bubble">
          <div>{shownText}</div>
          {isLong && (
            <button
              type="button"
              className="u-inline-toggle"
              onClick={() => setExpandedPrompt((prev) => !prev)}
            >
              {expandedPrompt ? 'Show less' : 'Show more'}
            </button>
          )}
        </div>
        {message.durationMs > 0 && (
          <span className="u-turn-duration">
            <Clock size={11} />
            {formatShortDuration(message.durationMs)}
          </span>
        )}
      </div>
    )
  }

  if (message.sender === 'system') {
    return (
      <div className="u-msg u-system-msg" style={staggerStyle}>
        {stripNoise(message.response || '')}
      </div>
    )
  }

  const providerKey = matchedAgent?.provider || message.provider || providerFromAgentKey(message.agentKey)
  const meta = resolveProvider(providerKey)
  const color = normalizeHexColor(
    matchedAgent?.color,
    normalizeHexColor(message.color, meta.color),
  )
  const normalizedStatus = String(message.status || 'done').toLowerCase()
  const isRetrying = normalizedStatus === 'retrying'
  const isRunning =
    normalizedStatus === 'running' ||
    normalizedStatus === 'streaming' ||
    normalizedStatus === 'pending'
  const isWaiting = normalizedStatus === 'waiting'
  const isError = normalizedStatus === 'error' || normalizedStatus === 'failed'
  const isDone = normalizedStatus === 'done' || normalizedStatus === 'completed'
  const responseText = stripNoise(message.response || '')
  const nextRetryAt = work?.retryAt ?? null
  const retryInSec = work?.retryInSec ?? null
  const retryFallback =
    typeof retryInSec === 'number' && Number.isFinite(retryInSec) && retryInSec > 0
      ? `${Math.ceil(retryInSec)}s`
      : '60s'
  const retryText = isRetrying ? formatRetryCountdown(nextRetryAt, nowMs) || retryFallback : ''
  const errorInfo = isError ? summarizeError(responseText) : null
  const runtimeBadge = (message.runtime ?? work?.runtime ?? matchedAgent?.runtime) === 'wsl' ? 'WSL' : ''

  const statusLabel = isRetrying
    ? retryText
      ? `Retrying in ${retryText}`
      : 'retrying'
    : isRunning
      ? 'working'
      : isDone
        ? 'done'
        : normalizedStatus

  const accentTone = isRetrying ? '#f59e0b' : isError ? '#f43f5e' : color

  const cardClass = [
    'u-msg',
    'u-agent-out',
    isRunning ? 'is-running' : '',
    isWaiting ? 'is-waiting' : '',
    isRetrying ? 'is-retrying' : '',
    isError ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const pillClass = [
    'u-pill',
    isRunning ? 'u-pill-live' : '',
    isWaiting || isRetrying ? 'u-pill-warn' : '',
    isError ? 'u-pill-danger' : '',
    isDone ? 'u-pill-ok' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const cardStyle = {
    ...(staggerStyle || {}),
    '--agent-color': accentTone,
    '--agent-tint': hexToRgba(accentTone, isError || isRetrying ? 0.09 : 0.06),
    '--agent-border': hexToRgba(accentTone, isError || isRetrying ? 0.34 : 0.22),
    '--agent-border-hover': hexToRgba(accentTone, 0.5),
    '--agent-glow': hexToRgba(accentTone, 0.16),
  } as CSSProperties

  async function handleCopy() {
    if (!responseText) return
    try {
      await navigator.clipboard.writeText(responseText)
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 1500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <article className={cardClass} style={cardStyle}>
      <div className="u-agent-out-head">
        <div className="u-agent-out-id">
          <Logo provider={providerKey} size={17} color={color} />
          <strong style={{ color }}>{matchedAgent?.label || message.agentKey || meta.name}</strong>
          {runtimeBadge && <span className="u-runtime-tag">{runtimeBadge}</span>}
          <span className={pillClass}>
            {isRunning && <span className="u-live-dot" aria-hidden="true" />}
            {isRetrying && <RefreshCw size={10} className="u-spin" aria-hidden="true" />}
            {statusLabel}
          </span>
        </div>
        <div className="u-agent-out-meta">
          {message.durationMs > 0 && (
            <span className="u-turn-duration">
              <Clock size={11} />
              {formatShortDuration(message.durationMs)}
            </span>
          )}
          {responseText && (
            <button
              type="button"
              className={`u-msg-copy ${copied ? 'copied' : ''}`}
              onClick={handleCopy}
              title={copied ? 'Copied' : 'Copy'}
              aria-label={copied ? 'Copied' : 'Copy'}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          )}
        </div>
      </div>

      <div className="u-agent-out-body">
        {isRetrying && (
          <div className="u-retry-line">
            <RefreshCw size={12} className="u-spin" />
            <span>
              {retryText ? `Disconnected. Retrying in ${retryText}.` : 'Disconnected. Retrying soon.'}
            </span>
          </div>
        )}

        {isError && errorInfo ? (
          <div className="u-error-summary">
            <div className="u-error-summary-row">
              <AlertCircle size={13} className="u-error-summary-icon" />
              <span className="u-error-summary-text">{errorInfo.summary}</span>
              {errorInfo.hasDetails && (
                <button
                  type="button"
                  className="u-details-toggle"
                  aria-expanded={expandedDetails}
                  onClick={() => setExpandedDetails((prev) => !prev)}
                >
                  {expandedDetails ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>{expandedDetails ? 'Hide' : 'Details'}</span>
                </button>
              )}
            </div>
            {expandedDetails && <pre className="u-error-details">{errorInfo.details}</pre>}
          </div>
        ) : responseText ? (
          <Markdown
            urlTransform={safeUrlTransform}
            components={{
              img: () => null,
              a: ({ children }) => <span>{children}</span>,
              hr: () => null,
            }}
          >
            {responseText}
          </Markdown>
        ) : isRunning ? (
          <div className="u-typing-dots" aria-label="Working">
            <span />
            <span />
            <span />
          </div>
        ) : null}
      </div>
    </article>
  )
}
