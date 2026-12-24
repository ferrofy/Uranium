import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ArrowUp,
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  History,
  RotateCw,
} from 'lucide-react'
import { ipcCall } from '../Common/ipc'
import { getErrorMessage } from '../Common/format'
import { Logo } from '../Common/Logo'
import { hexToRgba, normalizeHexColor, resolveProvider } from '../Common/providers'
import { useWorkspace } from '../Common/workspace'
import type {
  AgentCommandGroup,
  AgentRecord,
  ChatDraft,
  CommandItem,
  ExecutionMode,
  ProjectRecord,
  PromptInputMode,
} from '../Common/types'
import {
  CommandPalette,
  filterCommandGroups,
  flattenCommandGroups,
  formatCommandToken,
  sortByPos,
} from './CommandPalette'
import { PerAgentInputs } from './PerAgentInputs'
import './searchBox.css'

export interface SearchBoxProps {
  chatId?: string
  draftKey?: string
  draft?: ChatDraft
  onDraftChange?: (patch: Partial<ChatDraft>) => void
  onDraftClear?: () => void
  placeholder?: string
  onCollapse?: () => void
  onSubmitted?: () => void
  onSelectProject?: (projectId: string) => void
  onChatCreated?: (projectId: string, chatId: string) => void
}

const PREFIX_KEYS = ['/', '@', '$', '#'] as const
const NO_PROJECT_ID = 'no-project'

function canRun(agent: AgentRecord) {
  return agent.installed && agent.connected && !agent.explicitLoggedOut && agent.status !== 'offline'
}

function accountMention(text: string, agents: AgentRecord[]) {
  const match = text.match(/^\s*@([^\s]+)(?:[ \t]+|(?=\r?\n|$))/)
  if (!match) return null
  const agent = agents.find(a => a.agentKey.toLowerCase() === match[1].toLowerCase())
  return agent ? { agent, prompt: text.slice(match[0].length).trimStart() } : null
}

function isNoProjectRecord(item: ProjectRecord | null | undefined): boolean {
  if (!item) return true
  return (
    item.id === NO_PROJECT_ID ||
    Boolean((item as ProjectRecord & { isNoProject?: boolean }).isNoProject)
  )
}

