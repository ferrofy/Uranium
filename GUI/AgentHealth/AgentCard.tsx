import { useState, type CSSProperties, type DragEvent } from 'react'
import {
  Copy,
  ExternalLink,
  FileText,
  GripVertical,
  LogOut,
  Pencil,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react'
import { formatCountdown, formatPct, formatRetryCountdown, formatRoles } from '../Common/format'
import { LoginActions } from '../Common/LoginActions'
import { Logo } from '../Common/Logo'
import { StatusDot } from '../Common/StatusDot'
import { getQuotaDisplayWindows, hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import {
  DEFAULT_QUOTA_THRESHOLD,
  type AgentEvent,
  type AgentRecord,
  type QuotaWindow,
} from '../Common/types'

interface AgentCardProps {
  agent: AgentRecord
  live?: AgentEvent
  displayPos: number
  index?: number
  canRemove: boolean
  nowMs: number
  dragging?: boolean
  dropPosition?: 'before' | 'after' | null
  onDragStart?: (agentKey: string) => void
  onDragOver?: (e: DragEvent<HTMLElement>, agentKey: string) => void
  onDrop?: (e: DragEvent<HTMLElement>, agentKey: string) => void
  onDragEnd?: () => void
  onSignIn: (agentKey: string, method: 'system' | 'browser') => void
  onCopyLink: (agentKey: string, start: boolean) => Promise<boolean>
  onCancelLogin: (agentKey: string) => void
  onOpenLoginUrl: (agentKey: string) => void
  onSubmitCode: (agentKey: string, code: string) => void
  onCopyCode: (text: string) => void
  onLogout: (agentKey: string) => void
  onEdit: (agent: AgentRecord) => void
  onEditTask: (agent: AgentRecord) => void
  onRemove: (agentKey: string) => void
}

function renderQuotaRow(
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
            boxShadow: leftVal && leftVal > 0 ? `0 0 10px ${hexToRgba(fillColor, 0.45)}` : undefined,
          }}
        />
        {safeThreshold > 0 && safeThreshold < 100 && (
          <i className="u-quota-threshold-tick" style={{ left: `${safeThreshold}%` }} />
        )}
      </div>
    </div>
  )
}

