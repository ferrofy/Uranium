import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import Markdown from 'react-markdown'
import { Eye, Globe, Link2, PenLine, RotateCw, Save, Unlink, Upload } from 'lucide-react'
import { formatRoles, getErrorMessage } from '../Common/format'
import { ipcCall } from '../Common/ipc'
import { Logo } from '../Common/Logo'
import { Modal } from '../Common/Modal'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import type { InstructionEntry, InstructionScopes, InstructionTier } from '../Common/types'
import { useWorkspace } from '../Common/workspace'
import './instructions.css'

interface InstructionsModalProps {
  onClose: () => void
}

const MAX_BYTES = 64 * 1024

function entryKey(entry: Pick<InstructionEntry, 'scope' | 'id'>): string {
  return `${entry.scope}:${entry.id}`
}

function fileBasename(target?: string | null): string {
  if (!target) return ''
  return target.split(/[\\/]/).pop() || target
}

function tierBadge(scope: InstructionTier): { label: string; tone: string } {
  if (scope === 'common') return { label: 'Common', tone: 'u-pill-ok' }
  if (scope === 'provider') return { label: 'All Provider', tone: 'u-pill-warn' }
  return { label: 'Single Agent', tone: '' }
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

function formatKb(bytes: number): string {
  if (bytes === 0) return '0 KB'
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

export function InstructionsModal({ onClose }: InstructionsModalProps) {
  const { state, notify } = useWorkspace()
  const [scopes, setScopes] = useState<InstructionScopes | null>(null)
  const [selectedKey, setSelectedKey] = useState('common:common')
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [mode, setMode] = useState<'write' | 'preview'>('write')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const mountedRef = useRef(true)
  const loadReqRef = useRef(0)
  const shellRef = useRef<HTMLDivElement>(null)
  const hasDirtyRef = useRef(false)
  const confirmDiscardRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const allEntries = useMemo<InstructionEntry[]>(() => {
    if (!scopes) return []
    return [scopes.common, ...(scopes.providers || []), ...(scopes.agents || [])].filter(Boolean)
  }, [scopes])

  const selected = useMemo<InstructionEntry | null>(() => {
    if (allEntries.length === 0) return null
    return allEntries.find((item) => entryKey(item) === selectedKey) || allEntries[0]
  }, [allEntries, selectedKey])

  const loadScopes = useCallback(async () => {
    const reqId = ++loadReqRef.current
    setLoading(true)
    setLoadError('')
    try {
      const next = await ipcCall<InstructionScopes>('listInstructions')
      if (!mountedRef.current || reqId !== loadReqRef.current) return
      if (next && next.common) {
        setScopes(next)
        setSelectedKey((prev) => {
          const items = [next.common, ...(next.providers || []), ...(next.agents || [])].filter(Boolean)
          return items.some((entry) => entryKey(entry) === prev) ? prev : entryKey(next.common)
        })
      } else {
        setLoadError('Failed to load instructions.')
      }
    } catch (err) {
      if (!mountedRef.current || reqId !== loadReqRef.current) return
      const msg = getErrorMessage(err)
      setLoadError(msg)
      notify(msg)
    } finally {
      if (mountedRef.current && reqId === loadReqRef.current) {
        setLoading(false)
      }
    }
  }, [notify])

  useEffect(() => {
    loadScopes()
  }, [loadScopes])

  const activeKey = selected ? entryKey(selected) : ''
  const savedContent = selected?.content ?? ''
  const draft = selected ? (drafts[activeKey] ?? savedContent) : ''
  const isDirty = selected ? draft !== savedContent : false
  const hasDirtyChanges = useMemo(
    () =>
      allEntries.some((entry) => {
        const key = entryKey(entry)
        return drafts[key] !== undefined && drafts[key] !== (entry.content ?? '')
      }),
    [allEntries, drafts],
  )
  hasDirtyRef.current = hasDirtyChanges
  confirmDiscardRef.current = confirmDiscard
  const byteSize = useMemo(() => utf8Bytes(draft), [draft])
  const isOverLimit = byteSize > MAX_BYTES

  useEffect(() => {
    if (!hasDirtyChanges && confirmDiscard) setConfirmDiscard(false)
  }, [hasDirtyChanges, confirmDiscard])

  const agentById = useMemo(() => {
    const map = new Map<string, (typeof state.agents)[number]>()
    for (const agent of state.agents) {
      map.set(agent.agentKey.toLowerCase(), agent)
    }
    return map
  }, [state.agents])

  const activeAccent = useMemo(() => {
    if (!selected) return '#38bdf8'
    if (selected.scope === 'common') return '#34d399'
    if (selected.scope === 'provider') {
      const raw = selected.id || selected.fileName.replace(/^All_|\.md$/gi, '')
      return resolveProvider(raw).color
    }
    const matched = agentById.get(selected.id.toLowerCase())
    const fallback = resolveProvider(matched?.provider || selected.id).color
    return normalizeHexColor(matched?.color, fallback)
  }, [selected, agentById])

  const requestClose = useCallback(() => {
    if (hasDirtyRef.current) {
      setConfirmDiscard(true)
      return
    }
    onClose()
  }, [onClose])

  const saveActive = useCallback(async () => {
    if (!selected || busy || isOverLimit) return
    const targetKey = entryKey(selected)
    const targetFileName = selected.fileName
    const targetDraft = draft
    setBusy(true)
    try {
      await ipcCall('saveInstruction', {
        scope: selected.scope,
        id: selected.id,
        content: targetDraft,
      })
      if (!mountedRef.current) return
      setDrafts((prev) => {
        if (prev[targetKey] !== targetDraft) return prev
        const next = { ...prev }
        delete next[targetKey]
        return next
      })
      await loadScopes()
      if (mountedRef.current) notify(`${targetFileName} saved.`)
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [selected, busy, isOverLimit, draft, loadScopes, notify])

  async function handlePick(pickMode: 'link' | 'copy') {
    if (!selected || busy) return
    const targetKey = entryKey(selected)
    setBusy(true)
    try {
      const res = await ipcCall<unknown>('pickInstructionFile', {
        scope: selected.scope,
        id: selected.id,
        mode: pickMode,
      })
      if (!res || !mountedRef.current) return
      setDrafts((prev) => {
        const next = { ...prev }
        delete next[targetKey]
        return next
      })
      await loadScopes()
      if (mountedRef.current) notify(pickMode === 'link' ? 'File linked.' : 'File imported.')
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleUnlink() {
    if (!selected || busy) return
    const targetKey = entryKey(selected)
    setBusy(true)
    try {
      await ipcCall('unlinkInstructionFile', {
        scope: selected.scope,
        id: selected.id,
      })
      if (!mountedRef.current) return
      setDrafts((prev) => {
        const next = { ...prev }
        delete next[targetKey]
        return next
      })
      await loadScopes()
      if (mountedRef.current) notify('Link removed.')
    } catch (err) {
      if (mountedRef.current) notify(getErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveActive()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saveActive])

  useEffect(() => {
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirmDiscardRef.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
        setConfirmDiscard(false)
        return
      }
      if (hasDirtyRef.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
        setConfirmDiscard(true)
      }
    }
    const onMouseDownCapture = (e: MouseEvent) => {
      if (!hasDirtyRef.current || !(e.target instanceof Element)) return
      const modal = shellRef.current?.closest('.u-modal')
      const overlay = modal?.parentElement
      if (overlay && e.target === overlay) {
        e.preventDefault()
        e.stopPropagation()
        setConfirmDiscard(true)
      }
    }
    const onClickCapture = (e: MouseEvent) => {
      if (!hasDirtyRef.current || !(e.target instanceof Element)) return
      const modal = shellRef.current?.closest('.u-modal')
      const closeBtn = modal?.querySelector('.u-modal-head .u-icon-btn')
      if (closeBtn && closeBtn.contains(e.target)) {
        e.preventDefault()
        e.stopPropagation()
        setConfirmDiscard(true)
      }
    }
    window.addEventListener('keydown', onKeyCapture, true)
    window.addEventListener('mousedown', onMouseDownCapture, true)
    window.addEventListener('click', onClickCapture, true)
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true)
      window.removeEventListener('mousedown', onMouseDownCapture, true)
      window.removeEventListener('click', onClickCapture, true)
    }
  }, [])

  const editorVars = {
    '--inst-accent': activeAccent,
    '--inst-soft': hexToRgba(activeAccent, 0.16),
    '--inst-border': hexToRgba(activeAccent, 0.4),
  } as CSSProperties

  const badge = selected ? tierBadge(selected.scope) : null
  const linkedFile = fileBasename(selected?.linkedPath)

  return (
    <Modal
      title="Instructions"
      subtitle="Common → Provider → Agent"
      wide
      onClose={onClose}
      accentColor={hexToRgba(activeAccent, 0.45)}
    >
      <div ref={shellRef} className="u-inst-shell" style={editorVars}>
        <nav className="u-inst-rail" aria-label="Instruction scopes">
          {scopes && (
            <>
              <div className="u-inst-group">
                <span className="u-inst-group-label">Common</span>
                {(() => {
                  const entry = scopes.common
                  const key = entryKey(entry)
                  const active = activeKey === key
                  const dirty = drafts[key] !== undefined && drafts[key] !== (entry.content ?? '')
                  return (
                    <button
                      type="button"
                      disabled={busy}
                      className={`u-inst-item ${active ? 'active' : ''}`}
                      style={
                        {
                          '--inst-accent': '#34d399',
                          '--inst-soft': 'rgba(52, 211, 153, 0.14)',
                          '--inst-border': 'rgba(52, 211, 153, 0.36)',
                          '--stagger-i': 0,
                        } as CSSProperties
                      }
                      onClick={() => setSelectedKey(key)}
                    >
                      <span className="u-inst-item-icon" style={{ color: '#34d399' }}>
                        <Globe size={14} />
                      </span>
                      <span className="u-inst-item-meta">
                        <span className="u-inst-item-name u-clip">{entry.fileName}</span>
                        <span className="u-inst-item-sub u-clip">All Models</span>
                      </span>
                      <span className="u-inst-item-badges">
                        {entry.linkedPath && (
                          <Link2
                            size={11}
                            className={`u-inst-link-icon ${entry.linkMissing ? 'missing' : ''}`}
                          />
                        )}
                        {dirty && <i className="u-inst-dirty-dot" />}
                      </span>
                    </button>
                  )
                })()}
              </div>

              <div className="u-inst-group">
                <span className="u-inst-group-label">Providers</span>
                {(scopes.providers || []).map((entry, idx) => {
                  const key = entryKey(entry)
                  const active = activeKey === key
                  const raw = entry.id || entry.fileName.replace(/^All_|\.md$/gi, '')
                  const meta = resolveProvider(raw)
                  const dirty = drafts[key] !== undefined && drafts[key] !== (entry.content ?? '')
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={busy}
                      className={`u-inst-item ${active ? 'active' : ''}`}
                      style={
                        {
                          '--inst-accent': meta.color,
                          '--inst-soft': hexToRgba(meta.color, 0.14),
                          '--inst-border': hexToRgba(meta.color, 0.36),
                          '--stagger-i': idx + 1,
                        } as CSSProperties
                      }
                      data-cursor-color={meta.color}
                      onClick={() => setSelectedKey(key)}
                    >
                      <Logo provider={meta.wireId} size={15} />
                      <span className="u-inst-item-meta">
                        <span className="u-inst-item-name u-clip">{entry.fileName}</span>
                        <span className="u-inst-item-sub u-clip">{meta.name}</span>
                      </span>
                      <span className="u-inst-item-badges">
                        {entry.linkedPath && (
                          <Link2
                            size={11}
                            className={`u-inst-link-icon ${entry.linkMissing ? 'missing' : ''}`}
                          />
                        )}
                        {dirty && <i className="u-inst-dirty-dot" />}
                      </span>
                    </button>
                  )
                })}
              </div>

              <div className="u-inst-group">
                <span className="u-inst-group-label">Agents</span>
                {(scopes.agents || []).map((entry, idx) => {
                  const key = entryKey(entry)
                  const active = activeKey === key
                  const agent = agentById.get(entry.id.toLowerCase())
                  const fallback = resolveProvider(agent?.provider || entry.id).color
                  const color = normalizeHexColor(agent?.color, fallback)
                  const roleHint = agent
                    ? formatRoles(agent.roles, agent.role).join(' · ')
                    : entry.label
                  const dirty = drafts[key] !== undefined && drafts[key] !== (entry.content ?? '')
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={busy}
                      className={`u-inst-item ${active ? 'active' : ''}`}
                      style={
                        {
                          '--inst-accent': color,
                          '--inst-soft': hexToRgba(color, 0.14),
                          '--inst-border': hexToRgba(color, 0.36),
                          '--stagger-i': (scopes.providers || []).length + idx + 1,
                        } as CSSProperties
                      }
                      onClick={() => setSelectedKey(key)}
                    >
                      <i className="u-inst-dot" style={{ backgroundColor: color, color }} />
                      <span className="u-inst-item-meta">
                        <span className="u-inst-item-name u-clip">{entry.fileName}</span>
                        <span className="u-inst-item-sub u-clip">{roleHint}</span>
                      </span>
                      <span className="u-inst-item-badges">
                        {entry.linkedPath && (
                          <Link2
                            size={11}
                            className={`u-inst-link-icon ${entry.linkMissing ? 'missing' : ''}`}
                          />
                        )}
                        {dirty && <i className="u-inst-dirty-dot" />}
                      </span>
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </nav>

        <div className="u-inst-editor" key={activeKey || 'loading'}>
          {loading && !scopes ? (
            <div className="u-inst-empty">
              <RotateCw size={16} className="u-spin" />
            </div>
          ) : selected ? (
            <>
              <div className="u-inst-head">
                <div className="u-inst-head-title">
                  <span className="u-inst-filename u-clip">{selected.fileName}</span>
                  {badge && <span className={`u-pill ${badge.tone}`}>{badge.label}</span>}
                </div>

                <div className="u-inst-actions">
                  <div className="u-inst-mode-toggle" role="tablist" aria-label="Editor mode">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'write'}
                      className={`u-inst-mode-btn ${mode === 'write' ? 'active' : ''}`}
                      onClick={() => setMode('write')}
                    >
                      <PenLine size={11} />
                      <span>Write</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={mode === 'preview'}
                      className={`u-inst-mode-btn ${mode === 'preview' ? 'active' : ''}`}
                      onClick={() => setMode('preview')}
                    >
                      <Eye size={11} />
                      <span>Preview</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    className="u-btn u-btn-ghost u-inst-tool-btn"
                    disabled={busy}
                    onClick={() => handlePick('link')}
                  >
                    <Link2 size={12} />
                    <span>Link .md</span>
                  </button>
                  <button
                    type="button"
                    className="u-btn u-btn-ghost u-inst-tool-btn"
                    disabled={busy}
                    onClick={() => handlePick('copy')}
                  >
                    <Upload size={12} />
                    <span>Import .md</span>
                  </button>
                </div>
              </div>

              {selected.linkedPath && (
                <div className={`u-inst-link-bar ${selected.linkMissing ? 'missing' : ''}`}>
                  <span className="u-inst-link-info u-clip" title={selected.linkedPath}>
                    <Link2 size={12} />
                    <span className="u-inst-link-name u-clip">{linkedFile}</span>
                    {selected.linkMissing && <span className="u-pill u-pill-warn">Missing</span>}
                  </span>
                  <button
                    type="button"
                    className="u-inst-unlink-btn"
                    disabled={busy}
                    onClick={handleUnlink}
                  >
                    <Unlink size={11} />
                    <span>Unlink</span>
                  </button>
                </div>
              )}

              <div className="u-inst-body">
                {mode === 'write' ? (
                  <textarea
                    className="u-inst-textarea"
                    value={draft}
                    disabled={busy}
                    placeholder="Write Markdown instructions…"
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [activeKey]: e.target.value,
                      }))
                    }
                  />
                ) : (
                  <div className="u-inst-preview">
                    {draft.trim() ? (
                      <Markdown
                        components={{
                          img: () => null,
                          a: ({ children }) => <span>{children}</span>,
                        }}
                      >
                        {draft}
                      </Markdown>
                    ) : (
                      <div className="u-inst-empty">Nothing to preview.</div>
                    )}
                  </div>
                )}
              </div>

              {confirmDiscard && (
                <div className="u-inst-confirm" role="alertdialog" aria-label="Discard unsaved changes">
                  <span>Discard unsaved changes?</span>
                  <div className="u-inst-foot-actions">
                    <button
                      type="button"
                      className="u-btn u-btn-ghost u-inst-tool-btn"
                      onClick={() => setConfirmDiscard(false)}
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      className="u-btn u-btn-danger u-inst-tool-btn"
                      onClick={onClose}
                    >
                      Discard
                    </button>
                  </div>
                </div>
              )}

              <div className="u-inst-foot">
                <div className={`u-inst-meter ${isOverLimit ? 'over' : ''}`}>
                  <span>{draft.length} chars</span>
                  <span>{formatKb(byteSize)} / 64 KB</span>
                  {isDirty && <span className="u-pill u-pill-ok">Modified</span>}
                </div>

                <div className="u-inst-foot-actions">
                  <button type="button" className="u-btn u-btn-ghost" onClick={requestClose}>
                    Close
                  </button>
                  <button
                    type="button"
                    className="u-btn u-btn-primary"
                    disabled={busy || isOverLimit}
                    onClick={saveActive}
                  >
                    <Save size={13} />
                    <span>{busy ? 'Saving…' : 'Save'}</span>
                  </button>
                </div>
              </div>
            </>
          ) : loadError ? (
            <div className="u-inst-empty u-inst-error">
              <span>{loadError}</span>
              <button type="button" className="u-btn" onClick={loadScopes}>
                Retry
              </button>
            </div>
          ) : (
            <div className="u-inst-empty">No instruction files found.</div>
          )}
        </div>
      </div>
    </Modal>
  )
}
