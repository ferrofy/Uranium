import type { WireProviderId } from './providers'

export type ExecutionMode = 'one_go' | 'parallel'

export type AgentRuntime = 'windows' | 'wsl'

export const DEFAULT_EXECUTION_MODE: ExecutionMode = 'one_go'
export const DEFAULT_QUOTA_THRESHOLD = 10
export const DEFAULT_WSL_DISTRO = 'UraniumAgents'

export interface UserProfile {
  onboarded: boolean
  username: string
  version: string
  createdAt?: string
}

export interface WorkspaceSettings {
  executionMode: ExecutionMode
  quotaThreshold: number
  wslDistro?: string
  defaultWslDistro?: string
}

export interface WslStatus {
  available: boolean
  distro: string
  installed?: boolean
  running?: boolean
  distros?: string[]
  cliInstalled?: boolean
  accountReady?: boolean
  error?: string
  message?: string
}

export interface EffortEntry {
  id: string
  label?: string
}

export type EffortOption = string | EffortEntry

export interface ModelOption {
  id: string
  baseId?: string
  variants?: Record<string, string>
  locked?: boolean
  disabled?: boolean
  label?: string
  name?: string
  maxEffort?: string
  efforts?: EffortOption[]
  levels?: EffortOption[]
  default?: boolean
  available?: boolean
}

export interface AgentUserSettings {
  agentKey: string
  color?: string
  model?: string
  effort?: string
  runtime?: AgentRuntime
  wslDistro?: string
  thresholdPct?: number
}

export interface SystemCheckItem {
  provider: WireProviderId
  name: string
  color: string
  authMethod: 'browser' | 'system'
  installed: boolean
  path?: string
  desktop?: boolean
  downloadUrl: string
}

export interface ComingSoonInfo {
  label: string
  items: string[]
}

export interface QuotaWindow {
  label: string
  left: number
  reset: number
}

export interface LoginPromptState {
  url: string
  code: string
  awaitingCode: boolean
}

export type AgentStatus = 'idle' | 'running' | 'waiting' | 'retrying' | 'done' | 'error' | 'offline'

export interface AgentRecord {
  agentKey: string
  provider: WireProviderId
  providerName: string
  color: string
  agentFolder: string
  label: string
  role: string
  roles?: string[]
  pos?: number
  thresholdPct?: number
  creditsLeftPct?: number | null
  monthlyRunTarget?: number
  localUsage?: { month: string; runs: number; tokens: number; meteredRuns: number }
  fiveHourWindow?: QuotaWindow | null
  weeklyWindow?: QuotaWindow | null
  usageWindow?: QuotaWindow | null
  belowThreshold?: boolean
  nextResetAt?: number | null
  agentDataDir?: string
  dataDir?: string
  authMethod: 'browser' | 'system'
  defaultLoginUrl?: string
  runtime?: AgentRuntime
  wslDistro?: string
  wslReady?: boolean
  installed: boolean
  path?: string
  connected: boolean
  identity?: string
  accountLabel?: string
  lastVerifiedAt?: string | number | null
  explicitLoggedOut?: boolean
  authError?: string
  status: AgentStatus
  currentTask?: string
  waitingFor?: string | null
  model?: string
  effort?: string
  availableModels?: ModelOption[]
  models?: ModelOption[]
  availableEfforts?: EffortOption[]
  efforts?: EffortOption[]
  maxEffort?: string
  retryAttempt?: number
  nextRetryAt?: number | null
  retryInSec?: number | null
  lastError?: string
  input?: string
  output?: string
  startedAt?: number | string | null
  elapsedMs?: number
  windows: QuotaWindow[]
  health?: QuotaWindow | null
  stale?: boolean
  connecting?: boolean
  login?: LoginPromptState | null
}

export interface ChatSummary {
  chatId: string
  projectId: string
  projectName: string
  title: string
  dirName?: string
  status: string
  totalDurationMs: number
  lastPromptDurationMs: number
  activeAgents: string[]
  waitingMap: Record<string, string>
  updatedAt?: string | number
  messageCount: number
}

export interface ProjectRecord {
  id: string
  dirName?: string
  name: string
  path: string
  isNoProject?: boolean
  selectedAgents: string[]
  access: 'turbo' | 'edit' | 'plan'
  chats: ChatSummary[]
}

export interface ChatMessage {
  id: string
  runtime?: AgentRuntime
  sender: 'user' | 'agent' | 'system'
  agentKey?: string
  provider?: string
  color?: string
  promptId: string
  promptText?: string
  response: string
  status: string
  startedAt?: string | number
  finishedAt?: string | number
  durationMs: number
  totalChatDurationMs: number
}

