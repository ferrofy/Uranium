const fs = require('node:fs')
const path = require('node:path')
const { isValidHexColor } = require('../Providers/catalog.cjs')
const { readJsonSafe, writeJsonAtomic } = require('./fsAtomic.cjs')
const { safeSegment, assertInside } = require('./paths.cjs')

const DEFAULT_WSL_DISTRO = 'UraniumAgents'
const VALID_EXECUTION_MODES = ['one_go', 'parallel']
const VALID_RUNTIMES = ['windows', 'wsl']
const DEFAULT_WORKSPACE_SETTINGS = {
  executionMode: 'one_go',
  quotaThreshold: 10,
  defaultWslDistro: DEFAULT_WSL_DISTRO,
}
const MAX_QUOTA_THRESHOLD = 95
const DISTRO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const AGENT_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/
const EFFORT_RE = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/

function assertValidAgentKey(agentKey) {
  if (typeof agentKey !== 'string') throw Error('Agent key is required.')
  const trimmed = agentKey.trim()
  if (!AGENT_KEY_RE.test(trimmed)) throw Error('Invalid agent key.')
  return trimmed
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isValidDistroName(name) {
  return typeof name === 'string' && DISTRO_RE.test(name.trim())
}

function normalizeRuntime(value, fallback = 'windows') {
  const cleaned = String(value ?? '').trim().toLowerCase()
  if (VALID_RUNTIMES.includes(cleaned)) return cleaned
  return VALID_RUNTIMES.includes(fallback) ? fallback : 'windows'
}

function normalizeDistro(value, fallback = DEFAULT_WSL_DISTRO) {
  const cleaned = String(value ?? '').trim()
  if (isValidDistroName(cleaned)) return cleaned
  return isValidDistroName(fallback) ? fallback : DEFAULT_WSL_DISTRO
}

function normalizeExecutionMode(value, fallback = DEFAULT_WORKSPACE_SETTINGS.executionMode) {
  const cleaned = String(value ?? '').trim().toLowerCase()
  if (VALID_EXECUTION_MODES.includes(cleaned)) return cleaned
  return VALID_EXECUTION_MODES.includes(fallback) ? fallback : 'one_go'
}

function normalizeQuotaThreshold(value, fallback = DEFAULT_WORKSPACE_SETTINGS.quotaThreshold) {
  if (value === undefined || value === null || typeof value === 'boolean' || typeof value === 'object') {
    return fallback
  }
  if (typeof value === 'string' && value.trim() === '') return fallback
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(0, Math.min(MAX_QUOTA_THRESHOLD, Math.round(num)))
}

function createUserSettingsStore(paths) {
  const settingsDir = paths.userSettingsDir || path.join(paths.userDataDir, 'user_settings')
  const workspaceFile = paths.workspaceSettingsFile || path.join(paths.userDataDir, 'workspace_settings.json')

  function checkedSettingsDir() {
    return assertInside(paths.userDataDir, path.relative(paths.userDataDir, settingsDir))
  }

  function ensureSettingsDir() {
    fs.mkdirSync(checkedSettingsDir(), { recursive: true, mode: 0o700 })
    return settingsDir
  }

  function settingsFilePath(agentKey) {
    const key = assertValidAgentKey(agentKey)
    const fileName = safeSegment(key, 'agent') + '.json'
    return assertInside(checkedSettingsDir(), fileName)
  }

  function getWorkspaceSettings() {
    const raw = readJsonSafe(workspaceFile, null)
    if (!isPlainObject(raw)) {
      const fresh = {
        ...DEFAULT_WORKSPACE_SETTINGS,
        updatedAt: new Date().toISOString(),
      }
      writeJsonAtomic(workspaceFile, fresh)
      return fresh
    }
    return {
      executionMode: normalizeExecutionMode(raw.executionMode),
      quotaThreshold: normalizeQuotaThreshold(raw.quotaThreshold),
      defaultWslDistro: normalizeDistro(raw.defaultWslDistro),
      updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : null,
    }
  }

  function saveWorkspaceSettings(patch = {}) {
    const input = isPlainObject(patch) ? patch : {}
    const current = getWorkspaceSettings()
    if (input.executionMode !== undefined) {
      const mode = String(input.executionMode ?? '').trim().toLowerCase()
      if (!VALID_EXECUTION_MODES.includes(mode)) {
        throw Error('Execution mode must be one_go or parallel.')
      }
    }
    let defaultWslDistro = current.defaultWslDistro
    if (input.defaultWslDistro !== undefined) {
      const candidate = String(input.defaultWslDistro ?? '').trim()
      if (candidate && !isValidDistroName(candidate)) {
        throw Error('Invalid WSL distro name.')
      }
      defaultWslDistro = candidate || DEFAULT_WSL_DISTRO
    }
    const next = {
      executionMode:
        input.executionMode !== undefined
          ? normalizeExecutionMode(input.executionMode, current.executionMode)
          : current.executionMode,
      quotaThreshold:
        input.quotaThreshold !== undefined
          ? normalizeQuotaThreshold(input.quotaThreshold, current.quotaThreshold)
          : current.quotaThreshold,
      defaultWslDistro,
      updatedAt: new Date().toISOString(),
    }
    writeJsonAtomic(workspaceFile, next)
    return next
  }

  function normalizeAgentSettings(agentKey, raw = {}, defaults = {}) {
    const source = isPlainObject(raw) ? raw : {}
    const base = isPlainObject(defaults) ? defaults : {}
    const second = /_Agent_2$/.test(agentKey)
    const runtime = second ? 'wsl' : normalizeRuntime(source.runtime, normalizeRuntime(base.runtime, 'windows'))
    const wslDistro = normalizeDistro(
      source.wslDistro,
      normalizeDistro(base.wslDistro, DEFAULT_WSL_DISTRO),
    )
    const rawColor = typeof source.color === 'string' ? source.color.trim() : ''
    const defaultColor = typeof base.color === 'string' ? base.color.trim() : ''
    const color = isValidHexColor(rawColor)
      ? rawColor
      : isValidHexColor(defaultColor)
        ? defaultColor
        : ''
    const model = typeof source.model === 'string' ? source.model.trim() : String(base.model || '').trim()
    const effort = typeof source.effort === 'string' ? source.effort.trim() : String(base.effort || '').trim()
    const rawSlot = Number(source.accountSlot ?? base.accountSlot)
    const accountSlot = second ? 2 : Number.isInteger(rawSlot) && rawSlot >= 1 ? rawSlot : runtime === 'wsl' ? 2 : 1
    return {
      agentKey: String(agentKey),
      color,
      model: model && MODEL_RE.test(model) ? model : '',
      effort: effort && EFFORT_RE.test(effort) ? effort : '',
      runtime,
      wslDistro,
      accountSlot,
      updatedAt: typeof source.updatedAt === 'string' && source.updatedAt ? source.updatedAt : null,
    }
  }

  function getAgentSettings(agentKey, defaults = {}) {
    const key = assertValidAgentKey(agentKey)
    const file = settingsFilePath(key)
    const raw = readJsonSafe(file, null)
    return normalizeAgentSettings(key, isPlainObject(raw) ? raw : {}, defaults)
  }

  function saveAgentSettings(agentKey, patch = {}) {
    const key = assertValidAgentKey(agentKey)
    const input = isPlainObject(patch) ? patch : {}
    ensureSettingsDir()
    const current = getAgentSettings(key)
    let color = current.color
    if (input.color !== undefined) {
      const candidate = String(input.color ?? '').trim()
      if (candidate && !isValidHexColor(candidate)) {
        throw Error('Use a valid #RRGGBB hex color.')
      }
      color = candidate
    }
    let runtime = current.runtime
    if (input.runtime !== undefined) {
      const candidate = String(input.runtime ?? '').trim().toLowerCase()
      if (!VALID_RUNTIMES.includes(candidate)) {
        throw Error('Runtime must be windows or wsl.')
      }
      if (/_Agent_2$/.test(agentKey) && candidate !== 'wsl') throw Error('Account 2 requires WSL.')
      runtime = candidate
    }
    let wslDistro = current.wslDistro
    if (input.wslDistro !== undefined) {
      const candidate = String(input.wslDistro ?? '').trim()
      if (candidate && !isValidDistroName(candidate)) {
        throw Error('Invalid WSL distro name.')
      }
      wslDistro = candidate || DEFAULT_WSL_DISTRO
    }
    let model = current.model
    if (input.model !== undefined) {
      const candidate = String(input.model ?? '').trim()
      if (candidate && !MODEL_RE.test(candidate)) {
        throw Error('Use a CLI model ID without spaces.')
      }
      model = candidate
    }
    let effort = current.effort
    if (input.effort !== undefined) {
      const candidate = String(input.effort ?? '').trim()
      if (candidate && !EFFORT_RE.test(candidate)) {
        throw Error('Unknown thinking level.')
      }
      effort = candidate
    }
    let accountSlot = current.accountSlot
    if (input.accountSlot !== undefined) {
      const num = Number(input.accountSlot)
      if (!Number.isInteger(num) || num < 1) {
        throw Error('Account slot must be a positive integer.')
      }
      accountSlot = num
    } else if (input.runtime !== undefined && runtime !== current.runtime) {
      accountSlot = runtime === 'wsl' ? 2 : 1
    }
    const next = {
      agentKey: key,
      color,
      model,
      effort,
      runtime,
      wslDistro,
      accountSlot,
      updatedAt: new Date().toISOString(),
    }
    writeJsonAtomic(settingsFilePath(key), next)
    return next
  }

  function listAgentSettings() {
    ensureSettingsDir()
    return fs
      .readdirSync(settingsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => {
        const key = entry.name.slice(0, -5)
        const raw = readJsonSafe(path.join(settingsDir, entry.name), null)
        if (!isPlainObject(raw)) return null
        return normalizeAgentSettings(typeof raw.agentKey === 'string' && raw.agentKey.trim() ? raw.agentKey.trim() : key, raw)
      })
      .filter(Boolean)
      .sort((a, b) => a.agentKey.localeCompare(b.agentKey))
  }

  function deleteAgentSettings(agentKey) {
    if (typeof agentKey !== 'string') return false
    const trimmed = agentKey.trim()
    if (!AGENT_KEY_RE.test(trimmed)) return false
    const file = settingsFilePath(trimmed)
    if (!fs.existsSync(file)) return false
    fs.unlinkSync(file)
    return true
  }

  return {
    settingsDir,
    workspaceFile,
    settingsFilePath,
    getWorkspaceSettings,
    saveWorkspaceSettings,
    getAgentSettings,
    saveAgentSettings,
    listAgentSettings,
    deleteAgentSettings,
  }
}

module.exports = {
  createUserSettingsStore,
  DEFAULT_WORKSPACE_SETTINGS,
  DEFAULT_WSL_DISTRO,
  VALID_EXECUTION_MODES,
  VALID_RUNTIMES,
  isValidDistroName,
  normalizeRuntime,
  normalizeDistro,
  normalizeExecutionMode,
  normalizeQuotaThreshold,
}
