import { useCallback, useEffect, useRef, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import heroVideo from '../../Video/uranium-hero.webm?url'
import { ipcCall, ipcListen, ipcOnEvent } from '../Common/ipc'
import { getErrorMessage } from '../Common/format'
import { DEFAULT_ROLES } from '../Common/providers'
import { WorkspaceContext } from '../Common/workspace'
import {
  DEFAULT_EXECUTION_MODE,
  DEFAULT_QUOTA_THRESHOLD,
  type ActiveRoute,
  type AgentCommandGroup,
  type AgentEvent,
  type AgentRecord,
  type AppState,
  type ChatDraft,
  type ChatSummary,
  type ExecutionMode,
  type ProjectRecord,
} from '../Common/types'
import { Header } from '../Header/Header'
import { Sidebar } from '../Sidebar/Sidebar'
import { InstructionsModal } from '../Sidebar/InstructionsModal'
import { Footer } from '../Footer/Footer'
import { OnboardingView } from '../Onboarding/OnboardingView'
import { AgentHealthView } from '../AgentHealth/AgentHealthView'
import { AgentHealthStrip } from '../AgentHealth/AgentHealthStrip'
import { AddAgentModal } from '../AgentHealth/AddAgentModal'
import { EditAgentModal } from '../AgentHealth/EditAgentModal'
import { RoleManagerModal } from '../AgentHealth/RoleManagerModal'
import { TaskMdModal } from '../AgentHealth/TaskMdModal'
import { SearchBox } from '../SearchBox/SearchBox'
import { ChatView } from '../ChatView/ChatView'
import { DeleteChatModal, RenameChatModal } from './ChatModals'
import './app.css'

const NO_PROJECT_ID = 'no-project'
const AGENTS_HIDDEN_KEY = 'uranium.agentsHidden'
const DRAFTS_KEY = 'uranium.chatDrafts'
const EXEC_MODE_KEY = 'uranium.executionMode'
const THRESHOLD_KEY = 'uranium.quotaThreshold'
const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000
const MAX_DRAFT_CHARS = 32768
const MAX_DRAFT_ENTRIES = 50
const DRAFT_PRUNE_GRACE_MS = 15000

function clampDraftText(text: string): string {
  return text.length > MAX_DRAFT_CHARS ? text.slice(0, MAX_DRAFT_CHARS) : text
}

function isSafeKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key !== '__proto__' &&
    key !== 'constructor' &&
    key !== 'prototype'
  )
}

function emptyDraft(): ChatDraft {
  return { mode: 'common', prompt: '', promptsByAgent: {} }
}

function sanitizeDraft(raw: unknown, now = Date.now()): ChatDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : now
  if (now - updatedAt > DRAFT_TTL_MS) return null
  const mode = record.mode === 'individual' ? 'individual' : 'common'
  const prompt = typeof record.prompt === 'string' ? clampDraftText(record.prompt) : ''
  const promptsByAgent: Record<string, string> = {}
  if (
    record.promptsByAgent &&
    typeof record.promptsByAgent === 'object' &&
    !Array.isArray(record.promptsByAgent)
  ) {
    for (const [k, v] of Object.entries(record.promptsByAgent as Record<string, unknown>)) {
      if (isSafeKey(k) && typeof v === 'string') promptsByAgent[k] = clampDraftText(v)
    }
  }
  const draft: ChatDraft = { mode, prompt, promptsByAgent, updatedAt }
  if (Array.isArray(record.targetAgents)) {
    draft.targetAgents = record.targetAgents.filter((item): item is string => typeof item === 'string')
  }
  if (typeof record.slashCommand === 'string') {
    draft.slashCommand = record.slashCommand.slice(0, 256)
  }
  return draft
}

function readAgentsHidden(): boolean {
  try {
    return window.localStorage.getItem(AGENTS_HIDDEN_KEY) === 'true'
  } catch {
    return false
  }
}

