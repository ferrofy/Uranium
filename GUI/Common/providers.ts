import antigravitySvg from '@lobehub/icons-static-svg/icons/antigravity-color.svg'
import codexSvg from '@lobehub/icons-static-svg/icons/codex-color.svg'
import githubCopilotSvg from '@lobehub/icons-static-svg/icons/githubcopilot.svg'
import kiroSvg from '@lobehub/icons-static-svg/icons/kiro-color.svg'
import type { AgentRecord, EffortOption, QuotaWindow } from './types'

export type ProviderId = 'antigravity' | 'codex' | 'github_copilot' | 'kiro'

export type WireProviderId = 'agy' | 'codex' | 'github' | 'kiro'

export type SignInMethod = 'browser' | 'system'

export interface ProviderMeta {
  id: ProviderId
  wireId: WireProviderId
  aliases: string[]
  name: string
  shortName: string
  color: string
  tint: string
  border: string
  signInMethod: SignInMethod
  signInLabel: string
  logo: string
  monochrome: boolean
  defaultDownloadUrl: string
  dirKey: string
  dataDirKey: string
  defaultPos: number
  defaultRole: string
  defaultRoles: string[]
}

export interface QuotaDisplayWindows {
  kind: 'dual' | 'single'
  primary: QuotaWindow | null
  secondary: QuotaWindow | null
  labelPrimary: string
  labelSecondary: string
}

export const AGENT_COLORS: string[] = [
  '#38bdf8',
  '#10b981',
  '#a855f7',
  '#f59e0b',
  '#f43f5e',
  '#6366f1',
  '#14b8a6',
  '#84cc16',
  '#f97316',
  '#ec4899',
  '#0ea5e9',
  '#22c55e',
  '#d946ef',
  '#eab308',
  '#ef4444',
  '#3b82f6',
  '#8b5cf6',
  '#fb7185',
  '#34d399',
  '#60a5fa',
]

export const DEFAULT_ROLES: string[] = [
  'Frontend',
  'Backend',
  'Documentations',
  'Other',
  'API Reviewer',
  'Testing',
  'Debugging',
  'Architecture',
]

export const COMING_SOON_LABEL = "Coming Soon (Claude, Local AI's, Other)"

export const PROVIDERS: ProviderMeta[] = [
  {
    id: 'antigravity',
    wireId: 'agy',
    aliases: ['agy', 'antigravity', 'Antigravity'],
    name: 'Antigravity',
    shortName: 'Antigravity',
    color: '#38bdf8',
    tint: 'rgba(56, 189, 248, 0.09)',
    border: 'rgba(56, 189, 248, 0.34)',
    signInMethod: 'browser',
    signInLabel: 'Sign in (Browser)',
    logo: antigravitySvg,
    monochrome: false,
    defaultDownloadUrl: 'https://antigravity.google/docs/cli/',
    dirKey: 'Antigravity',
    dataDirKey: 'Antigravity',
    defaultPos: 1,
    defaultRole: 'Backend',
    defaultRoles: ['Backend', 'API Reviewer'],
  },
  {
    id: 'codex',
    wireId: 'codex',
    aliases: ['codex', 'CodeX', 'Codex'],
    name: 'Codex',
    shortName: 'Codex',
    color: '#10b981',
    tint: 'rgba(16, 185, 129, 0.09)',
    border: 'rgba(16, 185, 129, 0.34)',
    signInMethod: 'browser',
    signInLabel: 'Sign in (Browser)',
    logo: codexSvg,
    monochrome: false,
    defaultDownloadUrl: 'https://developers.openai.com/codex/cli/',
    dirKey: 'CodeX',
    dataDirKey: 'CodeX',
    defaultPos: 2,
    defaultRole: 'Frontend',
    defaultRoles: ['Frontend', 'Logic Engineer'],
  },
  {
    id: 'github_copilot',
    wireId: 'github',
    aliases: ['github', 'github_copilot', 'github-copilot', 'GitHub_Copilot', 'copilot'],
    name: 'GitHub Copilot',
    shortName: 'Copilot',
    color: '#a855f7',
    tint: 'rgba(168, 85, 247, 0.09)',
    border: 'rgba(168, 85, 247, 0.34)',
    signInMethod: 'system',
    signInLabel: 'Sign in (System)',
    logo: githubCopilotSvg,
    monochrome: true,
    defaultDownloadUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    dirKey: 'GitHub_Copilot',
    dataDirKey: 'GitHub_Copilot',
    defaultPos: 3,
    defaultRole: 'Other',
    defaultRoles: ['Other', 'Test Engineer'],
  },
  {
    id: 'kiro',
    wireId: 'kiro',
    aliases: ['kiro', 'Kiro'],
    name: 'Kiro',
    shortName: 'Kiro',
    color: '#f43f5e',
    tint: 'rgba(244, 63, 94, 0.09)',
    border: 'rgba(244, 63, 94, 0.34)',
    signInMethod: 'system',
    signInLabel: 'Sign in (System)',
    logo: kiroSvg,
    monochrome: false,
    defaultDownloadUrl: 'https://kiro.dev/docs/cli/',
    dirKey: 'Kiro',
    dataDirKey: 'Kiro',
    defaultPos: 4,
    defaultRole: 'Documentations',
    defaultRoles: ['Documentations', 'Spec Verifier'],
  },
]

