import { type CSSProperties, useMemo } from 'react'
import { Logo } from '../Common/Logo'
import { formatPct, formatRoles } from '../Common/format'
import {
  getQuotaDisplayWindows,
  getUnlockedModels,
  hexToRgba,
  normalizeHexColor,
  resolveProvider,
} from '../Common/providers'
import type { AgentRecord } from '../Common/types'
import { sortByPos } from './CommandPalette'

interface PerAgentInputsProps {
  agents: AgentRecord[]
  values: Record<string, string>
  onChange: (agentKey: string, value: string) => void
  onFocusAgent: (agentKey: string, caret?: number) => void
  onCaretChange?: (agentKey: string, caret: number) => void
  onTriggerPalette: (agentKey: string, prefix: string, query?: string, caret?: number) => void
  onClearPalette?: (agentKey: string) => void
  onPaletteKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean
  onRegisterInput?: (agentKey: string, el: HTMLTextAreaElement | null) => void
  onSubmit: () => void
}

function getAgentCreditsPct(agent: AgentRecord): number | null {
  if (typeof agent.creditsLeftPct === 'number' && Number.isFinite(agent.creditsLeftPct)) {
    return agent.creditsLeftPct
  }
  const quota = getQuotaDisplayWindows(agent)
  const values = [quota.primary?.left, quota.secondary?.left].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  )
  if (values.length === 0) return null
  return Math.min(...values)
}

function getActiveModelBadge(agent: AgentRecord): string {
  const unlocked = getUnlockedModels(agent)
  if (unlocked.length === 0) return ''
  const matched = agent.model
    ? unlocked.find((m) => m.id === agent.model || m.baseId === agent.model ||
        m.name === agent.model || Object.values(m.variants || {}).includes(agent.model!))
    : undefined
  const pick = matched || unlocked.find(m => m.default)
  if (!pick) return ''
  const level = agent.effort === 'xhigh' ? 'Extra High' : agent.effort
  return [pick.label || pick.name || pick.id, level].filter(Boolean).join(' · ')
}

export function PerAgentInputs({
  agents,
  values,
  onChange,
  onFocusAgent,
  onCaretChange,
  onTriggerPalette,
  onClearPalette,
  onPaletteKeyDown,
  onRegisterInput,
  onSubmit,
}: PerAgentInputsProps) {
  const orderedAgents = useMemo(() => sortByPos(agents), [agents])

  return (
    <div className="u-per-agent-grid">
      {orderedAgents.map((agent, idx) => {
        const meta = resolveProvider(agent.provider)
        const color = normalizeHexColor(agent.color, meta.color)
        const posNum =
          typeof agent.pos === 'number' && Number.isFinite(agent.pos) ? agent.pos : idx + 1
        const roles = formatRoles(agent.roles, agent.role)
        const visibleRoles = roles.slice(0, 1)
        const creditsPct = getAgentCreditsPct(agent)
        const modelBadge = getActiveModelBadge(agent)
        const low = Boolean(agent.belowThreshold)
        const threshold = Number.isFinite(agent.thresholdPct) ? Number(agent.thresholdPct) : 10

        return (
          <div
            key={agent.agentKey}
            className={`u-per-agent-card ${low ? 'low' : ''}`}
            style={
              {
                '--stagger-i': Math.min(idx, 8),
                '--agent-accent': color,
                '--agent-glow': hexToRgba(color, 0.3),
                '--agent-soft': hexToRgba(color, 0.08),
                background: hexToRgba(color, 0.06),
                borderColor: low ? 'rgba(244, 63, 94, 0.45)' : hexToRgba(color, 0.3),
                borderLeftColor: color,
              } as CSSProperties
            }
          >
            <div className="u-per-agent-head">
              <span className="u-per-agent-pos" style={{ color }}>
                #{posNum}
              </span>
              <Logo provider={agent.provider} size={14} color={color} />
              <strong className="u-clip">{agent.label || meta.shortName}</strong>
              {agent.runtime === 'wsl' && <span className="u-per-agent-tag">WSL</span>}
              <span
                className={`u-pill u-per-agent-credits ${low ? 'u-pill-danger' : ''}`}
                title={low ? `Below ${threshold}%` : 'Quota left'}
              >
                {formatPct(creditsPct)}
              </span>
            </div>

            {(visibleRoles.length > 0 || modelBadge) && (
              <div className="u-per-agent-roles">
                {visibleRoles.map((role) => (
                  <span key={role} className="u-per-agent-role">
                    {role}
                  </span>
                ))}
                {modelBadge && <span className="u-per-agent-role">{modelBadge}</span>}
              </div>
            )}

            <textarea
              ref={(el) => onRegisterInput?.(agent.agentKey, el)}
              className="u-per-agent-input"
              aria-label={`Prompt for ${agent.agentKey}`}
              placeholder={`Task for ${agent.label || meta.shortName}… (/ commands)`}
              value={values[agent.agentKey] || ''}
              onFocus={(e) => {
                const caret = e.currentTarget.selectionStart ?? e.currentTarget.value.length
                onFocusAgent(agent.agentKey, caret)
              }}
              onClick={(e) => {
                const caret = e.currentTarget.selectionStart ?? e.currentTarget.value.length
                onFocusAgent(agent.agentKey, caret)
                const before = e.currentTarget.value.slice(0, caret)
                const match = before.match(/(?:^|\s)([/@$#])([^\s]*)$/)
                if (match) {
                  onTriggerPalette(agent.agentKey, match[1], match[2] || '', caret)
                } else {
                  onClearPalette?.(agent.agentKey)
                }
              }}
              onKeyUp={(e) => {
                const caret = e.currentTarget.selectionStart ?? e.currentTarget.value.length
                onCaretChange?.(agent.agentKey, caret)
              }}
              onSelect={(e) => {
                const caret = e.currentTarget.selectionStart ?? e.currentTarget.value.length
                onCaretChange?.(agent.agentKey, caret)
              }}
              onChange={(e) => {
                const next = e.target.value
                const caret = e.target.selectionStart ?? next.length
                onChange(agent.agentKey, next)
                const before = next.slice(0, caret)
                const match = before.match(/(?:^|\s)([/@$#])([^\s]*)$/)
                if (match) {
                  onTriggerPalette(agent.agentKey, match[1], match[2] || '', caret)
                } else {
                  onClearPalette?.(agent.agentKey)
                }
              }}
              onKeyDown={(e) => {
                if (onPaletteKeyDown?.(e)) return
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  onSubmit()
                }
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