function replaceTriggerToken(
  text: string,
  token: string,
  caret?: number,
): { text: string; caret: number } {
  const safeCaret =
    typeof caret === 'number' && caret >= 0 && caret <= text.length ? caret : text.length
  const before = text.slice(0, safeCaret)
  const after = text.slice(safeCaret)
  const match = before.match(/(^|\s)([/@$#][^\s]*)$/)
  if (match) {
    const lead = before.slice(0, before.length - match[2].length)
    const restAfter = after.replace(/^[^\s]+/, '')
    const hasLeadingSpace = /^\s/.test(restAfter)
    const sep = restAfter.length === 0 ? ' ' : hasLeadingSpace ? '' : ' '
    const nextText = `${lead}${token}${sep}${restAfter}`
    const nextCaret = lead.length + token.length + (sep ? sep.length : hasLeadingSpace ? 1 : 0)
    return { text: nextText, caret: nextCaret }
  }
  const trimmedBefore = before.replace(/\s+$/, '')
  const trimmedAfter = after.replace(/^\s+/, '')
  const lead = trimmedBefore ? `${trimmedBefore} ` : ''
  const sep = ' '
  const nextText = `${lead}${token}${trimmedAfter ? `${sep}${trimmedAfter}` : sep}`
  return { text: nextText, caret: lead.length + token.length + sep.length }
}

function getTriggerBeforeCaret(text: string, caret: number): RegExpMatchArray | null {
  const safeCaret = Math.max(0, Math.min(text.length, caret))
  return text.slice(0, safeCaret).match(/(?:^|\s)([/@$#])([^\s]*)$/)
}

export function SearchBox({
  chatId,
  draftKey,
  draft: controlledDraft,
  onDraftChange,
  onDraftClear,
  placeholder,
  onCollapse,
  onSubmitted,
  onSelectProject,
  onChatCreated,
}: SearchBoxProps) {
  const {
    state,
    project,
    selectedAgents,
    commandGroups,
    executionMode,
    quotaThreshold,
    setExecutionMode,
    setQuotaThreshold,
    getDraft,
    setDraft,
    clearDraft,
    toggleAgent,
    selectProject,
    addProject,
    refreshState,
    notify,
  } = useWorkspace()

  const resolvedDraftKey = draftKey || chatId || 'home'
  const activeDraft = controlledDraft ?? getDraft(resolvedDraftKey)
  const mode: PromptInputMode = activeDraft.mode || 'common'
  const prompt = activeDraft.prompt || ''
  const promptsByAgent = activeDraft.promptsByAgent || {}

  const updateDraft = (patch: Partial<ChatDraft>) => {
    if (onDraftChange) {
      onDraftChange(patch)
    } else {
      setDraft(resolvedDraftKey, patch)
    }
  }

  const resetDraft = () => {
    if (onDraftClear) {
      onDraftClear()
    } else {
      clearDraft(resolvedDraftKey)
    }
  }

  const [sending, setSending] = useState(false)
  const sendLock = useRef(false)
  const selectionLock = useRef(false)
  const [selecting, setSelecting] = useState(false)
  const [launchPulse, setLaunchPulse] = useState(0)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [projectMenuOpen, setProjectMenuOpen] = useState(false)
  const [thresholdOpen, setThresholdOpen] = useState(false)
  const [thresholdInput, setThresholdInput] = useState(() => String(quotaThreshold))
  const [thresholdError, setThresholdError] = useState('')
  const [thresholdFlipUp, setThresholdFlipUp] = useState(false)
  const [thresholdAlignLeft, setThresholdAlignLeft] = useState(false)
  const [projAlignLeft, setProjAlignLeft] = useState(false)
  const [projMaxHeight, setProjMaxHeight] = useState<number | undefined>(undefined)
  const [activePrefix, setActivePrefix] = useState('/')
  const [paletteAgentKey, setPaletteAgentKey] = useState<string | null>(null)
  const [paletteQuery, setPaletteQuery] = useState('')
  const [paletteIndex, setPaletteIndex] = useState(0)
  const [focusedAgentKey, setFocusedAgentKey] = useState<string | null>(null)
  const [paletteMaxHeight, setPaletteMaxHeight] = useState<number | undefined>(undefined)
  const [paletteBelow, setPaletteBelow] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const perAgentRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
  const pendingCaret = useRef<{ key?: string; text: string; caret: number } | null>(null)
  useLayoutEffect(() => {
    const next = pendingCaret.current
    if (!next) return
    pendingCaret.current = null
    const field = next.key ? perAgentRefs.current[next.key] : textareaRef.current
    if (!field || field.value !== next.text) return
    field.focus()
    field.setSelectionRange(next.caret, next.caret)
  })

  const caretRef = useRef<number | undefined>(undefined)
  const projectTriggerRef = useRef<HTMLButtonElement>(null)
  const thresholdWrapRef = useRef<HTMLDivElement>(null)
  const thresholdTriggerRef = useRef<HTMLButtonElement>(null)
  const thresholdInputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)
  const draftKeyRef = useRef(resolvedDraftKey)
  const promptRef = useRef(prompt)
  const promptsByAgentRef = useRef<Record<string, string>>(promptsByAgent)

  draftKeyRef.current = resolvedDraftKey
  promptRef.current = prompt
  promptsByAgentRef.current = promptsByAgent

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    setThresholdInput(String(quotaThreshold))
    setThresholdError('')
  }, [quotaThreshold])

  useEffect(() => {
    if (executionMode !== 'one_go') {
      setThresholdOpen(false)
      setThresholdError('')
    }
  }, [executionMode])

  const orderedAgents = useMemo(() => sortByPos(state.agents), [state.agents])
  const orderedSelected = useMemo(() => sortByPos(selectedAgents), [selectedAgents])
  const connectedAgents = useMemo(() => orderedAgents.filter(canRun), [orderedAgents])
  const mention = mode === 'common' ? accountMention(prompt, orderedAgents) : null
  const automatic = !mention && !orderedSelected.length
  const targetList = mention ? [mention.agent] : automatic ? connectedAgents : orderedSelected
  const focusedTarget = targetList.find(a => a.agentKey === focusedAgentKey) ?? targetList[0]

  const realProjects = useMemo(
    () => state.projects.filter((item) => !isNoProjectRecord(item)),
    [state.projects],
  )
  const usingNoProject = isNoProjectRecord(project)
  const activeProjectId = usingNoProject ? NO_PROJECT_ID : project!.id
  const activeProjectLabel = usingNoProject ? 'No Project' : project!.name

  const canSend =
    targetList.length > 0 &&
    (mode === 'common'
      ? (mention?.prompt ?? prompt).trim().length > 0
      : targetList.some((agent) => (promptsByAgent[agent.agentKey] || '').trim().length > 0))

  const effectiveGroups = useMemo<AgentCommandGroup[]>(() => {
    const agentByKey = new Map(orderedAgents.map((agent) => [agent.agentKey, agent]))
    const ensureAgySwarm = (group: AgentCommandGroup): AgentCommandGroup => {
      if (resolveProvider(group.provider).wireId !== 'agy') return group
      const hasSwarm = (group.commands || []).some(
        (cmd) => cmd.prefix === '/' && cmd.command.replace(/^\/+/, '').toLowerCase() === 'swarm',
      )
      if (hasSwarm) return group
      return {
        ...group,
        commands: [
          ...(group.commands || []),
          {
            prefix: '/',
            command: '/swarm',
            description: 'Coordinate across agents',
            category: 'Workflow',
            agentKey: group.agentKey,
            formatted: '[swarm] (slashCommand;swarm)',
          },
        ],
      }
    }

    if (commandGroups.length > 0) {
      return sortByPos(
        commandGroups.map((group) => {
          const agent = agentByKey.get(group.agentKey)
          return ensureAgySwarm({
            ...group,
            label: agent?.label || group.label || group.agentKey,
            color: normalizeHexColor(agent?.color, normalizeHexColor(group.color)),
            role: agent?.role || group.role,
            roles: agent?.roles ?? group.roles,
            pos: agent?.pos ?? group.pos,
          })
        }),
      )
    }

    return orderedAgents.map((agent) =>
      ensureAgySwarm({
        agentKey: agent.agentKey,
        label: agent.label,
        provider: agent.provider,
        providerName: agent.providerName,
        color: normalizeHexColor(agent.color),
        role: agent.role,
        roles: agent.roles,
        pos: agent.pos,
        commands: [],
      }),
    )
  }, [commandGroups, orderedAgents])

  const filteredCommandGroups = useMemo(
    () => filterCommandGroups(effectiveGroups, activePrefix, paletteQuery, paletteAgentKey),
    [effectiveGroups, activePrefix, paletteQuery, paletteAgentKey],
  )

  const flatCommands = useMemo(
    () => flattenCommandGroups(filteredCommandGroups),
    [filteredCommandGroups],
  )
  const safePaletteIndex =
    flatCommands.length > 0 ? Math.min(Math.max(0, paletteIndex), flatCommands.length - 1) : 0

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPaletteOpen(false)
        setProjectMenuOpen(false)
        setThresholdOpen(false)
        setThresholdError('')
      }
    }
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (paletteOpen) {
          setPaletteOpen(false)
        }
        if (projectMenuOpen) {
          setProjectMenuOpen(false)
          projectTriggerRef.current?.focus()
        }
        if (thresholdOpen) {
          setThresholdOpen(false)
          setThresholdError('')
          thresholdTriggerRef.current?.focus()
        }
      }
    }
    window.addEventListener('mousedown', onOutside)
    window.addEventListener('keydown', onGlobalKey)
    return () => {
      window.removeEventListener('mousedown', onOutside)
      window.removeEventListener('keydown', onGlobalKey)
    }
  }, [paletteOpen, projectMenuOpen, thresholdOpen])

  useLayoutEffect(() => {
    if (!paletteOpen) return
    const updateHeight = () => {
      const el = wrapRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const above = rect.top - 64
      const below = window.innerHeight - rect.bottom - 42
      const flip = above < 150 && below > above
      setPaletteBelow(flip)
      setPaletteMaxHeight(Math.max(96, Math.min(320, Math.floor(flip ? below : above))))
    }
    updateHeight()
    window.addEventListener('resize', updateHeight)
    window.addEventListener('scroll', updateHeight, true)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateHeight) : null
    if (observer && wrapRef.current) observer.observe(wrapRef.current)
    return () => {
      window.removeEventListener('resize', updateHeight)
      window.removeEventListener('scroll', updateHeight, true)
      observer?.disconnect()
    }
  }, [paletteOpen, mode, prompt, state.agents.length])

  useLayoutEffect(() => {
    if (!thresholdOpen) return
    const updatePos = () => {
      const el = thresholdWrapRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const spaceBelow = window.innerHeight - rect.bottom
      const spaceAbove = rect.top
      setThresholdFlipUp(spaceBelow < 84 && spaceAbove > spaceBelow)
      setThresholdAlignLeft(rect.right < 224)
    }
    updatePos()
    thresholdInputRef.current?.focus()
    thresholdInputRef.current?.select()
    window.addEventListener('resize', updatePos)
    return () => {
      window.removeEventListener('resize', updatePos)
    }
  }, [thresholdOpen])

  useLayoutEffect(() => {
    if (!projectMenuOpen) return
    const updatePos = () => {
      const el = projectTriggerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setProjMaxHeight(Math.max(120, Math.min(340, Math.floor(rect.top - 52))))
      setProjAlignLeft(rect.right < 252)
    }
    updatePos()
    window.addEventListener('resize', updatePos)
    return () => {
      window.removeEventListener('resize', updatePos)
    }
  }, [projectMenuOpen])

  function openPalette(
    prefix: string,
    preselectAgent: string | null = null,
    query = '',
    caret?: number,
  ) {
    setProjectMenuOpen(false)
    setThresholdOpen(false)
    caretRef.current = caret
    setActivePrefix(prefix)
    setPaletteAgentKey(preselectAgent)
    setPaletteQuery(query)
    setPaletteIndex(0)
    setPaletteOpen(true)
  }

  function handleToggleProjectMenu() {
    setPaletteOpen(false)
    setThresholdOpen(false)
    setProjectMenuOpen((prev) => !prev)
  }

  function handleChooseProject(projectId: string) {
    setProjectMenuOpen(false)
    if (onSelectProject) {
      onSelectProject(projectId)
    } else {
      selectProject(projectId)
    }
  }

  async function handleAddFolder() {
    setProjectMenuOpen(false)
    await addProject()
  }

  async function handleToggleExecutionMode(next: ExecutionMode) {
    if (next === executionMode) return
    try {
      await setExecutionMode(next)
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  function handleSwitchMode(nextMode: PromptInputMode) {
    if (nextMode === mode) return
    setPaletteOpen(false)
    setPaletteAgentKey(null)
    setPaletteQuery('')
    setPaletteIndex(0)
    setFocusedAgentKey(null)
    caretRef.current = undefined
    updateDraft({ mode: nextMode })
  }

  async function handleSaveThreshold(rawVal: string) {
    const trimmed = rawVal.trim()
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      setThresholdError('Enter 0–95%.')
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 95) {
      setThresholdError('Enter 0–95%.')
      return
    }
    const nextVal = Math.round(parsed)
    setThresholdError('')
    setThresholdInput(String(nextVal))
    setThresholdOpen(false)
    try {
      await setQuotaThreshold(nextVal)
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  function handleCommonChange(value: string, caret?: number) {
    promptRef.current = value
    updateDraft({ prompt: value })
    caretRef.current = caret
    const safeCaret = typeof caret === 'number' ? caret : value.length
    const match = getTriggerBeforeCaret(value, safeCaret)
    if (match) {
      setProjectMenuOpen(false)
      setThresholdOpen(false)
      setActivePrefix(match[1])
      setPaletteAgentKey(accountMention(value, orderedAgents)?.agent.agentKey ?? null)
      setPaletteQuery(match[2] || '')
      setPaletteIndex(0)
      setPaletteOpen(true)
    } else if (paletteOpen) {
      setPaletteOpen(false)
      setPaletteAgentKey(null)
      setPaletteQuery('')
    }
  }

  function handleSelectAgentScope(agentKey: string) {
    setPaletteAgentKey(agentKey)
    setPaletteIndex(0)
  }

  function handlePickCommand(agentKey: string, item: CommandItem) {
    const group = effectiveGroups.find((g) => g.agentKey === agentKey)
    const agent = orderedAgents.find((a) => a.agentKey === agentKey)
    const provider = agent?.provider || group?.provider
    const token = formatCommandToken(provider, item)

    if (mode === 'individual') {
      if (!targetList.some(a => a.agentKey === agentKey)) {
        setPaletteOpen(false)
        return
      }
      const targetKey = agentKey
      const current = promptsByAgentRef.current[targetKey] || ''
      const replaced = replaceTriggerToken(current, token, caretRef.current)
      const nextMap = { ...promptsByAgentRef.current, [targetKey]: replaced.text }
      promptsByAgentRef.current = nextMap
      updateDraft({
        promptsByAgent: nextMap,
        slashCommand: item.prefix === '/' ? token : activeDraft.slashCommand,
      })
      caretRef.current = replaced.caret
      pendingCaret.current = { ...replaced, key: targetKey }
    } else {
      const current = promptRef.current
      const safeCaret =
        typeof caretRef.current === 'number' &&
        caretRef.current >= 0 &&
        caretRef.current <= current.length
          ? caretRef.current
          : current.length
      const before = current.slice(0, safeCaret)
      const triggerMatch = before.match(/(^|\s)([/@$#][^\s]*)$/)
      const beforeTrigger = triggerMatch
        ? before.slice(0, before.length - triggerMatch[2].length)
        : before
      const insertText = beforeTrigger.trim() ? token : `@${agentKey} ${token}`
      const replaced = replaceTriggerToken(current, insertText, caretRef.current)
      promptRef.current = replaced.text
      updateDraft({
        prompt: replaced.text,
        slashCommand: item.prefix === '/' ? token : activeDraft.slashCommand,
      })
      caretRef.current = replaced.caret
      pendingCaret.current = replaced
    }

    setPaletteOpen(false)
    setPaletteAgentKey(null)
    setPaletteQuery('')
  }

  async function handleSend() {
    if (sendLock.current || selectionLock.current) return
    const targetProjectId = project?.id || NO_PROJECT_ID
    const currentPrompt = promptRef.current
    const route = mode === 'common' ? accountMention(currentPrompt, orderedAgents) : null
    const targets = route ? [route.agent] : targetList
    const targetKeys = targets.map((a) => a.agentKey)
    if (!targets.length) {
      notify('Sign in to an agent in Agent Health first.')
      return
    }

    if (mode === 'common' && !(route?.prompt ?? currentPrompt).trim()) {
      textareaRef.current?.focus()
      return
    }

    const currentMap = promptsByAgentRef.current
    const cleanedMap = Object.fromEntries(
      targetKeys
        .map((key) => [key, currentMap[key] || ''])
        .filter(([, text]) => text.trim().length > 0),
    )

    if (mode === 'individual' && Object.keys(cleanedMap).length === 0) {
      notify('Enter at least one agent prompt.')
      return
    }

    const unavailable = targets.find(a => (mode === 'common' || cleanedMap[a.agentKey]) && !canRun(a))
    if (unavailable) {
      notify(`Sign in to ${unavailable.label || unavailable.agentKey} in Agent Health or select a different agent.`)
      return
    }
    const sentDraftKey = resolvedDraftKey
    const sentMode = mode
    const sentPrompt = currentPrompt

    sendLock.current = true
    setSending(true)
    setLaunchPulse((count) => count + 1)
    try {
      const result = await ipcCall<{ chatId?: string; id?: string }>('sendPrompt', {
        projectId: targetProjectId,
        chatId,
        mode: sentMode,
        executionMode,
        quotaThreshold,
        prompt: sentMode === 'common' ? route?.prompt ?? sentPrompt : undefined,
        promptsByAgent: sentMode === 'individual' ? cleanedMap : undefined,
        targetAgents: sentMode === 'individual' ? Object.keys(cleanedMap) : targetKeys,
        restrictToTargets: Boolean(route),
        access: project?.access || 'turbo',
      })
      if (mountedRef.current && draftKeyRef.current === sentDraftKey) {
        const remaining = { ...promptsByAgentRef.current }
        let common = promptRef.current
        if (sentMode === 'common' && common === sentPrompt) common = ''
        if (sentMode === 'individual') {
          for (const [key, value] of Object.entries(cleanedMap)) {
            if (remaining[key] === value) delete remaining[key]
          }
        }
        if (!common && !Object.values(remaining).some(Boolean)) resetDraft()
        else updateDraft({ prompt: common, promptsByAgent: remaining, slashCommand: undefined })
      }
      if (mountedRef.current) {
        setPaletteOpen(false)
        setProjectMenuOpen(false)
        setThresholdOpen(false)
        setThresholdError('')
        if (draftKeyRef.current === sentDraftKey) {
          onSubmitted?.()
        }
      }
      await refreshState()
      const nextChatId = result?.chatId || result?.id || chatId
      if (mountedRef.current && nextChatId && onChatCreated) {
        onChatCreated(targetProjectId, nextChatId)
      }
    } catch (err) {
      notify(getErrorMessage(err))
    } finally {
      sendLock.current = false
      if (mountedRef.current) {
        setSending(false)
      }
    }
  }

  function handlePaletteNavigation(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!paletteOpen) return false
    const total = flatCommands.length
    if (e.key === 'Escape') {
      e.preventDefault()
      if (paletteAgentKey && mode === 'common') {
        setPaletteAgentKey(null)
        setPaletteIndex(0)
      } else {
        setPaletteOpen(false)
      }
      return true
    }
    if (e.key === 'ArrowDown' && total > 0) {
      e.preventDefault()
      setPaletteIndex((i) => (Math.min(i, total - 1) + 1) % total)
      return true
    }
    if (e.key === 'ArrowUp' && total > 0) {
      e.preventDefault()
      setPaletteIndex((i) => (Math.min(i, total - 1) - 1 + total) % total)
      return true
    }
    if (
      (e.key === 'Enter' || e.key === 'Tab') &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing
    ) {
      const picked = flatCommands[safePaletteIndex] || flatCommands[0]
      if (picked) {
        e.preventDefault()
        handlePickCommand(picked.agentKey, picked.item)
        return true
      }
    }
    return false
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (handlePaletteNavigation(e)) return
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="u-searchbox-wrap" ref={wrapRef}>
      {paletteOpen && (
        <CommandPalette
          groups={effectiveGroups}
          selectedAgentKey={paletteAgentKey}
          activePrefix={activePrefix}
          query={paletteQuery}
          activeIndex={safePaletteIndex}
          maxHeight={paletteMaxHeight}
          below={paletteBelow}
          scoped={mode === 'individual' || Boolean(mention)}
          onHoverIndex={setPaletteIndex}
          onSelectAgent={handleSelectAgentScope}
          onBack={() => {
            setPaletteAgentKey(null)
            setPaletteIndex(0)
          }}
          onPickCommand={handlePickCommand}
        />
      )}

      <div className="u-searchbox">
        <div className="u-searchbox-top">
          <div className="u-prompt-toggle" role="tablist" aria-label="Prompt mode" data-mode={mode}>
            <span className="u-toggle-thumb" aria-hidden="true" />
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'common'}
              className={`u-toggle-btn ${mode === 'common' ? 'active' : ''}`}
              onClick={() => handleSwitchMode('common')}
            >
              Common
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'individual'}
              className={`u-toggle-btn ${mode === 'individual' ? 'active' : ''}`}
              onClick={() => handleSwitchMode('individual')}
            >
              Per-Agent
            </button>
          </div>

          <div className="u-exec-controls">
            <div className="u-exec-pill" role="group" aria-label="Execution mode">
              <button
                type="button"
                className={`u-exec-btn ${executionMode === 'one_go' ? 'active' : ''}`}
                aria-pressed={executionMode === 'one_go'}
                onClick={() => handleToggleExecutionMode('one_go')}
              >
                One Go
              </button>
              <button
                type="button"
                className={`u-exec-btn ${executionMode === 'parallel' ? 'active' : ''}`}
                aria-pressed={executionMode === 'parallel'}
                onClick={() => handleToggleExecutionMode('parallel')}
              >
                Parallel
              </button>
            </div>

            {executionMode === 'one_go' && (
              <div className="u-threshold-wrap" ref={thresholdWrapRef}>
                <button
                  ref={thresholdTriggerRef}
                  type="button"
                  className="u-threshold-btn"
                  title="Handoff threshold"
                  aria-expanded={thresholdOpen}
                  onClick={() => {
                    setPaletteOpen(false)
                    setProjectMenuOpen(false)
                    setThresholdInput(String(quotaThreshold))
                    setThresholdError('')
                    setThresholdOpen((prev) => !prev)
                  }}
                >
                  {quotaThreshold}%
                </button>
                {thresholdOpen && (
                  <form
                    className={`u-threshold-pop ${thresholdFlipUp ? 'is-up' : ''} ${thresholdAlignLeft ? 'is-left' : ''}`}
                    noValidate
                    onSubmit={(e) => {
                      e.preventDefault()
                      handleSaveThreshold(thresholdInput)
                    }}
                  >
                    <label htmlFor="u-threshold-input">Handoff %</label>
                    <input
                      ref={thresholdInputRef}
                      id="u-threshold-input"
                      type="number"
                      min={0}
                      max={95}
                      value={thresholdInput}
                      aria-invalid={Boolean(thresholdError)}
                      onChange={(e) => {
                        setThresholdInput(e.target.value)
                        if (thresholdError) setThresholdError('')
                      }}
                    />
                    <button type="submit" className="u-btn u-btn-primary u-threshold-save">
                      Set
                    </button>
                    {thresholdError && <span className="u-threshold-error">{thresholdError}</span>}
                  </form>
                )}
              </div>
            )}

            {onCollapse && (
              <button
                type="button"
                className="u-collapse-btn"
                title="Collapse"
                aria-label="Collapse composer"
                onClick={onCollapse}
              >
                <ChevronDown size={14} />
              </button>
            )}
          </div>
        </div>

        {mode === 'common' ? (
          <textarea
            ref={textareaRef}
            className="u-common-input"
            aria-label="Prompt"
            rows={2}
            value={prompt}
            placeholder={placeholder || 'Describe a task… (/, @, $, #)'}
            onFocus={(e) => {
              caretRef.current = e.currentTarget.selectionStart ?? e.currentTarget.value.length
            }}
            onClick={(e) => {
              const caret = e.currentTarget.selectionStart ?? e.currentTarget.value.length
              caretRef.current = caret
              const match = getTriggerBeforeCaret(e.currentTarget.value, caret)
              if (match) {
                setProjectMenuOpen(false)
                setThresholdOpen(false)
                setActivePrefix(match[1])
                setPaletteAgentKey(mention?.agent.agentKey ?? null)
                setPaletteQuery(match[2] || '')
                setPaletteIndex(0)
                setPaletteOpen(true)
              } else if (paletteOpen) {
                setPaletteOpen(false)
                setPaletteAgentKey(null)
                setPaletteQuery('')
              }
            }}
            onKeyUp={(e) => {
              caretRef.current = e.currentTarget.selectionStart ?? e.currentTarget.value.length
            }}
            onSelect={(e) => {
              caretRef.current = e.currentTarget.selectionStart ?? e.currentTarget.value.length
            }}
            onChange={(e) => handleCommonChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
            onKeyDown={handleKeyDown}
          />
        ) : !targetList.length ? (
          <div className="u-agent-empty">Select an agent below to draft a task.</div>
        ) : (
          <PerAgentInputs
            agents={targetList}
            values={promptsByAgent}
            onChange={(agentKey, value) => {
              const nextMap = { ...promptsByAgentRef.current, [agentKey]: value }
              promptsByAgentRef.current = nextMap
              updateDraft({ promptsByAgent: nextMap })
            }}
            onFocusAgent={(agentKey, caret) => {
              setFocusedAgentKey(agentKey)
              if (typeof caret === 'number') caretRef.current = caret
              if (paletteOpen && paletteAgentKey && paletteAgentKey !== agentKey) {
                setPaletteOpen(false)
                setPaletteQuery('')
              }
            }}
            onCaretChange={(agentKey, caret) => {
              if (focusedAgentKey === agentKey || !focusedAgentKey) {
                caretRef.current = caret
              }
            }}
            onRegisterInput={(agentKey, el) => {
              perAgentRefs.current[agentKey] = el
            }}
            onTriggerPalette={(agentKey, prefix, query, caret) =>
              openPalette(prefix, agentKey, query || '', caret)
            }
            onClearPalette={(agentKey) => {
              if (paletteOpen && paletteAgentKey === agentKey) {
                setPaletteOpen(false)
                setPaletteQuery('')
              }
            }}
            onPaletteKeyDown={handlePaletteNavigation}
            onSubmit={handleSend}
          />
        )}

        <div className="u-searchbox-foot">
          {executionMode === 'parallel' && !mention && connectedAgents.some(
            agent => !targetList.some(target => target.agentKey === agent.agentKey) ||
              (mode === 'individual' && !promptsByAgent[agent.agentKey]?.trim()),
          ) && (
            <span className="u-agent-scope">
              Parallel can hand a task to another connected account if quota runs low.
            </span>
          )}
          {orderedAgents.length > 0 && (
            <div className="u-agent-chips">
              {mention && <span className="u-agent-scope">To {mention.agent.label} only</span>}
              {automatic && <span className="u-agent-scope">{connectedAgents.length ? 'Auto' : 'Sign in to send'}</span>}
              {orderedAgents.map((agent, idx) => {
                const meta = resolveProvider(agent.provider)
                const color = normalizeHexColor(agent.color, meta.color)
                const active = mention ? mention.agent.agentKey === agent.agentKey :
                  project?.selectedAgents?.includes(agent.agentKey) || false
                const autoTarget = automatic && canRun(agent)
                const posNum =
                  typeof agent.pos === 'number' && Number.isFinite(agent.pos) ? agent.pos : idx + 1
                return (
                  <button
                    key={agent.agentKey}
                    type="button"
                    className={`u-agent-chip ${active ? 'selected' : ''} ${autoTarget ? 'auto' : ''}`}
                    aria-pressed={active}
                    disabled={selecting || sending || !!mention}
                    title={mention ? 'Remove the leading @mention to select agents' :
                      !canRun(agent) ? 'Sign in to this agent to send' :
                      autoTarget ? 'Automatically included. Click to select only this agent.' : agent.label}
                    style={
                      {
                        '--agent-accent': color,
                        '--agent-glow': hexToRgba(color, active ? 0.34 : 0.24),
                        ...(active
                          ? {
                              borderColor: hexToRgba(color, 0.58),
                              background: hexToRgba(color, 0.14),
                            }
                          : undefined),
                      } as CSSProperties
                    }
                    onClick={async () => {
                      if (selectionLock.current) return
                      selectionLock.current = true
                      setSelecting(true)
                      setPaletteOpen(false)
                      try {
                        await toggleAgent(agent.agentKey)
                      } finally {
                        selectionLock.current = false
                        if (mountedRef.current) setSelecting(false)
                      }
                    }}
                  >
                    <span className="u-agent-chip-pos" style={{ color }}>
                      #{posNum}
                    </span>
                    <Logo provider={agent.provider} size={13} color={color} />
                    <span className="u-clip" style={{ maxWidth: 148 }}>
                      {agent.label || meta.shortName}
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          <div className="u-searchbox-bar">
            <div className="u-prefix-hints" role="group" aria-label="Command triggers">
              {PREFIX_KEYS.map((prefix) => {
                const active = paletteOpen && activePrefix === prefix
                return (
                  <button
                    key={prefix}
                    type="button"
                    className={`u-prefix-btn ${active ? 'active' : ''}`}
                    title={`Open ${prefix} menu`}
                    aria-label={`Open ${prefix} menu`}
                    aria-pressed={active}
                    disabled={mode === 'individual' && !focusedTarget}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      if (active) {
                        setPaletteOpen(false)
                      } else {
                        const targetScope =
                          mode === 'individual'
                            ? focusedTarget?.agentKey ?? null
                            : mention?.agent.agentKey ?? null
                        openPalette(prefix, targetScope, '', caretRef.current)
                      }
                    }}
                  >
                    {prefix}
                  </button>
                )
              })}
            </div>

            <div className="u-searchbox-bar-right">
              <div className="u-proj-picker">
                <button
                  ref={projectTriggerRef}
                  type="button"
                  className={`u-proj-trigger ${projectMenuOpen ? 'open' : ''} ${
                    usingNoProject ? 'is-history' : 'is-folder'
                  }`}
                  aria-haspopup="listbox"
                  aria-expanded={projectMenuOpen}
                  aria-label="Project selector"
                  title={usingNoProject ? 'No Project' : project?.path || activeProjectLabel}
                  onClick={handleToggleProjectMenu}
                >
                  {usingNoProject ? (
                    <History size={13} className="u-proj-trigger-icon" />
                  ) : (
                    <Folder size={13} className="u-proj-trigger-icon" />
                  )}
                  <span className="u-clip u-proj-trigger-label">{activeProjectLabel}</span>
                  <ChevronDown size={13} className="u-proj-trigger-chevron" />
                </button>

                {projectMenuOpen && (
                  <div
                    className={`u-proj-popover ${projAlignLeft ? 'is-left' : ''}`}
                    role="listbox"
                    aria-label="Select project"
                    style={projMaxHeight ? { maxHeight: projMaxHeight } : undefined}
                  >
                    <button
                      type="button"
                      role="option"
                      aria-selected={activeProjectId === NO_PROJECT_ID}
                      className={`u-proj-option ${activeProjectId === NO_PROJECT_ID ? 'active' : ''}`}
                      onClick={() => handleChooseProject(NO_PROJECT_ID)}
                    >
                      <History size={14} className="u-proj-option-icon is-history" />
                      <span className="u-proj-option-main">
                        <span className="u-proj-option-name">No Project</span>
                        <span className="u-proj-option-sub">History only</span>
                      </span>
                      {activeProjectId === NO_PROJECT_ID && (
                        <Check size={13} className="u-proj-option-check" />
                      )}
                    </button>

                    {realProjects.length > 0 && <div className="u-proj-divider" />}

                    {realProjects.length > 0 && (
                      <div className="u-proj-list">
                        {realProjects.map((item, idx) => {
                          const selected = activeProjectId === item.id
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="option"
                              aria-selected={selected}
                              title={item.path || item.name}
                              className={`u-proj-option ${selected ? 'active' : ''}`}
                              style={{ '--stagger-i': Math.min(idx, 8) } as CSSProperties}
                              onClick={() => handleChooseProject(item.id)}
                            >
                              <Folder size={14} className="u-proj-option-icon" />
                              <span className="u-proj-option-name u-clip">{item.name}</span>
                              {selected && <Check size={13} className="u-proj-option-check" />}
                            </button>
                          )
                        })}
                      </div>
                    )}

                    <div className="u-proj-divider" />

                    <button
                      type="button"
                      className="u-proj-option u-proj-add"
                      onClick={handleAddFolder}
                    >
                      <FolderPlus size={14} className="u-proj-option-icon" />
                      <span className="u-proj-option-name">Add Folder…</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                key={launchPulse > 0 ? `send-${launchPulse}` : 'send-idle'}
                type="button"
                className={`u-send-btn ${canSend ? 'is-ready' : ''} ${launchPulse > 0 ? 'is-launched' : ''}`}
                disabled={sending || selecting || !canSend}
                aria-label="Send prompt"
                onClick={handleSend}
              >
                {sending ? (
                  <RotateCw size={16} className="u-spin" />
                ) : (
                  <ArrowUp size={17} strokeWidth={2.3} className="u-send-icon" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