const FIVE_HOUR_RE = /5\s*h|five|short|session/i
const WEEKLY_RE = /week|7\s*d|7\s*day/i

export function getQuotaDisplayWindows(
  agent: Pick<AgentRecord, 'provider' | 'fiveHourWindow' | 'weeklyWindow' | 'usageWindow' | 'health'> & {
    windows?: QuotaWindow[]
  },
): QuotaDisplayWindows {
  const wireId = resolveProvider(agent.provider).wireId
  const windows = Array.isArray(agent.windows)
    ? agent.windows.filter((w): w is QuotaWindow => Boolean(w && typeof w === 'object'))
    : []

  if (wireId === 'codex' || wireId === 'agy') {
    const fiveHour = agent.fiveHourWindow ?? windows.find((w) => typeof w.label === 'string' && FIVE_HOUR_RE.test(w.label)) ?? null
    const weekly = agent.weeklyWindow ?? windows.find((w) => typeof w.label === 'string' && WEEKLY_RE.test(w.label)) ?? null
    const primary = fiveHour ?? (weekly ? windows.find((w) => w !== weekly) ?? null : windows[0] ?? agent.health ?? null)
    const secondary = weekly ?? windows.find((w) => w !== primary) ?? null
    return {
      kind: 'dual',
      primary,
      secondary,
      labelPrimary: '5h',
      labelSecondary: 'Weekly',
    }
  }

  return {
    kind: 'single',
    primary: agent.usageWindow ?? windows[0] ?? agent.health ?? null,
    secondary: null,
    labelPrimary: 'Usage left',
    labelSecondary: '',
  }
}

export function resolveProvider(raw?: string): ProviderMeta {
  const key = (raw || '').trim().toLowerCase()
  const found = PROVIDERS.find(
    (p) =>
      p.id === key ||
      p.name.toLowerCase() === key ||
      p.aliases.some((alias) => alias.toLowerCase() === key),
  )
  return found || PROVIDERS.find((p) => p.wireId === 'agy') || PROVIDERS[0]
}

export function isValidHexColor(hex?: string): boolean {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim())
}

function parseNormalizedHex(hex?: string): string | null {
  if (typeof hex !== 'string') return null
  const raw = hex.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase()
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toLowerCase()}`
  const shortMatch = /^#?([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(raw)
  if (shortMatch) {
    const [, r, g, b] = shortMatch
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return null
}

export function normalizeHexColor(hex?: string, fallback = '#38bdf8'): string {
  return parseNormalizedHex(hex) ?? parseNormalizedHex(fallback) ?? '#38bdf8'
}

export function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
  const clean = normalizeHexColor(hex).slice(1)
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`
}

export function getUnlockedModels(agent: Pick<AgentRecord, 'availableModels' | 'models'>) {
  if (!agent) return []
  const raw = Array.isArray(agent.availableModels)
    ? agent.availableModels
    : Array.isArray(agent.models)
      ? agent.models
      : []
  const seen = new Set<string>()
  const out: typeof raw = []
  for (const item of raw) {
    if (!item || typeof item.id !== 'string' || item.available === false || item.locked || item.disabled) continue
    const id = item.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(item)
  }
  return out
}

export interface NormalizedEffort {
  id: string
  label: string
}

export function normalizeEffortOptions(raw?: EffortOption[] | null): NormalizedEffort[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: NormalizedEffort[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      const id = item.trim()
      const key = id.toLowerCase()
      if (!id || seen.has(key)) continue
      seen.add(key)
      const label = key === 'xhigh' ? 'Extra High' : id[0].toUpperCase() + id.slice(1)
      out.push({ id, label })
      continue
    }
    if (item && typeof item === 'object' && typeof item.id === 'string') {
      const id = item.id.trim()
      const key = id.toLowerCase()
      if (!id || seen.has(key)) continue
      seen.add(key)
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id
      out.push({ id, label })
    }
  }
  return out
}

export function getAllowedEffortOptions(
  agent: Pick<AgentRecord, 'availableModels' | 'models' | 'availableEfforts' | 'efforts'>,
  modelId?: string,
): NormalizedEffort[] {
  const models = getUnlockedModels(agent)
  const cleanModel = typeof modelId === 'string' ? modelId.trim() : ''
  if (cleanModel) {
    const lowerModel = cleanModel.toLowerCase()
    const matched =
      models.find((m) => m.id === cleanModel || m.baseId === cleanModel || m.name === cleanModel) ||
      models.find(
        (m) =>
          m.id.toLowerCase() === lowerModel ||
          (typeof m.baseId === 'string' && m.baseId.toLowerCase() === lowerModel) ||
          (typeof m.name === 'string' && m.name.toLowerCase() === lowerModel),
      )
    const fromEfforts = normalizeEffortOptions(matched?.efforts)
    if (fromEfforts.length > 0) return fromEfforts
    const fromLevels = normalizeEffortOptions(matched?.levels)
    if (fromLevels.length > 0) return fromLevels
  }
  const fromAgentAvail = normalizeEffortOptions(agent.availableEfforts)
  if (fromAgentAvail.length > 0) return fromAgentAvail
  return normalizeEffortOptions(agent.efforts)
}

export function getAllowedEfforts(
  agent: Pick<AgentRecord, 'availableModels' | 'models' | 'availableEfforts' | 'efforts'>,
  modelId?: string,
): string[] {
  return getAllowedEffortOptions(agent, modelId).map((item) => item.id)
}
