import type { AgentRecord } from './types'

export function formatChatPrompt(text: string, agents: AgentRecord[]): string {
  return text.replace(/^(?:([\w-]+_Agent_\d+): )?(?:\\?\[([a-z][\w-]*)\\?\][ \t]*\\?\(slashCommand;\2\\?\)(?=\s|$))?/gim,
    (match, agentKey, command) => {
      if (!match) return ''
      const name = agentKey && agents.find(a => a.agentKey === agentKey)?.label
      return (agentKey ? (name || agentKey) + ' · ' : '') + (command ? '/' + command : '')
    })
}

export function formatDuration(ms?: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, Math.floor(ms || 0)) : 0
  if (safe < 1000) return `${(safe / 1000).toFixed(1)}s`
  const totalSec = Math.floor(safe / 1000)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatShortDuration(ms?: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms || 0) : 0
  if (safe === 0) return '0.0s'
  if (safe < 10000) return `${(safe / 1000).toFixed(1)}s`
  if (safe < 59500) return `${Math.round(safe / 1000)}s`
  return formatDuration(safe)
}

export function getErrorMessage(error: unknown): string {
  let raw = ''
  if (error instanceof Error) {
    raw = typeof error.message === 'string' ? error.message : ''
  } else if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    raw = error.message
  } else if (error !== null && error !== undefined) {
    raw = String(error)
  }
  const parts = raw
    .split('Error: ')
    .map((part) => part.trim())
    .filter(Boolean)
  return parts[parts.length - 1] || 'Action failed.'
}

export interface InterAgentEntry {
  header: string
  agentKey: string
  subject: string
  fields: Record<string, string>
  message: string
}

export function parseInterAgentLog(raw: string): InterAgentEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  const blocks = raw
    .split(/\r?\n-{4}hr-{10,}\r?\n?/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)

  const entries: InterAgentEntry[] = []
  for (const block of blocks) {
    const lines = block.split(/\r?\n/)
    const header = lines[0]?.trim() || ''
    const dashIndex = header.indexOf(' - ')
    const agentKey = dashIndex > 0 ? header.slice(0, dashIndex).trim() : ''
    const subject = dashIndex > 0 ? header.slice(dashIndex + 3).trim() : header
    const fields: Record<string, string> = {}
    let msgStart = -1
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i]
      if (line.trim() === 'Message:') {
        msgStart = i + 1
        break
      }
      const colon = line.indexOf(':')
      if (colon > 0) {
        const key = line.slice(0, colon).trim()
        if (key && key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
          const value = line.slice(colon + 1).trim()
          fields[key] = value
        }
      }
    }
    const message = msgStart >= 0 ? lines.slice(msgStart).join('\n').trim() : ''
    if (header) {
      entries.push({ header, agentKey, subject, fields, message })
    }
  }
  return entries
}

export function providerFromAgentKey(agentKey?: string): string {
  const lower = (agentKey || '').toLowerCase()
  if (lower.startsWith('antigravity') || lower.startsWith('agy')) return 'antigravity'
  if (lower.startsWith('codex')) return 'codex'
  if (lower.startsWith('github') || lower.startsWith('copilot')) return 'github_copilot'
  if (lower.startsWith('kiro')) return 'kiro'
  return 'antigravity'
}

export function formatRetryCountdown(nextRetryAt: number | null | undefined, nowMs: number = Date.now()): string {
  const target = normalizeResetMs(nextRetryAt)
  if (target === null) return ''
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now()
  const diffSec = Math.max(0, Math.ceil((target - safeNow) / 1000))
  return `${diffSec}s`
}

export function normalizeResetMs(reset?: number | null): number | null {
  if (reset === null || reset === undefined || !Number.isFinite(reset) || reset <= 0) {
    return null
  }
  return Math.round(reset < 1e12 ? reset * 1000 : reset)
}

export function formatCountdown(targetEpochMs: number | null | undefined, nowMs: number = Date.now()): string {
  const target = normalizeResetMs(targetEpochMs)
  if (target === null) return ''
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now()
  const diffMs = target - safeNow
  if (diffMs <= 0) return 'Due'
  const totalSec = Math.ceil(diffMs / 1000)
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

export function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const clamped = Math.max(0, Math.min(100, value))
  const rounded = Math.round(clamped * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`
}

export function formatRoles(roles?: string[], fallback?: string): string[] {
  const source =
    Array.isArray(roles) && roles.length > 0
      ? roles
      : typeof fallback === 'string' && fallback
        ? fallback.split(',')
        : []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of source) {
    const trimmed = String(item || '').trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}
