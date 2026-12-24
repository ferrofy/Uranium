import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, Copy, Lock } from 'lucide-react'
import { providerFromAgentKey } from '../Common/format'
import { Logo } from '../Common/Logo'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import { useWorkspace } from '../Common/workspace'
import type { AgentsPvtEntry } from '../Common/types'

export function AgentsPvtTab({ entries }: { entries: AgentsPvtEntry[] }) {
  const { notify } = useWorkspace()
  const [selectedKey, setSelectedKey] = useState('')
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const selectedEntry = entries.find(item => item.agentKey === selectedKey)
    || entries.find(item => item.content?.trim()) || entries[0]
  const content = selectedEntry?.content || ''

  useEffect(() => {
    setCopied(false)
  }, [selectedEntry?.agentKey, content])

  async function handleCopy() {
    if (!content) return
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 1500)
    } catch {
      notify('Could not copy these notes.')
      setCopied(false)
    }
  }

  if (entries.length === 0) {
    return <div className="u-empty-state">No agents registered.</div>
  }

  const activeColor = selectedEntry?.color || '#38bdf8'

  return (
    <div className="u-pvt-layout">
      <div className="u-pvt-list" role="listbox" aria-label="Agent private notes">
        {entries.map((item, idx) => {
          const prov = item.provider || providerFromAgentKey(item.agentKey)
          const meta = resolveProvider(prov)
          const color = normalizeHexColor(item.color, meta.color)
          const isActive = selectedEntry?.agentKey === item.agentKey
          const hasNotes = Boolean(item.content?.trim())
          const itemStyle = {
            '--stagger-i': Math.min(idx, 10),
            '--agent-color': color,
            '--agent-tint': hexToRgba(color, 0.1),
            '--agent-border': hexToRgba(color, 0.34),
          } as CSSProperties

          return (
            <button
              key={item.agentKey}
              type="button"
              role="option"
              aria-selected={isActive}
              className={`u-pvt-item ${isActive ? 'active' : ''} ${hasNotes ? '' : 'is-empty'}`}
              style={itemStyle}
              onClick={() => setSelectedKey(item.agentKey)}
            >
              <Logo provider={prov} size={14} color={color} />
              <span className="u-clip">{item.name || item.agentKey}</span>
              <span
                className="u-pvt-dot"
                style={{ backgroundColor: hasNotes ? color : 'var(--dim)' }}
                aria-hidden="true"
              />
            </button>
          )
        })}
      </div>

      <div
        className="u-pvt-viewer"
        style={{ '--agent-color': activeColor } as CSSProperties}
      >
        <div className="u-pvt-viewer-head">
          <span className="u-clip" style={{ color: activeColor, fontWeight: 560 }}>
            {selectedEntry?.name || selectedEntry?.agentKey}
          </span>
          <div className="u-pvt-head-actions">
            {content.trim() && (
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
            <span className="u-pvt-lock">
              <Lock size={10} />
              Read-only
            </span>
          </div>
        </div>
        {content.trim() ? (
          <pre key={selectedEntry?.agentKey} className="u-pvt-pre">
            {content}
          </pre>
        ) : (
          <div className="u-pvt-empty">No private notes yet.</div>
        )}
      </div>
    </div>
  )
}
