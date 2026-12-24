const DEFAULT_COLORS = {
  agy: '#38bdf8',
  codex: '#10b981',
  kiro: '#f43f5e',
  github: '#a855f7',
}

const AGENT_COLORS = [
  '#38bdf8',
  '#10b981',
  '#f43f5e',
  '#a855f7',
  '#f59e0b',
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

const DEFAULT_ROLES = [
  'Frontend',
  'Backend',
  'Documentations',
  'Other',
  'API Reviewer',
  'Testing',
  'Debugging',
  'Architecture',
]

function isValidHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
}

function getDefaultColor(providerId) {
  return Object.hasOwn(DEFAULT_COLORS, providerId) ? DEFAULT_COLORS[providerId] : AGENT_COLORS[0]
}

function normalizeHexColor(value, fallback = AGENT_COLORS[0]) {
  const trimmed = String(value ?? '').trim()
  if (isValidHexColor(trimmed)) return trimmed.toLowerCase()
  return isValidHexColor(fallback) ? fallback.toLowerCase() : AGENT_COLORS[0]
}

const PROVIDERS = [
  {
    provider: 'agy',
    name: 'Antigravity',
    color: DEFAULT_COLORS.agy,
    authMethod: 'browser',
    agentDataDir: 'Antigravity',
    dataDir: 'Antigravity',
    cmd: 'agy',
    pkg: 'Google.AntigravityCLI',
    downloadUrl: 'https://antigravity.google/docs/cli/',
    desktopRelative: 'antigravity/Antigravity.exe',
    defaultPos: 1,
    defaultRoles: ['Backend', 'API Reviewer'],
    defaultInstructions: 'Build APIs, business logic, integrations, and backend verification.',
  },
  {
    provider: 'codex',
    name: 'Codex',
    color: DEFAULT_COLORS.codex,
    authMethod: 'browser',
    agentDataDir: 'CodeX',
    dataDir: 'CodeX',
    cmd: 'codex',
    pkg: 'OpenAI.Codex',
    downloadUrl: 'https://developers.openai.com/codex/cli/',
    desktopRelative: '',
    defaultPos: 2,
    defaultRoles: ['Frontend', 'Logic Engineer'],
    defaultInstructions: 'Design UI flows, core logic, components, and implementation quality.',
  },
  {
    provider: 'github',
    name: 'GitHub Copilot',
    color: DEFAULT_COLORS.github,
    authMethod: 'system',
    agentDataDir: 'GitHub_Copilot',
    dataDir: 'GitHub_Copilot',
    cmd: 'copilot',
    pkg: 'GitHub.Copilot',
    downloadUrl: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    desktopRelative: 'GitHub Copilot/github.exe',
    defaultPos: 3,
    defaultRoles: ['Other', 'Test Engineer'],
    defaultInstructions: 'Maintain git workflows, tests, CI safety, and security checks.',
  },
  {
    provider: 'kiro',
    name: 'Kiro',
    color: DEFAULT_COLORS.kiro,
    authMethod: 'system',
    agentDataDir: 'Kiro',
    dataDir: 'Kiro',
    cmd: 'kiro-cli',
    pkg: 'Amazon.Kiro',
    downloadUrl: 'https://kiro.dev/docs/cli/',
    desktopRelative: 'Kiro/Kiro.exe',
    defaultPos: 4,
    defaultRoles: ['Documentations', 'Spec Verifier'],
    defaultInstructions: 'Structure specs, plan milestones, and validate requirements coverage.',
  },
]

const COMING_SOON = {
  label: "Coming Soon (Claude, Local AI's, Other)",
  items: ['Claude', "Local AI's", 'Other'],
}

const PROVIDER_MAP = new Map(PROVIDERS.map((item) => [item.provider, item]))

function getProvider(providerId) {
  return PROVIDER_MAP.get(providerId) || null
}

function getProviderByKeyOrDir(value) {
  if (!value) return null
  const direct = PROVIDER_MAP.get(value)
  if (direct) return direct
  const lower = String(value).trim().toLowerCase()
  if (!lower) return null
  return (
    PROVIDERS.find(
      (item) =>
        item.provider.toLowerCase() === lower ||
        item.agentDataDir.toLowerCase() === lower ||
        item.dataDir.toLowerCase() === lower ||
        item.name.toLowerCase() === lower,
    ) || null
  )
}

function makeAgentKey(providerInfo, agentFolder) {
  return providerInfo.dataDir + '_' + agentFolder
}

module.exports = {
  PROVIDERS,
  DEFAULT_COLORS,
  AGENT_COLORS,
  DEFAULT_ROLES,
  COMING_SOON,
  isValidHexColor,
  normalizeHexColor,
  getDefaultColor,
  getProvider,
  getProviderByKeyOrDir,
  makeAgentKey,
}