export interface CommunicationEntry {
  id: string
  from: string
  to: string
  order: string
  result: string
  message: string
  timestamp: string | number
}

export interface WorkEntry {
  agentId: string
  agentKey?: string
  name: string
  provider: WireProviderId | string
  color: string
  runtime: AgentRuntime
  wslDistro?: string
  status: AgentStatus | string
  currentTask: string
  input: string
  output: string
  model: string
  effort: string
  quotaPercent: number | null
  startedAt?: number | string | null
  elapsedMs: number
  retryAt?: number | null
  retryAttempt?: number
  retryInSec?: number | null
  error?: string
}

export interface AgentsPvtEntry {
  agentKey: string
  name?: string
  provider?: WireProviderId | string
  color?: string
  fileName: string
  size?: number
  updatedAt?: string | number
  locked?: boolean
  content: string
  empty?: boolean
}

export type AgentsPvtFile = AgentsPvtEntry

export interface ChatDetail extends ChatSummary {
  messages: ChatMessage[]
  interAgentPath?: string
  communication?: CommunicationEntry[]
  agentsPvt?: AgentsPvtEntry[]
  work?: WorkEntry[]
}

export interface AgentEvent {
  type: string
  projectId?: string
  chatId?: string
  agentKey?: string
  provider?: string
  color?: string
  runtime?: AgentRuntime
  status?: string
  currentTask?: string
  waitingFor?: string | null
  delta?: string
  input?: string
  output?: string
  model?: string
  effort?: string
  quotaPercent?: number | null
  startedAt?: number | string | null
  elapsedMs?: number
  durationMs?: number
  totalChatDurationMs?: number
  retryAttempt?: number
  nextRetryAt?: number | null
  retryInSec?: number | null
  error?: string
  at?: number
}

export interface CommandItem {
  prefix: '/' | '@' | '$' | '#' | string
  command: string
  description: string
  category?: string
  agentKey: string
  supported?: boolean
  formatted?: string
}

export interface AgentCommandGroup {
  agentKey: string
  label: string
  provider: WireProviderId
  providerName: string
  color: string
  role: string
  roles?: string[]
  pos?: number
  commands: CommandItem[]
}

export interface HandoffState {
  state: 'active' | 'handoff' | 'stopped'
  projectId?: string | null
  chatId?: string | null
  filePath?: string | null
  fileName?: 'Continue.md' | 'Stopped.md' | null
  fromAgentKey?: string | null
  toAgentKey?: string | null
  reason?: string | null
  pendingPrompt?: string | null
  tasks?: string[]
  doneTasks?: string[]
  nextRefreshAt?: number | null
  nextResetAt?: number | null
  refreshIntervalMs?: number
  updatedAt?: string | null
  claimToken?: string | null
  raceStatus?: 'none' | 'waiting_reset' | 'claimed_by_fallback' | 'original_recovered'
}

export interface ChatDraft {
  mode: PromptInputMode
  prompt: string
  promptsByAgent: Record<string, string>
  targetAgents?: string[]
  slashCommand?: string
  updatedAt?: number
}

export interface AppState {
  profile: UserProfile
  versionCheck?: {
    id: number
    status: 'checking' | 'current' | 'offline' | 'server' | 'update'
    remote?: string
  }
  systemCheck: SystemCheckItem[]
  comingSoon: ComingSoonInfo
  agents: AgentRecord[]
  projects: ProjectRecord[]
  roles?: string[]
  handoff?: HandoffState | null
  executionMode?: ExecutionMode
  quotaThreshold?: number
  workspaceSettings?: WorkspaceSettings
  wsl?: WslStatus
  wslPaused?: boolean
  nextRefreshAt?: number | null
  refreshIntervalMs?: number
  activeRefreshIntervalMs?: number
  refreshMode?: 'active' | 'idle'
}

export type InstructionTier = 'common' | 'provider' | 'agent'

export interface InstructionEntry {
  scope: InstructionTier
  id: string
  fileName: string
  label: string
  filePath: string
  linkedPath?: string | null
  linkMissing?: boolean
  size?: number
  updatedAt?: number | string | null
  content?: string
}

export interface InstructionScopes {
  common: InstructionEntry
  providers: InstructionEntry[]
  agents: InstructionEntry[]
}

export type ActiveRoute = 'workspace' | 'health' | 'onboarding'

export type PromptInputMode = 'common' | 'individual'

export interface UraniumBridge {
  call: <T = unknown>(op: string, args?: Record<string, unknown>) => Promise<T>
  listen: (cb: () => void) => () => void
  onEvent?: (cb: (ev: AgentEvent) => void) => () => void
}

declare global {
  interface Window {
    uranium?: UraniumBridge
  }
}