function readStoredDrafts(): Record<string, ChatDraft> {
  try {
    const raw = window.localStorage.getItem(DRAFTS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const now = Date.now()
    const entries: Array<[string, ChatDraft]> = []
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isSafeKey(key)) continue
      const clean = sanitizeDraft(value, now)
      if (clean) entries.push([key, clean])
    }
    entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
    const out: Record<string, ChatDraft> = {}
    for (const [key, value] of entries.slice(0, MAX_DRAFT_ENTRIES)) {
      out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

function writeStoredDrafts(next: Record<string, ChatDraft>) {
  const entries = Object.entries(next)
    .filter(([key]) => isSafeKey(key))
    .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
    .slice(0, MAX_DRAFT_ENTRIES)
  const capped = Object.fromEntries(entries)
  try {
    if (entries.length === 0) window.localStorage.removeItem(DRAFTS_KEY)
    else window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(capped))
    return
  } catch {
  }
  try {
    let limit = Math.min(entries.length, 20)
    while (limit >= 0) {
      const pruned = Object.fromEntries(entries.slice(0, limit))
      try {
        if (limit === 0) window.localStorage.removeItem(DRAFTS_KEY)
        else window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(pruned))
        return
      } catch {
        limit = limit === 0 ? -1 : Math.floor(limit / 2)
      }
    }
  } catch {
  }
}

function readExecutionMode(): ExecutionMode {
  try {
    const val = window.localStorage.getItem(EXEC_MODE_KEY)
    return val === 'parallel' ? 'parallel' : DEFAULT_EXECUTION_MODE
  } catch {
    return DEFAULT_EXECUTION_MODE
  }
}

function readQuotaThreshold(): number {
  try {
    const raw = window.localStorage.getItem(THRESHOLD_KEY)
    if (raw === null || !raw.trim()) return DEFAULT_QUOTA_THRESHOLD
    const val = Number(raw)
    return Number.isFinite(val) && val >= 0 && val <= 95 ? Math.round(val) : DEFAULT_QUOTA_THRESHOLD
  } catch {
    return DEFAULT_QUOTA_THRESHOLD
  }
}

function isNoProject(proj: ProjectRecord): boolean {
  return proj.id === NO_PROJECT_ID || Boolean(proj.isNoProject)
}

