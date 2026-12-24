const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const BUILTIN_COMMANDS = {
  agy: [
    { prefix: '/', command: '/plan', description: 'Plan steps before editing', category: 'Workflow' },
    { prefix: '/', command: '/review', description: 'Review diff and risks', category: 'Workflow' },
    { prefix: '/', command: '/usage', description: 'Check account usage limits', category: 'Account' },
    { prefix: '/', command: '/models', description: 'List available models', category: 'Model' },
    { prefix: '/', command: '/diff', description: 'Inspect workspace diff', category: 'Code' },
    { prefix: '/', command: '/clear', description: 'Start clean session', category: 'Session' },
    { prefix: '/', command: '/grill-me', description: 'Ask clarifying questions first', category: 'Workflow' },
    { prefix: '/', command: '/swarm', description: 'Coordinate active agents', category: 'Workflow' },
    { prefix: '@', command: '@file', description: 'Attach file context', category: 'Context' },
    { prefix: '@', command: '@agent', description: 'Target another agent', category: 'Collab' },
    { prefix: '$', command: '$skill', description: 'Invoke installed skill', category: 'Skill' },
    { prefix: '$', command: '$verify', description: 'Run targeted checks', category: 'Skill' },
    { prefix: '#', command: '#comm', description: 'Reference Communication log', category: 'Context' },
    { prefix: '#', command: '#task', description: 'Reference agent Task.md', category: 'Context' },
  ],
  codex: [
    { prefix: '/', command: '/plan', description: 'Create implementation plan', category: 'Workflow' },
    { prefix: '/', command: '/review', description: 'Audit changes for bugs', category: 'Workflow' },
    { prefix: '/', command: '/model', description: 'Switch reasoning model', category: 'Model' },
    { prefix: '/', command: '/status', description: 'Show session status', category: 'Session' },
    { prefix: '/', command: '/diff', description: 'Summarize git diff', category: 'Code' },
    { prefix: '/', command: '/compact', description: 'Compact context', category: 'Session' },
    { prefix: '/', command: '/init', description: 'Inspect instructions', category: 'Project' },
    { prefix: '/', command: '/exec', description: 'Run scoped check', category: 'Tool' },
    { prefix: '/', command: '/swarm', description: 'Not supported natively', category: 'Workflow', supported: false },
    { prefix: '@', command: '@file', description: 'Include file path', category: 'Context' },
    { prefix: '@', command: '@symbol', description: 'Focus code symbol', category: 'Context' },
    { prefix: '$', command: '$test', description: 'Run test check', category: 'Skill' },
    { prefix: '$', command: '$build', description: 'Run build check', category: 'Skill' },
    { prefix: '#', command: '#comm', description: 'Reference Communication log', category: 'Context' },
    { prefix: '#', command: '#pvt', description: 'Read private notes', category: 'Context' },
  ],
  github: [
    { prefix: '/', command: '/plan', description: 'Plan repository changes', category: 'Workflow' },
    { prefix: '/', command: '/fleet', description: 'Run parallel subagent fleet', category: 'Workflow' },
    { prefix: '/', command: '/swarm', description: 'Maps to /fleet', category: 'Workflow', aliasFor: '/fleet' },
    { prefix: '/', command: '/explain', description: 'Explain selected code', category: 'Code' },
    { prefix: '/', command: '/tests', description: 'Generate or run tests', category: 'Code' },
    { prefix: '/', command: '/fix', description: 'Fix reported failure', category: 'Code' },
    { prefix: '/', command: '/review', description: 'Review PR or diff', category: 'Workflow' },
    { prefix: '/', command: '/model', description: 'Select Copilot model', category: 'Model' },
    { prefix: '/', command: '/usage', description: 'Inspect Copilot quota', category: 'Account' },
    { prefix: '/', command: '/help', description: 'List Copilot commands', category: 'Help' },
    { prefix: '@', command: '@workspace', description: 'Search repository', category: 'Context' },
    { prefix: '@', command: '@file', description: 'Reference file', category: 'Context' },
    { prefix: '$', command: '$git', description: 'Inspect git status', category: 'Tool' },
    { prefix: '$', command: '$audit', description: 'Run security checks', category: 'Tool' },
    { prefix: '#', command: '#comm', description: 'Reference Communication log', category: 'Context' },
    { prefix: '#', command: '#task', description: 'Reference agent Task.md', category: 'Context' },
  ],
  kiro: [
    { prefix: '/', command: '/plan', description: 'Break down requirements', category: 'Workflow' },
    { prefix: '/', command: '/spec', description: 'Validate spec coverage', category: 'Project' },
    { prefix: '/', command: '/usage', description: 'Show Kiro credits', category: 'Account' },
    { prefix: '/', command: '/model', description: 'Select Kiro model', category: 'Model' },
    { prefix: '/', command: '/compact', description: 'Compact session history', category: 'Session' },
    { prefix: '/', command: '/tools', description: 'List enabled tools', category: 'Tool' },
    { prefix: '/', command: '/context', description: 'Show context files', category: 'Context' },
    { prefix: '/', command: '/help', description: 'Show Kiro commands', category: 'Help' },
    { prefix: '/', command: '/swarm', description: 'Not supported natively', category: 'Workflow', supported: false },
    { prefix: '@', command: '@file', description: 'Include file context', category: 'Context' },
    { prefix: '@', command: '@agent', description: 'Request agent input', category: 'Collab' },
    { prefix: '$', command: '$checklist', description: 'Check acceptance criteria', category: 'Skill' },
    { prefix: '$', command: '$handoff', description: 'Write task handoff', category: 'Skill' },
    { prefix: '#', command: '#comm', description: 'Reference Communication log', category: 'Context' },
    { prefix: '#', command: '#task', description: 'Reference agent Task.md', category: 'Context' },
  ],
}

