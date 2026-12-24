import { useMemo, useState, type CSSProperties } from 'react'
import { ArrowRight } from 'lucide-react'
import { Logo } from '../Common/Logo'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { AgentRecord, CommunicationEntry } from '../Common/types'
import { useWorkspace } from '../Common/workspace'
import { formatChatPrompt } from '../Common/format'

function detectKnownProvider(value: string): string {
  const lower = value.toLowerCase()
  if (lower.startsWith('antigravity') || lower.startsWith('agy')) return 'antigravity'
  if (lower.startsWith('codex')) return 'codex'
  if (lower.startsWith('github') || lower.startsWith('copilot')) return 'github_copilot'
  if (lower.startsWith('kiro')) return 'kiro'
  return ''
}

function dedupAndOrder(entries: CommunicationEntry[]): CommunicationEntry[] {
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  const indexed: Array<{ entry: CommunicationEntry; idx: number; ts: number }> = []
  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]
    const isSyntheticId = /^(?:comm|parsed|line)-\d+$/.test(entry.id || '')
    if (entry.id && !isSyntheticId) {
      if (seenIds.has(entry.id)) continue
      seenIds.add(entry.id)
    }
    const sig = `${entry.from}|${entry.to}|${entry.order}|${entry.result}|${entry.message}|${entry.timestamp}`
    if (entry.timestamp && seenKeys.has(sig)) continue
    if (entry.timestamp) seenKeys.add(sig)
    const rawTs = entry.timestamp
    const ts =
      typeof rawTs === 'number'
        ? Number.isFinite(rawTs)
          ? rawTs
          : NaN
        : typeof rawTs === 'string' && rawTs.trim()
          ? Date.parse(rawTs)
          : NaN
    indexed.push({ entry, idx, ts })
  }
  const allTimed = indexed.length > 1 && indexed.every((item) => Number.isFinite(item.ts))
  if (allTimed) {
    indexed.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))
  }
  return indexed.map((item) => item.entry)
}

function resolveParticipant(
  rawName: string,
  agents: AgentRecord[],
): { name: string; color: string; provider: string; isSpecial: boolean } {
  const trimmed = rawName.trim()
  const needle = trimmed.toLowerCase()
  if (!trimmed || needle === 'all') {
    return { name: 'All', color: '#94a3b8', provider: '', isSpecial: true }
  }
  if (needle === 'user') {
    return { name: 'User', color: '#cbd5e1', provider: '', isSpecial: true }
  }
  if (needle === 'system') {
    return { name: 'System', color: '#94a3b8', provider: '', isSpecial: true }
  }
  const matched =
    agents.find(
      (agent) =>
        agent.agentKey.toLowerCase() === needle || (agent.label || '').toLowerCase() === needle,
    ) ||
    agents.find(
      (agent) =>
        (agent.providerName || '').toLowerCase() === needle ||
        agent.provider.toLowerCase() === needle,
    )
  if (matched) {
    const meta = resolveProvider(matched.provider)
    return {
      name: matched.label || matched.agentKey,
      color: normalizeHexColor(matched.color, meta.color),
      provider: matched.provider,
      isSpecial: false,
    }
  }
  const prov = detectKnownProvider(trimmed)
  if (prov) {
    const meta = resolveProvider(prov)
    return {
      name: trimmed,
      color: meta.color,
      provider: prov,
      isSpecial: false,
    }
  }
  return {
    name: trimmed,
    color: '#94a3b8',
    provider: '',
    isSpecial: true,
  }
}

export function CommunicationTab({ entries }: { entries: CommunicationEntry[] }) {
  const { state } = useWorkspace()
  const rows = useMemo(() => dedupAndOrder(entries), [entries])
  if (rows.length === 0) {
    return <div className="u-empty-state">No communication yet.</div>
  }

  return (
    <div className="u-comm-list">
      {rows.map((entry, idx) => {
        const sender = resolveParticipant(entry.from, state.agents)
        const target = resolveParticipant(entry.to, state.agents)
        const resultText = entry.result.trim()
        const lowerResult = resultText.toLowerCase()
        const resultClass =
          lowerResult === 'error' || lowerResult === 'failed'
            ? 'u-pill u-pill-danger'
            : lowerResult === 'retrying' || lowerResult === 'pending' || lowerResult === 'waiting'
              ? 'u-pill u-pill-warn'
              : lowerResult === 'completed' || lowerResult === 'done' || lowerResult === 'ok' || lowerResult === 'success'
                ? 'u-pill u-pill-ok'
                : 'u-pill'

        const cardStyle = {
          '--stagger-i': Math.min(idx, 10),
          '--agent-color': sender.color,
          '--agent-border-hover': hexToRgba(sender.color, 0.44),
          '--agent-glow': hexToRgba(sender.color, 0.14),
          background: `linear-gradient(90deg, ${hexToRgba(sender.color, 0.06)} 0%, var(--surface) 44%)`,
        } as CSSProperties

        return (
          <article key={entry.id || `comm-${idx}`} className="u-comm-card" style={cardStyle}>
            <div className="u-comm-head">
              <div className="u-comm-route" aria-label={`From ${sender.name} to ${target.name}`}>
                <span className="u-comm-party" style={{ color: sender.color }}>
                  {!sender.isSpecial && sender.provider && (
                    <Logo provider={sender.provider} size={14} color={sender.color} />
                  )}
                  <span className="u-clip">{sender.name}</span>
                </span>
                <ArrowRight size={13} className="u-comm-arrow" aria-hidden="true" />
                <span className="u-comm-party" style={{ color: target.color }}>
                  {!target.isSpecial && target.provider && (
                    <Logo provider={target.provider} size={14} color={target.color} />
                  )}
                  <span className="u-clip">{target.name}</span>
                </span>
              </div>
              {resultText && <span className={resultClass} aria-label={`Result: ${resultText}`}>{resultText}</span>}
            </div>

            {entry.order && (
              <div className="u-comm-order">
                <span className="u-comm-label">Order</span>
                <span className="u-comm-order-val">{entry.order}</span>
              </div>
            )}

            {entry.message && <CommunicationMessage text={
              sender.name === 'User' ? formatChatPrompt(entry.message, state.agents) : entry.message
            } />}
          </article>
        )
      })}
    </div>
  )
}

function CommunicationMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const clean = text.replace(/^\s*----hr----+\s*$/gm, '').trim()
  const preview = clean.split('\n', 5).join('\n').slice(0, 360)
  const long = clean.length > preview.length
  return (
    <div className="u-comm-body">
      <span>{long && !expanded ? preview.trimEnd() + '…' : clean}</span>
      {long && (
        <button type="button" className="u-inline-toggle" aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? 'Show less' : 'Show message'}
        </button>
      )}
    </div>
  )
}
