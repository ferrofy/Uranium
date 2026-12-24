import { createContext, useContext } from 'react'
import type {
  ActiveRoute,
  AgentCommandGroup,
  AgentEvent,
  AgentRecord,
  AppState,
  ChatDraft,
  ChatSummary,
  ExecutionMode,
  ProjectRecord,
} from './types'

export interface WorkspaceContextValue {
  state: AppState
  project: ProjectRecord | null
  chat: ChatSummary | null
  selectedAgents: AgentRecord[]
  route: ActiveRoute
  commandGroups: AgentCommandGroup[]
  liveByAgent: Record<string, AgentEvent>
  executionMode: ExecutionMode
  quotaThreshold: number
  setRoute: (route: ActiveRoute) => void
  selectProject: (projectId: string) => void
  selectChat: (projectId: string, chatId: string) => void
  startNewChat: (projectId?: string) => void
  addProject: () => Promise<void>
  toggleAgent: (agentKey: string) => Promise<void>
  setExecutionMode: (mode: ExecutionMode) => Promise<void>
  setQuotaThreshold: (thresholdPct: number) => Promise<void>
  getDraft: (draftKey: string) => ChatDraft
  setDraft: (draftKey: string, patch: Partial<ChatDraft>) => void
  clearDraft: (draftKey: string) => void
  openRenameChat: (chat: ChatSummary) => void
  openDeleteChat: (chat: ChatSummary) => void
  openTaskEditor: (agent: AgentRecord) => void
  openAddAgent: () => void
  refreshState: () => Promise<void>
  notify: (message: string) => void
}

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) {
    throw new Error('Workspace context missing.')
  }
  return ctx
}