const UNSUPPORTED_SLASH = {
  codex: new Set(['swarm']),
  kiro: new Set(['swarm']),
  github: new Set(),
  agy: new Set(),
}

const SLASH_ALIASES = {
  github: { swarm: 'fleet' },
}

const MARKUP_COMMAND = /^\\?\[([a-z][a-z0-9_-]*)\\?\][ \t]*\\?\(slashCommand;\1\\?\)(?=\s|$)/i

function normalizeSlashName(command) {
  const raw = String(command ?? '').trim()
  const bracket = raw.match(MARKUP_COMMAND)
  if (bracket) return bracket[1].toLowerCase()
  return raw.replace(/^\/+/, '').split(/\s+/)[0].toLowerCase()
}

function isSlashCommandSupported(provider, command) {
  const name = normalizeSlashName(command)
  if (!name) return false
  if (!Object.hasOwn(UNSUPPORTED_SLASH, provider)) return false
  const blocked = UNSUPPORTED_SLASH[provider]
  if (blocked && blocked.has(name)) return false
  return true
}

function formatSlashCommand(provider, command, args = '') {
  const raw = String(command ?? '').trim()
  const tail = String(args ?? '').trim()
  const suffix = tail ? ' ' + tail : ''
  const name = normalizeSlashName(raw)
  if (!name) return tail
  if (!/^[a-z][a-z0-9_-]*$/i.test(name)) {
    return raw + suffix
  }
  if (provider === 'agy') {
    return '[' + name + '] (slashCommand;' + name + ')' + suffix
  }
  if (!isSlashCommandSupported(provider, name)) {
    return tail
  }
  const aliases = SLASH_ALIASES[provider]
  const mapped = aliases && Object.hasOwn(aliases, name) ? aliases[name] : name
  return '/' + mapped + suffix
}