export function AgentCard({
  agent,
  live,
  displayPos,
  index,
  canRemove,
  nowMs,
  dragging = false,
  dropPosition = null,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onSignIn,
  onCopyLink,
  onCancelLogin,
  onOpenLoginUrl,
  onSubmitCode,
  onCopyCode,
  onLogout,
  onEdit,
  onEditTask,
  onRemove,
}: AgentCardProps) {
  const [codeInput, setCodeInput] = useState('')
  const meta = resolveProvider(agent.provider)
  const color = normalizeHexColor(agent.color, meta.color)
  const signedIn = agent.connected && !agent.explicitLoggedOut
  const connecting = !!agent.connecting
  const login = agent.login
  const status = live?.status || agent.status
  const isRetrying = status === 'retrying'
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const rawRetryAt =
    typeof live?.nextRetryAt === 'number' &&
    Number.isFinite(live.nextRetryAt) &&
    live.nextRetryAt > 0
      ? live.nextRetryAt
      : typeof agent.nextRetryAt === 'number' &&
          Number.isFinite(agent.nextRetryAt) &&
          agent.nextRetryAt > 0
        ? agent.nextRetryAt
        : null
  const retryInSec =
    typeof live?.retryInSec === 'number' && Number.isFinite(live.retryInSec)
      ? `${Math.max(0, Math.ceil(live.retryInSec))}s`
      : typeof agent.retryInSec === 'number' && Number.isFinite(agent.retryInSec)
        ? `${Math.max(0, Math.ceil(agent.retryInSec))}s`
        : ''
  const retryText = isRetrying
    ? (rawRetryAt !== null ? formatRetryCountdown(rawRetryAt, safeNowMs) : retryInSec)
    : ''
  const roleList = formatRoles(agent.roles, agent.role || meta.defaultRole || meta.name).filter(
    (role) => role !== agent.label && role !== agent.agentKey,
  )
  const quota = getQuotaDisplayWindows(agent)
  const thresholdPct =
    typeof agent.thresholdPct === 'number' && Number.isFinite(agent.thresholdPct)
      ? Math.max(0, Math.min(95, agent.thresholdPct))
      : DEFAULT_QUOTA_THRESHOLD
  const isLow = !!agent.belowThreshold
  const isEmpty =
    isLow &&
    ((typeof agent.creditsLeftPct === 'number' &&
      Number.isFinite(agent.creditsLeftPct) &&
      agent.creditsLeftPct <= 0) ||
      (quota.primary !== null &&
        Number.isFinite(quota.primary.left) &&
        quota.primary.left <= 0))
  const shownPos =
    typeof agent.pos === 'number' && Number.isFinite(agent.pos) ? agent.pos : displayPos

  const cardClasses = [
    'u-agent-card',
    dragging ? 'is-dragging' : '',
    isEmpty ? 'is-empty' : isRetrying ? 'is-retrying' : isLow ? 'is-low' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const cardStyle = {
    '--agent-accent': color,
    '--agent-soft': hexToRgba(color, 0.12),
    '--agent-border': isEmpty
      ? 'rgba(244, 63, 94, 0.5)'
      : isRetrying || isLow
        ? 'rgba(245, 158, 11, 0.45)'
        : hexToRgba(color, 0.34),
    '--agent-glow': hexToRgba(color, 0.24),
    '--agent-sheen': hexToRgba(color, 0.22),
    '--stagger-i': index ?? Math.max(0, displayPos - 1),
  } as CSSProperties

  return (
    <article
      className={cardClasses}
      draggable
      onDragStart={(e) => {
        if (e.target instanceof Element && e.target.closest('input, textarea, select')) {
          e.preventDefault()
          return
        }
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', agent.agentKey)
        onDragStart?.(agent.agentKey)
      }}
      onDragOver={(e) => onDragOver?.(e, agent.agentKey)}
      onDrop={(e) => onDrop?.(e, agent.agentKey)}
      onDragEnd={() => onDragEnd?.()}
      style={cardStyle}
    >
      <div className="u-agent-card-clip" aria-hidden="true" />
      {dropPosition && <span className={`u-drop-indicator ${dropPosition}`} aria-hidden="true" />}

      <div className="u-agent-card-top">
        <span className="u-drag-handle" title="Drag to reorder" aria-hidden="true">
          <GripVertical size={15} />
        </span>
        <div className="u-agent-logo-frame">
          <Logo provider={agent.provider} size={22} />
        </div>
        <div className="u-agent-card-info">
          <div className="u-agent-name-line">
            <span
              className="u-pos-badge"
              style={{
                borderColor: hexToRgba(color, 0.4),
                background: hexToRgba(color, 0.12),
                color,
              }}
            >
              #{shownPos}
            </span>
            <strong className="u-clip">{agent.label || agent.agentKey}</strong>
          </div>
        </div>
        <div className="u-agent-top-actions">
          <button
            type="button"
            className="u-icon-btn u-card-remove"
            disabled={!canRemove}
            title={canRemove ? 'Remove agent' : 'Keep at least one agent'}
            aria-label={`Remove ${agent.agentKey}`}
            onClick={() => onRemove(agent.agentKey)}
          >
            <Trash2 size={13} />
          </button>
          <StatusDot
            color={isEmpty ? '#f43f5e' : isRetrying || isLow ? '#f59e0b' : color}
            active={signedIn || status === 'running' || isRetrying}
            pulse={status === 'running' || isRetrying || connecting}
            title={status}
          />
        </div>
      </div>

      <div className="u-agent-roles">
        {roleList.map((roleName, roleIdx) => (
          <span
            key={roleName}
            className="u-role-chip"
            style={{
              borderColor: hexToRgba(color, 0.44),
              background: hexToRgba(color, 0.16),
              animationDelay: `${Math.min(roleIdx * 35, 180)}ms`,
            }}
          >
            <i className="u-role-chip-dot" style={{ backgroundColor: color, color }} />
            <span>{roleName}</span>
          </span>
        ))}
      </div>

      <div className="u-agent-badges">
        <span className={`u-pill ${agent.installed ? 'yes' : 'no'}`}>
          {agent.installed ? 'Installed' : 'Missing'}
        </span>
        <span className={`u-pill ${signedIn ? 'signed' : ''}`}>
          {connecting ? 'Signing in…' : signedIn ? 'Signed in' : 'Signed out'}
        </span>
        <span
          className="u-pill"
          title={agent.runtime === 'wsl' ? `WSL · ${agent.wslDistro || 'UraniumAgents'}` : 'Windows'}
        >
          {agent.runtime === 'wsl' ? 'WSL' : 'Win'}
        </span>
        {isRetrying && (
          <span className="u-pill u-pill-warn u-retry-pill">
            Retrying {retryText || '60s'}
          </span>
        )}
        {isLow && (
          <span className={`u-pill ${isEmpty ? 'u-pill-danger' : 'u-pill-warn'} u-pill-danger-pulse`}>
            {isEmpty ? 'Empty' : 'Low'}
          </span>
        )}
        {connecting && login?.code && (
          <button
            type="button"
            className="u-pill"
            onClick={() => onCopyCode(login.code)}
            title="Copy code"
          >
            <span>{login.code}</span>
            <Copy size={11} />
          </button>
        )}
      </div>

      {signedIn && (
        <div className="u-agent-quota">
          <div className="u-agent-quota-head">
            <span>Credits left</span>
            <span
              className={`u-pill ${isEmpty ? 'u-pill-danger u-pill-danger-pulse' : isLow ? 'u-pill-warn u-pill-danger-pulse' : ''}`}
            >
              ≤{thresholdPct}%
            </span>
          </div>
          {quota.kind === 'dual' ? (
            <>
              {renderQuotaRow('5h', quota.primary, color, thresholdPct, nowMs)}
              {renderQuotaRow('Weekly', quota.secondary, color, thresholdPct, nowMs)}
            </>
          ) : (
            renderQuotaRow('Usage', quota.primary, color, thresholdPct, nowMs)
          )}
        </div>
      )}

      {(agent.model || agent.effort) && (
        <div className="u-agent-meta-pills">
          {agent.model && <span className="u-pill u-clip">{agent.model}</span>}
          {agent.effort && <span className="u-pill">{agent.effort}</span>}
        </div>
      )}

      {(agent.accountLabel || agent.identity) && signedIn && (
        <small className="u-clip u-agent-identity">{agent.accountLabel || agent.identity}</small>
      )}

      {agent.authError && !signedIn && (
        <small className="u-clip u-agent-error">{agent.authError}</small>
      )}

      {!signedIn && (
        <div className="u-agent-login-row">
          <LoginActions
            agentKey={agent.agentKey}
            accentColor={color}
            installed={agent.installed}
            connecting={connecting}
            onSignIn={onSignIn}
            onCopyLink={(key, start) => onCopyLink(key, start || agent.runtime === 'wsl')}
          />
        </div>
      )}

      {connecting && login?.awaitingCode && (
        <div className="u-login-code-row">
          <input
            placeholder="Verification code"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
          />
          <button
            type="button"
            className="u-btn u-btn-primary"
            disabled={!codeInput.trim()}
            onClick={() => {
              onSubmitCode(agent.agentKey, codeInput.trim())
              setCodeInput('')
            }}
          >
            Submit
          </button>
        </div>
      )}

      <div className="u-agent-card-foot">
        {signedIn ? (
          <button type="button" className="u-btn u-btn-ghost" onClick={() => onLogout(agent.agentKey)}>
            <LogOut size={13} />
            <span>Log out</span>
          </button>
        ) : connecting ? (
          <div className="u-agent-connecting-row">
            {login?.url && (
              <button
                type="button"
                className="u-btn u-btn-ghost"
                onClick={() => onOpenLoginUrl(agent.agentKey)}
              >
                <ExternalLink size={12} />
                <span>Open</span>
              </button>
            )}
            <button type="button" className="u-btn" onClick={() => onCancelLogin(agent.agentKey)}>
              <X size={12} />
              <span>Cancel</span>
            </button>
            <RotateCw size={13} className="u-spin" style={{ color }} />
          </div>
        ) : null}

        <div className="u-agent-foot-right">
          <button type="button" className="u-btn" onClick={() => onEdit(agent)}>
            <Pencil size={13} />
            <span>Edit</span>
          </button>
          <button type="button" className="u-btn u-btn-task" onClick={() => onEditTask(agent)}>
            <FileText size={13} />
            <span>Task.md</span>
          </button>
        </div>
      </div>
    </article>
  )
}