export function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [startupError, setStartupError] = useState('')
  const [commandGroups, setCommandGroups] = useState<AgentCommandGroup[]>([])
  const [route, setRoute] = useState<ActiveRoute>('workspace')
  const [activeProjectId, setActiveProjectId] = useState('')
  const [activeChatId, setActiveChatId] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [agentsHidden, setAgentsHidden] = useState<boolean>(readAgentsHidden)
  const [drafts, setDrafts] = useState<Record<string, ChatDraft>>(readStoredDrafts)
  const [executionMode, setExecutionModeState] = useState<ExecutionMode>(readExecutionMode)
  const [quotaThreshold, setQuotaThresholdState] = useState<number>(readQuotaThreshold)
  const [liveByAgent, setLiveByAgent] = useState<Record<string, AgentEvent>>({})
  const [renameTarget, setRenameTarget] = useState<ChatSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ChatSummary | null>(null)
  const [taskTarget, setTaskTarget] = useState<AgentRecord | null>(null)
  const [editTarget, setEditTarget] = useState<AgentRecord | null>(null)
  const [roleManagerOpen, setRoleManagerOpen] = useState(false)
  const [localRoles, setLocalRoles] = useState<string[] | null>(null)
  const [addAgentOpen, setAddAgentOpen] = useState(false)
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  const [toast, setToast] = useState('')
  const initializedRoute = useRef(false)
  const prevOnboarded = useRef<boolean | null>(null)
  const activeChatIdRef = useRef(activeChatId)
  activeChatIdRef.current = activeChatId
  const toastTimer = useRef(0)
  const refreshSeqRef = useRef(0)
  const appliedRefreshSeqRef = useRef(0)
  const modeWriteGenRef = useRef(0)
  const thresholdWriteGenRef = useRef(0)
  const pendingModeWritesRef = useRef(0)
  const pendingThresholdWritesRef = useRef(0)
  const lastServerSettingsRef = useRef<{ executionMode: ExecutionMode; quotaThreshold: number }>({
    executionMode,
    quotaThreshold,
  })

  useEffect(() => {
    return () => {
      window.clearTimeout(toastTimer.current)
    }
  }, [])

  const toggleAgentsHidden = useCallback(() => {
    setAgentsHidden((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(AGENTS_HIDDEN_KEY, next ? 'true' : 'false')
      } catch {
        return next
      }
      return next
    })
  }, [])

  const getDraft = useCallback(
    (draftKey: string): ChatDraft => {
      if (!isSafeKey(draftKey) || !Object.prototype.hasOwnProperty.call(drafts, draftKey)) {
        return emptyDraft()
      }
      return drafts[draftKey] || emptyDraft()
    },
    [drafts],
  )

  const setDraft = useCallback((draftKey: string, patch: Partial<ChatDraft>) => {
    if (!isSafeKey(draftKey)) return
    setDrafts((prev) => {
      const current = Object.prototype.hasOwnProperty.call(prev, draftKey)
        ? prev[draftKey] || emptyDraft()
        : emptyDraft()
      const rawPromptsByAgent = patch.promptsByAgent ?? current.promptsByAgent
      const promptsByAgent: Record<string, string> = {}
      if (rawPromptsByAgent && typeof rawPromptsByAgent === 'object' && !Array.isArray(rawPromptsByAgent)) {
        for (const [k, v] of Object.entries(rawPromptsByAgent)) {
          if (isSafeKey(k) && typeof v === 'string') promptsByAgent[k] = clampDraftText(v)
        }
      }
      const nextEntry: ChatDraft = {
        ...current,
        ...patch,
        prompt: typeof (patch.prompt ?? current.prompt) === 'string'
          ? clampDraftText(patch.prompt ?? current.prompt)
          : '',
        promptsByAgent,
        updatedAt: Date.now(),
      }
      const next = { ...prev, [draftKey]: nextEntry }
      writeStoredDrafts(next)
      return next
    })
  }, [])

  const clearDraft = useCallback((draftKey: string) => {
    if (!isSafeKey(draftKey)) return
    setDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, draftKey)) return prev
      const next = { ...prev }
      delete next[draftKey]
      writeStoredDrafts(next)
      return next
    })
  }, [])

  const notify = useCallback((message: string) => {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(''), 4200)
  }, [])

  const setExecutionMode = useCallback(
    async (mode: ExecutionMode) => {
      const gen = ++modeWriteGenRef.current
      pendingModeWritesRef.current += 1
      setExecutionModeState(mode)
      try {
        window.localStorage.setItem(EXEC_MODE_KEY, mode)
      } catch {
      }
      try {
        await ipcCall('saveWorkspaceSettings', { executionMode: mode })
        if (gen === modeWriteGenRef.current) {
          lastServerSettingsRef.current.executionMode = mode
        }
      } catch (err) {
        if (gen === modeWriteGenRef.current) {
          const fallback = lastServerSettingsRef.current.executionMode
          setExecutionModeState(fallback)
          try {
            window.localStorage.setItem(EXEC_MODE_KEY, fallback)
          } catch {
          }
        }
        notify(getErrorMessage(err))
      } finally {
        pendingModeWritesRef.current = Math.max(0, pendingModeWritesRef.current - 1)
      }
    },
    [notify],
  )

  const setQuotaThreshold = useCallback(
    async (thresholdPct: number) => {
      if (!Number.isFinite(thresholdPct)) return
      const clamped = Math.max(0, Math.min(95, Math.round(thresholdPct)))
      const gen = ++thresholdWriteGenRef.current
      pendingThresholdWritesRef.current += 1
      setQuotaThresholdState(clamped)
      try {
        window.localStorage.setItem(THRESHOLD_KEY, String(clamped))
      } catch {
      }
      try {
        await ipcCall('saveWorkspaceSettings', { quotaThreshold: clamped })
        if (gen === thresholdWriteGenRef.current) {
          lastServerSettingsRef.current.quotaThreshold = clamped
        }
      } catch (err) {
        if (gen === thresholdWriteGenRef.current) {
          const fallback = lastServerSettingsRef.current.quotaThreshold
          setQuotaThresholdState(fallback)
          try {
            window.localStorage.setItem(THRESHOLD_KEY, String(fallback))
          } catch {
          }
        }
        notify(getErrorMessage(err))
      } finally {
        pendingThresholdWritesRef.current = Math.max(0, pendingThresholdWritesRef.current - 1)
      }
    },
    [notify],
  )

  const loadCommands = useCallback(async (seq?: number) => {
    try {
      const groups = await ipcCall<AgentCommandGroup[]>('commands')
      if (seq !== undefined && seq < appliedRefreshSeqRef.current) return
      if (Array.isArray(groups)) setCommandGroups(groups)
    } catch {
      if (seq !== undefined && seq < appliedRefreshSeqRef.current) return
      setCommandGroups([])
    }
  }, [])

  const refreshState = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    const capturedModeGen = modeWriteGenRef.current
    const capturedThresholdGen = thresholdWriteGenRef.current
    try {
      const next = await ipcCall<AppState>('view')
      if (seq < appliedRefreshSeqRef.current) return
      appliedRefreshSeqRef.current = seq
      setStartupError('')
      setState(next)
      const incomingMode = next.workspaceSettings?.executionMode ?? next.executionMode
      if (incomingMode === 'one_go' || incomingMode === 'parallel') {
        lastServerSettingsRef.current.executionMode = incomingMode
        if (pendingModeWritesRef.current === 0 && capturedModeGen === modeWriteGenRef.current) {
          setExecutionModeState(incomingMode)
          try {
            window.localStorage.setItem(EXEC_MODE_KEY, incomingMode)
          } catch {
          }
        }
      }
      const incomingThreshold = next.workspaceSettings?.quotaThreshold ?? next.quotaThreshold
      if (typeof incomingThreshold === 'number' && Number.isFinite(incomingThreshold)) {
        const clamped = Math.max(0, Math.min(95, Math.round(incomingThreshold)))
        lastServerSettingsRef.current.quotaThreshold = clamped
        if (
          pendingThresholdWritesRef.current === 0 &&
          capturedThresholdGen === thresholdWriteGenRef.current
        ) {
          setQuotaThresholdState(clamped)
          try {
            window.localStorage.setItem(THRESHOLD_KEY, String(clamped))
          } catch {
          }
        }
      }
      if (next.roles !== undefined) setLocalRoles(null)
      const isOnboarded = Boolean(next.profile?.onboarded)
      const didResetUser = prevOnboarded.current === true && !isOnboarded
      if (!initializedRoute.current) {
        initializedRoute.current = true
        if (!isOnboarded) setRoute('onboarding')
      } else if (didResetUser) {
        setRoute('onboarding')
        setActiveChatId('')
        setDrafts({})
        try {
          window.localStorage.removeItem(DRAFTS_KEY)
        } catch {
        }
      }
      prevOnboarded.current = isOnboarded
      if (!didResetUser) {
        const knownChatIds = new Set<string>()
        for (const proj of next.projects) {
          for (const item of proj.chats || []) {
            if (isSafeKey(item.chatId)) knownChatIds.add(item.chatId)
          }
        }
        const now = Date.now()
        setDrafts((prev) => {
          let changed = false
          const pruned: Record<string, ChatDraft> = {}
          for (const [key, value] of Object.entries(prev)) {
            if (!isSafeKey(key)) {
              changed = true
              continue
            }
            const updatedAt = value?.updatedAt ?? 0
            const expired = now - updatedAt > DRAFT_TTL_MS
            const orphan =
              key !== 'home' &&
              key !== activeChatIdRef.current &&
              !knownChatIds.has(key) &&
              now - updatedAt > DRAFT_PRUNE_GRACE_MS
            if (expired || orphan) {
              changed = true
              continue
            }
            pruned[key] = value
          }
          if (!changed) return prev
          writeStoredDrafts(pruned)
          return pruned
        })
      }
      setActiveProjectId((prev) => {
        if (prev === NO_PROJECT_ID) return NO_PROJECT_ID
        if (next.projects.some((p) => p.id === prev)) return prev
        const firstReal = next.projects.find((p) => !isNoProject(p))
        return firstReal?.id || next.projects[0]?.id || NO_PROJECT_ID
      })
      await loadCommands(seq)
    } catch (err) {
      if (seq < appliedRefreshSeqRef.current) return
      if (!initializedRoute.current) setStartupError(getErrorMessage(err))
      else notify(getErrorMessage(err))
    }
  }, [loadCommands, notify])

  useEffect(() => {
    refreshState()
    const unsubChanged = ipcListen(() => {
      refreshState()
    })
    const unsubEvent = ipcOnEvent((ev) => {
      if (ev && isSafeKey(ev.agentKey)) {
        setLiveByAgent((prev) => ({ ...prev, [ev.agentKey!]: ev }))
      }
    })
    const onRejection = (e: PromiseRejectionEvent) => {
      e.preventDefault()
      notify(getErrorMessage(e.reason))
    }
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      unsubChanged()
      unsubEvent()
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [refreshState, notify])

  const ready = Boolean(state || startupError)
  useEffect(() => {
    if (ready) void ipcCall('workspaceReady').catch(() => {})
  }, [ready])

  if (!state) {
    return (
      <div className="u-error-screen">
        {startupError ? (
          <div className="u-error-card">
            <h2>Workspace unavailable</h2>
            <p>{startupError}</p>
            <button className="u-btn u-btn-primary" onClick={refreshState}>Retry</button>
            <button className="u-btn" onClick={() => window.close()}>Close</button>
          </div>
        ) : <img src="./uranium.png" width={42} height={42} alt="Uranium" />}
      </div>
    )
  }

  const project =
    activeProjectId === NO_PROJECT_ID
      ? state.projects.find((p) => isNoProject(p)) || null
      : state.projects.find((p) => p.id === activeProjectId) ||
        state.projects.find((p) => !isNoProject(p)) ||
        state.projects[0] ||
        null
  const chat = project?.chats.find((c) => c.chatId === activeChatId) || null
  const selectedAgents = project
    ? project.selectedAgents
        .map((key) => state.agents.find((a) => a.agentKey === key))
        .filter((a): a is AgentRecord => Boolean(a))
    : []
  const effectiveRoles = localRoles ?? state.roles ?? DEFAULT_ROLES
  const homeDraftKey = 'home'
  const homeDraft = getDraft(homeDraftKey)
  const chatDraftKey = chat ? chat.chatId : homeDraftKey
  const chatDraft = getDraft(chatDraftKey)

  async function selectProject(projectId: string) {
    setActiveProjectId(projectId)
    setActiveChatId('')
    setRoute('workspace')
    try {
      await ipcCall('selectProject', { projectId })
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  function selectChat(projectId: string, chatId: string) {
    setActiveProjectId(projectId)
    setActiveChatId(chatId)
    setRoute('workspace')
  }

  function startNewChat(projectId?: string) {
    if (projectId) setActiveProjectId(projectId)
    setActiveChatId('')
    setRoute('workspace')
  }

  async function addProject() {
    try {
      const res = await ipcCall<{ id?: string; projectId?: string } | string>('addProject')
      await refreshState()
      const nextId = typeof res === 'string' ? res : res?.id || res?.projectId
      if (nextId) {
        setActiveProjectId(nextId)
        setActiveChatId('')
        setRoute('workspace')
      }
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  async function toggleAgent(agentKey: string) {
    const targetProjectId = project?.id || NO_PROJECT_ID
    try {
      await ipcCall('toggleAgent', { projectId: targetProjectId, agentKey })
      await refreshState()
    } catch (err) {
      notify(getErrorMessage(err))
    }
  }

  return (
    <WorkspaceContext.Provider
      value={{
        state,
        project,
        chat,
        selectedAgents,
        route,
        commandGroups,
        liveByAgent,
        executionMode,
        quotaThreshold,
        setRoute,
        selectProject,
        selectChat,
        startNewChat,
        addProject,
        toggleAgent,
        setExecutionMode,
        setQuotaThreshold,
        getDraft,
        setDraft,
        clearDraft,
        openRenameChat: setRenameTarget,
        openDeleteChat: setDeleteTarget,
        openTaskEditor: setTaskTarget,
        openAddAgent: () => setAddAgentOpen(true),
        refreshState,
        notify,
      }}
    >
      <div className="u-app">
        {!sidebarCollapsed && (
          <Sidebar
            onCollapse={() => setSidebarCollapsed(true)}
            onOpenInstructions={() => setInstructionsOpen(true)}
          />
        )}
        <div className="u-main">
          <Header
            sidebarCollapsed={sidebarCollapsed}
            onExpandSidebar={() => setSidebarCollapsed(false)}
          />

          {route === 'onboarding' ? (
            <OnboardingView />
          ) : route === 'health' ? (
            <AgentHealthView />
          ) : chat ? (
            <ChatView
              chat={chat}
              agentsHidden={agentsHidden}
              onToggleAgentsHidden={toggleAgentsHidden}
              onEditAgent={setEditTarget}
              draftKey={chatDraftKey}
              draft={chatDraft}
              onDraftChange={(patch) => setDraft(chatDraftKey, patch)}
              onDraftClear={() => clearDraft(chatDraftKey)}
            />
          ) : (
            <section className="u-home">
              <div className="u-home-hero">
                <video
                  className="u-home-hero-video"
                  src={heroVideo}
                  autoPlay
                  muted
                  loop
                  playsInline
                  disablePictureInPicture
                  disableRemotePlayback
                  aria-hidden="true"
                  onError={() => notify('Hero video unavailable.')}
                />
                <h1>Uranium</h1>
              </div>
              <SearchBox
                draftKey={homeDraftKey}
                draft={homeDraft}
                onDraftChange={(patch) => setDraft(homeDraftKey, patch)}
                onDraftClear={() => clearDraft(homeDraftKey)}
                onSelectProject={selectProject}
                onChatCreated={(projectId, chatId) => {
                  setActiveProjectId(projectId)
                  setActiveChatId(chatId)
                }}
              />
              <div className="u-home-strip">
                <AgentHealthStrip
                  hidden={agentsHidden}
                  onToggleHidden={toggleAgentsHidden}
                  onEdit={setEditTarget}
                />
              </div>
            </section>
          )}

          <Footer />
        </div>
      </div>

      {renameTarget && (
        <RenameChatModal chat={renameTarget} onClose={() => setRenameTarget(null)} />
      )}
      {deleteTarget && (
        <DeleteChatModal
          chat={deleteTarget}
          onDeleted={(deletedId) => {
            clearDraft(deletedId)
            setActiveChatId((prev) => (prev === deletedId ? '' : prev))
          }}
          onClose={() => setDeleteTarget(null)}
        />
      )}
      {taskTarget && (
        <TaskMdModal agent={taskTarget} onClose={() => setTaskTarget(null)} />
      )}
      {editTarget && (
        <EditAgentModal
          agent={editTarget}
          availableRoles={effectiveRoles}
          onClose={() => setEditTarget(null)}
          onOpenTaskMd={setTaskTarget}
          onOpenRoleManager={() => setRoleManagerOpen(true)}
          onRolesChanged={(nextRoles) => setLocalRoles(nextRoles)}
        />
      )}
      {roleManagerOpen && (
        <RoleManagerModal
          roles={effectiveRoles}
          onRolesChange={(nextRoles) => setLocalRoles(nextRoles)}
          onClose={() => setRoleManagerOpen(false)}
        />
      )}
      {addAgentOpen && <AddAgentModal onClose={() => setAddAgentOpen(false)} />}
      {instructionsOpen && <InstructionsModal onClose={() => setInstructionsOpen(false)} />}

      {toast && (
        <div className="u-toast" role="status" aria-live="polite">
          <CircleAlert size={14} style={{ color: 'var(--accent)' }} />
          <span>{toast}</span>
        </div>
      )}
    </WorkspaceContext.Provider>
  )
}