function formatPromptSlashCommands(provider, prompt) {
  const source = String(prompt ?? '')
  if (!source || !Object.hasOwn(BUILTIN_COMMANDS, provider)) return source
  const known = new Set(
    (BUILTIN_COMMANDS[provider] || [])
      .filter((item) => item.prefix === '/')
      .map((item) => normalizeSlashName(item.command)),
  )
  known.add('swarm')
  const body = source.trimStart()
  const indent = source.slice(0, source.length - body.length)
  const match = body.match(MARKUP_COMMAND) || body.match(/^\/([a-z][a-z0-9_-]*)(?=\s|$)/i)
  if (!match) return source
  const rest = body.slice(match[0].length)
  const lower = match[1].toLowerCase()
  if (!known.has(lower)) return source
  const hasLeadingNewline = /^[ \t]*\r?\n/.test(rest)
  if (!isSlashCommandSupported(provider, lower)) {
    if (!rest.trim()) return ''
    if (hasLeadingNewline) return rest.replace(/^[ \t]*\r?\n/, '')
    return indent + rest.replace(/^[ \t]+/, '')
  }
  const cmdFormatted = formatSlashCommand(provider, '/' + lower)
  if (!rest.trim()) return indent + cmdFormatted
  if (hasLeadingNewline) return indent + cmdFormatted + rest.replace(/^[ \t]+/, '')
  return indent + cmdFormatted + ' ' + rest.replace(/^[ \t]+/, '')
}

function discoverLocalSkills(provider) {
  const found = []
  const home = os.homedir()
  const dirsByProvider = {
    codex: [path.join(home, '.codex', 'skills')],
    agy: [path.join(home, '.gemini', 'antigravity', 'builtin', 'skills'), path.join(home, '.agents', 'skills')],
    github: [path.join(home, '.copilot', 'skills')],
    kiro: [path.join(home, '.kiro', 'skills')],
  }
  const dirs = dirsByProvider[provider] || []
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const skillFile = path.join(dir, entry.name, 'SKILL.md')
        if (!fs.existsSync(skillFile)) continue
        found.push({
          prefix: '$',
          command: '$' + entry.name,
          description: 'Local skill',
          category: 'Skill',
          supported: true,
        })
      }
    } catch {}
  }
  return found.slice(0, 20)
}

function getCommandsForAgent(agent) {
  const provider = agent?.provider
  const base = BUILTIN_COMMANDS[provider] || []
  const discovered = discoverLocalSkills(provider)
  const seen = new Set()
  const combined = []
  for (const item of [...base, ...discovered]) {
    const key = item.prefix + ':' + item.command
    if (seen.has(key)) continue
    seen.add(key)
    const supported =
      item.supported !== false && (item.prefix !== '/' || isSlashCommandSupported(provider, item.command))
    const formatted =
      item.prefix === '/' && supported
        ? formatSlashCommand(provider, item.command)
        : supported
          ? item.command
          : ''
    combined.push({
      ...item,
      supported,
      formatted,
      agentKey: agent?.agentKey,
    })
  }
  return combined
}

function stripLeadingPrefix(value) {
  return String(value ?? '').trim().replace(/^[/@$#]+/, '')
}

function filterCommandsByQuery(groups, query = '') {
  const list = Array.isArray(groups) ? groups : []
  const needle = stripLeadingPrefix(query).toLowerCase()
  return list.map((group) => {
    const cmds = Array.isArray(group?.commands) ? group.commands : []
    const commands = needle
      ? cmds.filter((cmd) => stripLeadingPrefix(cmd?.command).toLowerCase().startsWith(needle))
      : cmds
    return {
      ...group,
      commands,
    }
  })
}

function buildCommandCatalog(agents, query = '') {
  const list = Array.isArray(agents) ? agents : []
  const raw = list.map((agent) => ({
    agentKey: agent.agentKey,
    label: agent.label || agent.agentKey,
    provider: agent.provider,
    providerName: agent.providerName,
    color: agent.color,
    role: agent.role || '',
    commands: getCommandsForAgent(agent),
  }))
  const trimmed = String(query ?? '').trim()
  if (!trimmed) return raw
  if (/^[/@$#]/.test(trimmed)) {
    const prefix = trimmed[0]
    const prefixed = raw.map((group) => ({
      ...group,
      commands: group.commands.filter((cmd) => cmd.prefix === prefix),
    }))
    return filterCommandsByQuery(prefixed, trimmed)
  }
  return filterCommandsByQuery(raw, trimmed)
}

module.exports = {
  BUILTIN_COMMANDS,
  isSlashCommandSupported,
  formatSlashCommand,
  formatPromptSlashCommands,
  discoverLocalSkills,
  getCommandsForAgent,
  filterCommandsByQuery,
  buildCommandCatalog,
}
