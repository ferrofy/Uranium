const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { randomUUID, createHash } = require('node:crypto')
const { stripVTControlCharacters } = require('node:util')
const { PROVIDERS, COMING_SOON, isValidHexColor, getDefaultColor } = require('../Providers/catalog.cjs')
const { scanSystem, scanWsl, scanAgentRuntime } = require('../Providers/detector.cjs')
const {
  probeStatus,
  fetchQuota,
  fetchModels,
  runAgentTask,
  startInteractiveLogin,
  isQuotaError,
  classifyError,
} = require('../Providers/authRunner.cjs')
const { protectFileWithNative, stopProcessTree } = require('../Providers/silentExec.cjs')
const {
  buildCommandCatalog,
  formatSlashCommand,
  formatPromptSlashCommands,
} = require('../Providers/slashCatalog.cjs')
const { normalizeModels, isModelAvailable, clampEffortToModel, EFFORT_LABELS } = require('../Providers/parsers.cjs')
const { ensureBaseDirs, safeSegment } = require('../Storage/paths.cjs')
const { createUserProfileStore } = require('../Storage/UserProfileStore.cjs')
const {
  createUserSettingsStore,
  DEFAULT_WSL_DISTRO,
  DEFAULT_WORKSPACE_SETTINGS,
  normalizeQuotaThreshold,
} = require('../Storage/UserSettingsStore.cjs')
const { createAgentsRegistryStore } = require('../Storage/AgentsRegistryStore.cjs')
const { createAgentsStateStore } = require('../Storage/AgentsStateStore.cjs')
const { createHistoryStore, NO_PROJECT_ID, deriveChatTitle } = require('../Storage/HistoryStore.cjs')
const { createInstructionsStore } = require('../Storage/InstructionsStore.cjs')
const { createAgentsPvtGuard } = require('../Storage/AgentsPvtGuard.cjs')
const interAgentLog = require('../Storage/InterAgentLog.cjs')
const { nowMs, elapsedMs, formatDuration } = require('./duration.cjs')
const { parseDirectives, stripDirectives } = require('./directives.cjs')
const { createDependencyQueue } = require('./DependencyQueue.cjs')
const { buildAgentPrompt } = require('./promptBuilder.cjs')
const {
  DEFAULT_THRESHOLD_PCT,
  DEFAULT_REFRESH_INTERVAL_MS,
  createHandoffManager,
  extractQuotaSummary,
} = require('./HandoffManager.cjs')
const { getDefaultLoginUrl } = require('../Bridge/loginUrls.cjs')

const ACTIVE_REFRESH_INTERVAL_MS = 60000
const NETWORK_RETRY_DELAY_MS = 60000
const MAX_NETWORK_RETRIES = 10

const SECRET_TOKEN_RE = /(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{22,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[a-zA-Z0-9-]{10,}|glpat-[a-zA-Z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi
const QUERY_SECRET_RE = /([?&](?:access_token|api_key|apikey|token|secret|key|client_secret|password|auth)=)[^&\s"'<>]+/gi
const KV_SECRET_RE = /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?token|auth[_-]?token|github[_-]?token|gh[_-]?token|bearer[_-]?token|client[_-]?secret|password|authorization|x-api-key)["']?\s*[:=]\s*["']?)[^\s"',;}\]]{6,}/gi

function scrubSecrets(raw) {
  return String(raw ?? '')
    .replace(SECRET_TOKEN_RE, '[REDACTED]')
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(QUERY_SECRET_RE, '$1[REDACTED]')
    .replace(KV_SECRET_RE, '$1[REDACTED]')
}

function cleanErrorText(raw) {
  return scrubSecrets(cleanMessageText(raw))
}

function computeRetryInSec(status, nextRetryAt) {
  if (status !== 'retrying' || nextRetryAt === null || nextRetryAt === undefined) return 0
  const ms = typeof nextRetryAt === 'number' ? nextRetryAt : Date.parse(String(nextRetryAt))
  if (!Number.isFinite(ms)) return 0
  return Math.max(0, Math.ceil((ms - Date.now()) / 1000))
}

function loadWslBridge() {
  try {
    return require('../../WSL/wslBridge.cjs')
  } catch {
    return null
  }
}

function cleanMessageText(raw) {
  return stripVTControlCharacters(String(raw ?? '')).trim()
}

function extractLeadingFormattedSlash(text) {
  const match = String(text ?? '').match(/^\s*(\[[a-z0-9_-]+\]\s*\(slashCommand;[a-z0-9_-]+\)|\/[a-z][a-z0-9_-]*)(?=\s|$)/i)
  return match ? match[1] : ''
}

const AGENT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const SHELL_META_RE = /[\0\r\n"&|<>^%!]/
const MAX_HANDOFF_DIRECTIVES = 5
const MAX_HANDOFF_NOTE_LEN = 1000
const MAX_DEP_REQUESTS = 10
const MAX_DEP_OUTPUT_LEN = 16000
const MAX_TOTAL_DEP_OUTPUT_LEN = 48000
const MAX_RETRY_LOG_ENTRIES = 5

function validateProjectDir(dirPath) {
  const cleanPath = String(dirPath ?? '').trim()
  if (!cleanPath || /^(\\\\|\/\/)/.test(cleanPath) || !path.isAbsolute(cleanPath)) return ''
  try {
    const stat = fs.lstatSync(cleanPath)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return ''
    return fs.realpathSync(cleanPath)
  } catch {
    return ''
  }
}

function resolveGitBinary() {
  const candidates = []
  const envPath = String(process.env.PATH || process.env.Path || '')
  const exeName = process.platform === 'win32' ? 'git.exe' : 'git'
  for (const rawDir of envPath.split(path.delimiter)) {
    const dir = rawDir.trim()
    if (!dir || /^(\\\\|\/\/)/.test(dir) || !path.isAbsolute(dir)) continue
    candidates.push(path.join(dir, exeName))
  }
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    candidates.push(
      path.join(pf, 'Git', 'cmd', 'git.exe'),
      path.join(pf, 'Git', 'bin', 'git.exe'),
      path.join(pf86, 'Git', 'cmd', 'git.exe'),
    )
  } else {
    candidates.push('/usr/bin/git', '/usr/local/bin/git')
  }
  for (const candidate of candidates) {
    try {
      const stat = fs.lstatSync(candidate)
      if (stat.isFile() && !stat.isSymbolicLink()) return candidate
    } catch {}
  }
  return ''
}

function detectModifiedFiles(projectPath) {
  const validPath = validateProjectDir(projectPath)
  if (!validPath) return []
  const gitBin = resolveGitBinary()
  if (!gitBin) return []
  const nullDev = process.platform === 'win32' ? 'NUL' : '/dev/null'
  try {
    const res = spawnSync(
      gitBin,
      [
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.useBuiltinFSMonitor=false',
        '-c',
        'core.pager=cat',
        '-c',
        'core.hooksPath=' + nullDev,
        '--no-optional-locks',
        'status',
        '--porcelain',
      ],
      {
        cwd: validPath,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_PAGER: 'cat',
        },
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4000,
      },
    )
    if (res.error || res.status !== 0 || !res.stdout) return []
    return res.stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.slice(2).trim())
      .filter(Boolean)
      .slice(0, 50)
  } catch {
    return []
  }
}

function sleepCancelable(ms, signal) {
  if (signal?.aborted) return Promise.reject(Error('Stopped.'))
  const delay = Number.isFinite(Number(ms)) ? Math.max(0, Number(ms)) : 0
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delay)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Error('Stopped.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function summarizeLine(text, maxLen = 140) {
  const first = cleanMessageText(text).split(/\r?\n/).find((line) => line.trim()) || ''
  return first.trim().slice(0, maxLen)
}

function collectModelEfforts(models) {
  const order = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
  const found = new Set()
  for (const model of Array.isArray(models) ? models : []) {
    for (const level of Array.isArray(model?.levels) ? model.levels : []) {
      const cleaned = String(level || '').trim()
      if (cleaned) found.add(cleaned)
    }
  }
  const sorted = order.filter((level) => found.has(level))
  for (const level of found) {
    if (!sorted.includes(level)) sorted.push(level)
  }
  return sorted.map((id) => ({ id, label: EFFORT_LABELS[id] || id }))
}

function resolveModelChoice(model, effort, catalog) {
  if (!catalog) return { model, effort, selected: null }
  const selected = catalog.find((item) =>
    item.id === model || item.baseId === model || Object.values(item.variants || {}).includes(model),
  ) || (!model && catalog.find((item) => item.default))
  if (!selected) return { model: '', effort: '', selected: null }
  const variants = selected.variants || {}
  const variant = Object.keys(variants).find((level) => variants[level] === model)
  const level = effort ? clampEffortToModel(effort, selected) : variant || ''
  return {
    model: variants[level] || (model ? selected.id : ''),
    effort: level,
    selected,
  }
}

function createAgentEngine({
  paths,
  version = '1.0.0',
  api = {},
  waitTimeoutMs = 120000,
  refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS,
  networkRetryMs = NETWORK_RETRY_DELAY_MS,
  maxNetworkRetries = MAX_NETWORK_RETRIES,
  enableRefreshTimer = true,
  onChanged = () => {},
  onEvent = () => {},
  onOpenUrl = () => {},
}) {
  ensureBaseDirs(paths)

  const profileStore = createUserProfileStore(paths, version)
  const userSettingsStore = createUserSettingsStore(paths)
  const registryStore = createAgentsRegistryStore(paths, { userSettingsStore })
  const stateStore = createAgentsStateStore(paths, registryStore)
  const historyStore = createHistoryStore(paths)
  const instructionsStore = createInstructionsStore(paths)
  const pvtGuard = createAgentsPvtGuard({
    protectFile: (filePath, locked) => protectFileWithNative(paths.silentRunnerExe, filePath, locked),
  })

  const scanner = api.scanSystem || scanSystem
  const wslScanner = api.scanWsl || scanWsl
  const runtimeScanner = api.scanAgentRuntime || scanAgentRuntime
  const probeFn = api.probeStatus || probeStatus
  const quotaFn = api.fetchQuota || fetchQuota
  const modelsFn = api.fetchModels || fetchModels
  const runTaskFn = api.runAgentTask || runAgentTask
  const loginFn = api.startInteractiveLogin || startInteractiveLogin
  const wslBridge = api.wslBridge || loadWslBridge()
  const effectiveNetworkRetryMs =
    Number.isFinite(Number(networkRetryMs)) && Number(networkRetryMs) >= 0
      ? Math.max(50, Number(networkRetryMs))
      : NETWORK_RETRY_DELAY_MS
  const effectiveMaxNetworkRetries =
    Number.isFinite(Number(maxNetworkRetries)) && Number(maxNetworkRetries) >= 0
      ? Math.floor(Number(maxNetworkRetries))
      : MAX_NETWORK_RETRIES

  let systemCheck = scanner()
  let wslStatus = null
  let wslPaused = false
  let wslEpoch = 0
  const wslSystemChecks = new Map()
  const modelsCache = new Map()
  const workByChat = new Map()
  const chatPvtCoordinators = new Map()
  let projects = historyStore.loadProjects()
  const activeRuns = new Map()
  const finishingRuns = new Map()
  let runSeq = 0
  const activeLogins = new Map()
  const loginUrlWaiters = new Map()
  const runtimeStatus = new Map()
  const effectiveRefreshIntervalMs =
    Number.isFinite(Number(refreshIntervalMs)) && Number(refreshIntervalMs) > 0
      ? Number(refreshIntervalMs)
      : DEFAULT_REFRESH_INTERVAL_MS
  const handoffManager = createHandoffManager({ refreshIntervalMs: effectiveRefreshIntervalMs })
  let idleRefreshTimer = null
  let activeRefreshTimer = null
  let isRefreshing = false
  let disposed = false

  function currentRefreshIntervalMs() {
    return activeRuns.size > 0 ? ACTIVE_REFRESH_INTERVAL_MS : effectiveRefreshIntervalMs
  }

  function startIdleRefreshTimer() {
    if (!enableRefreshTimer || disposed || idleRefreshTimer) return
    idleRefreshTimer = setInterval(() => {
      if (disposed || activeRuns.size > 0) return
      refreshTokensNow().catch(() => {})
    }, effectiveRefreshIntervalMs)
    idleRefreshTimer.unref?.()
  }

  function stopIdleRefreshTimer() {
    if (idleRefreshTimer) {
      clearInterval(idleRefreshTimer)
      idleRefreshTimer = null
    }
  }

  function startActiveRefreshTimer() {
    if (!enableRefreshTimer || disposed || activeRefreshTimer) return
    activeRefreshTimer = setInterval(() => {
      if (disposed || activeRuns.size === 0) {
        stopActiveRefreshTimer()
        return
      }
      refreshTokensNow().catch(() => {})
    }, ACTIVE_REFRESH_INTERVAL_MS)
    activeRefreshTimer.unref?.()
  }

  function stopActiveRefreshTimer() {
    if (activeRefreshTimer) {
      clearInterval(activeRefreshTimer)
      activeRefreshTimer = null
    }
  }

  function syncRefreshMode() {
    if (disposed) return
    const working = activeRuns.size > 0
    const nextInterval = working ? ACTIVE_REFRESH_INTERVAL_MS : effectiveRefreshIntervalMs
    if (working) {
      stopIdleRefreshTimer()
      startActiveRefreshTimer()
    } else {
      stopActiveRefreshTimer()
      startIdleRefreshTimer()
    }
    handoffManager.updateNextRefresh(Date.now() + nextInterval)
  }

  startIdleRefreshTimer()

  function dispose() {
    disposed = true
    stopIdleRefreshTimer()
    stopActiveRefreshTimer()
    for (const [chatId, run] of [...activeRuns.entries()]) {
      run.stopped = true
      activeRuns.delete(chatId)
      if (run.done) finishingRuns.set(chatId, run)
      run.controller.abort()
      run.queue.resetAll()
    }
    for (const agentKey of [...activeLogins.keys()]) {
      cancelLogin(agentKey)
    }
    for (const agentKey of [...loginUrlWaiters.keys()]) {
      resolveLoginUrlWaiters(agentKey, '')
    }
  }

  function emitChanged() {
    try {
      onChanged()
    } catch {}
  }

  function emitEvent(payload) {
    try {
      onEvent({ ...payload, at: new Date().toISOString() })
    } catch {}
  }

  function getWorkspaceSettings() {
    return userSettingsStore.getWorkspaceSettings()
  }

  function saveWorkspaceSettings(patch = {}) {
    const saved = userSettingsStore.saveWorkspaceSettings(patch)
    emitChanged()
    return saved
  }

  function getSystemEntry(providerId) {
    return systemCheck.find((item) => item.provider === providerId) || null
  }

  function getRuntimeSystemEntry(agent) {
    if (agent?.runtime === 'wsl') {
      const distro = agent.wslDistro || getWorkspaceSettings().defaultWslDistro || DEFAULT_WSL_DISTRO
      const list = wslSystemChecks.get(distro)
      if (Array.isArray(list)) {
        return list.find((item) => item.provider === agent.provider) || null
      }
      return null
    }
    return getSystemEntry(agent?.provider)
  }

  function sameRuntime(a, b) {
    if (!a || !b || a.provider !== b.provider || a.runtime !== b.runtime) return false
    return a.runtime !== 'wsl' ||
      (a.wslDistro || DEFAULT_WSL_DISTRO).toLowerCase() === (b.wslDistro || DEFAULT_WSL_DISTRO).toLowerCase()
  }

  function resetChangedRuntime(previous, next) {
    if (!previous || sameRuntime(previous, next)) return
    cancelLogin(previous.agentKey)
    modelsCache.delete(previous.agentKey)
    runtimeStatus.delete(previous.agentKey)
  }

  function requireActiveWsl() {
    if (wslPaused || disposed) throw Error('WSL is stopped. Choose Start WSL to reconnect.')
  }

  async function stopWsl() {
    if (!wslBridge?.stopWsl) throw Error('WSL bridge is unavailable.')
    wslPaused = true
    wslEpoch++
    wslSystemChecks.clear()
    const wslKeys = new Set(registryStore.load().map(withAgentSettings)
      .filter(a => a.runtime === 'wsl').map(a => a.agentKey))
    for (const [id, run] of activeRuns) {
      if ([...run.agentKeys].some(key => wslKeys.has(key))) stopRun(run.projectId, id)
    }
    for (const key of wslKeys) {
      cancelLogin(key)
      runtimeStatus.delete(key)
      modelsCache.delete(key)
    }
    wslStatus = null
    emitChanged()
    await wslBridge.stopWsl({ all: true })
  }

  async function startWsl() {
    if (!wslPaused) return
    await wslBridge.resumeWsl()
    if (disposed) return
    wslEpoch++
    wslPaused = false
    emitChanged()
    await getWslStatus({ probe: true })
    await refreshAll()
  }

  async function ensureRuntimeSystemEntry(agent) {
    if (agent?.runtime === 'wsl') requireActiveWsl()
    const cached = getRuntimeSystemEntry(agent)
    if (agent?.runtime !== 'wsl' && cached) return cached
    const native = entry => entry?.provider === agent.provider && entry.runtime === 'wsl' &&
      entry.installed && entry.nativeLinux && !entry.isWindowsInterop && entry.path?.startsWith('/') &&
      !/^\/mnt\/[a-z]\//i.test(entry.path) && (!entry.wslDistro || entry.wslDistro.toLowerCase() === agent.wslDistro.toLowerCase())
    if (agent.runtime === 'wsl' && native(cached)) return cached
    if (agent?.runtime === 'wsl') {
      try {
        const epoch = wslEpoch
        const scanned = await runtimeScanner(agent)
        if (epoch !== wslEpoch || disposed) return null
        if (scanned) {
          if (!native(scanned)) return { ...scanned, path: null, installed: false }
          const entries = wslSystemChecks.get(agent.wslDistro) || []
          wslSystemChecks.set(agent.wslDistro, [...entries.filter((entry) => entry.provider !== agent.provider), scanned])
          return scanned
        }
      } catch {}
      return null
    }
    return scanner().find((item) => item.provider === agent?.provider) || null
  }

  function getRuntime(agentKey) {
    if (!runtimeStatus.has(agentKey)) {
      runtimeStatus.set(agentKey, {
        status: null,
        currentTask: '',
        waitingFor: null,
        connecting: false,
        input: '',
        output: '',
        startedAt: null,
        elapsedMs: 0,
        retryAttempt: 0,
        nextRetryAt: null,
        retryInSec: 0,
        lastError: '',
      })
    }
    return runtimeStatus.get(agentKey)
  }

  function loginSnapshot(agentKey) {
    const login = activeLogins.get(agentKey)
    if (!login) return null
    return {
      url: login.url || '',
      code: login.code || '',
      awaitingCode: Boolean(login.awaitingCode),
    }
  }

  function computeHealth(windows) {
    if (!Array.isArray(windows) || !windows.length) return null
    return [...windows].sort((a, b) => (a.left ?? 100) - (b.left ?? 100))[0]
  }

  function resolveAgentColor(agent) {
    const saved = userSettingsStore.getAgentSettings(agent.agentKey, {
      color: agent.color,
      model: agent.model,
      effort: agent.effort,
      runtime: agent.runtime,
      wslDistro: agent.wslDistro,
    })
    if (isValidHexColor(saved.color)) return saved.color
    if (isValidHexColor(agent.color)) return agent.color
    return getDefaultColor(agent.provider)
  }

  function getAgentQuota(agent, thresholdOverride) {
    const state = stateStore.getState(agent)
    const ws = getWorkspaceSettings()
    const thresholdPct = Number.isFinite(Number(thresholdOverride))
      ? Number(thresholdOverride)
      : Number.isFinite(Number(ws.quotaThreshold))
        ? Number(ws.quotaThreshold)
        : Number.isFinite(Number(agent.thresholdPct))
          ? Number(agent.thresholdPct)
          : DEFAULT_THRESHOLD_PCT
    return {
      state,
      quota: extractQuotaSummary({
        windows: state.windows,
        thresholdPct,
      }),
    }
  }

  function serializeHandoffState(raw) {
    if (!raw || typeof raw !== 'object') return null
    let updatedAt = null
    if (typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0) {
      updatedAt = new Date(raw.updatedAt).toISOString()
    } else if (typeof raw.updatedAt === 'string' && raw.updatedAt.trim()) {
      updatedAt = raw.updatedAt
    }
    const raceStatus = !raw.raceStatus || raw.raceStatus === 'idle' ? 'none' : raw.raceStatus
    return {
      state: raw.state || 'active',
      projectId: raw.projectId || null,
      chatId: raw.chatId || null,
      filePath: raw.filePath || null,
      fileName: raw.fileName || null,
      fromAgentKey: raw.fromAgentKey || null,
      toAgentKey: raw.toAgentKey || null,
      reason: raw.reason || null,
      pendingPrompt: raw.pendingPrompt || null,
      tasks: Array.isArray(raw.tasks) ? [...raw.tasks] : [],
      doneTasks: Array.isArray(raw.doneTasks) ? [...raw.doneTasks] : [],
      modifiedFiles: Array.isArray(raw.modifiedFiles) ? [...raw.modifiedFiles] : [],
      nextRefreshAt: Number.isFinite(raw.nextRefreshAt) ? raw.nextRefreshAt : null,
      nextResetAt: Number.isFinite(raw.nextResetAt) ? raw.nextResetAt : null,
      refreshIntervalMs: Number.isFinite(raw.refreshIntervalMs) ? raw.refreshIntervalMs : effectiveRefreshIntervalMs,
      updatedAt,
      claimToken: raw.claimToken || null,
      raceStatus,
    }
  }

  function getHandoffState(projectId) {
    return serializeHandoffState(handoffManager.getState(projectId))
  }

  function buildAgentRecord(agent) {
    const settings = userSettingsStore.getAgentSettings(agent.agentKey, {
      color: agent.color,
      model: agent.model,
      effort: agent.effort,
      runtime: agent.runtime,
      wslDistro: agent.wslDistro,
    })
    const runtime = settings.runtime || agent.runtime || 'windows'
    const wslDistro = settings.wslDistro || agent.wslDistro || DEFAULT_WSL_DISTRO
    const color = isValidHexColor(settings.color)
      ? settings.color
      : isValidHexColor(agent.color)
        ? agent.color
        : getDefaultColor(agent.provider)
    const { model, effort, selected } = resolveModelChoice(
      settings.model ?? agent.model ?? '', settings.effort ?? agent.effort ?? '', modelsCache.get(agent.agentKey),
    )
    const { state, quota } = getAgentQuota({ ...agent, runtime, wslDistro })
    const sys = getRuntimeSystemEntry({ ...agent, runtime, wslDistro })
    const rt = getRuntime(agent.agentKey)
    const asleep = runtime === 'wsl' && wslPaused
    const installed = Boolean(!asleep && sys?.installed)
    const wslReady = runtime === 'wsl' ? Boolean(installed && sys?.path && !sys.isWindowsInterop) : undefined
    const roles = registryStore.readRolesFromTask(agent)
    const role = roles.join(', ')
    const unlockedModels = modelsCache.get(agent.agentKey) || []
    const efforts = collectModelEfforts(selected ? [selected] : [])
    const maxEffort = selected?.maxEffort || (efforts.length ? efforts[efforts.length - 1].id : '')
    let status = asleep ? 'offline' : rt.status
    if (!status) {
      status = state.connected ? 'idle' : 'offline'
    }
    const elapsed =
      rt.startedAt && (status === 'running' || status === 'waiting' || status === 'retrying')
        ? Math.max(0, Date.now() - rt.startedAt)
        : rt.elapsedMs || 0
    return {
      agentKey: agent.agentKey,
      provider: agent.provider,
      providerName: agent.providerName,
      color,
      agentFolder: agent.agentFolder,
      label: agent.label,
      role,
      roles,
      pos: agent.pos,
      runtime,
      wslDistro,
      ...(runtime === 'wsl' ? { wslReady } : {}),
      thresholdPct: quota.thresholdPct,
      creditsLeftPct: quota.creditsLeftPct,
      fiveHourWindow: quota.fiveHourWindow,
      weeklyWindow: quota.weeklyWindow,
      usageWindow: quota.usageWindow,
      belowThreshold: quota.belowThreshold,
      nextResetAt: quota.nextResetAt,
      agentDataDir: agent.agentDataDir,
      dataDir: agent.dataDir,
      authMethod: agent.authMethod,
      installed,
      path: sys?.path || null,
      connected: !asleep && state.connected,
      identity: state.identity,
      accountLabel: state.accountLabel,
      lastVerifiedAt: state.lastVerifiedAt,
      explicitLoggedOut: state.explicitLoggedOut,
      authError: state.authError,
      status,
      currentTask: rt.currentTask || '',
      waitingFor: rt.waitingFor || null,
      input: rt.input || '',
      output: rt.output || '',
      startedAt: rt.startedAt ? new Date(rt.startedAt).toISOString() : null,
      elapsedMs: elapsed,
      retryAttempt: rt.retryAttempt || 0,
      nextRetryAt: rt.nextRetryAt || null,
      retryInSec: status === 'retrying' ? computeRetryInSec(status, rt.nextRetryAt) : 0,
      lastError: rt.lastError || '',
      model: model && selected ? selected.id : model,
      effort,
      availableModels: unlockedModels,
      models: unlockedModels,
      availableEfforts: efforts,
      efforts,
      maxEffort,
      windows: state.windows,
      health: state.connected ? computeHealth(state.windows) : null,
      stale: state.stale,
      connecting: Boolean(rt.connecting),
      defaultLoginUrl: runtime === 'wsl' ? '' : getDefaultLoginUrl(agent.provider),
      login: loginSnapshot(agent.agentKey),
    }
  }

  function getAgents() {
    return registryStore
      .load()
      .map(buildAgentRecord)
      .sort((a, b) => (a.pos ?? 999) - (b.pos ?? 999) || String(a.agentKey).localeCompare(String(b.agentKey)))
  }

  function getHandoffAgents(thresholdOverride) {
    const rawList = registryStore.load()
    const createdMap = new Map(rawList.map((item) => [item.agentKey, item.createdAt]))
    return rawList
      .map((item) => {
        const rec = buildAgentRecord(item)
        if (Number.isFinite(Number(thresholdOverride))) {
          const nextQ = extractQuotaSummary({
            windows: rec.windows,
            thresholdPct: Number(thresholdOverride),
          })
          rec.thresholdPct = nextQ.thresholdPct
          rec.creditsLeftPct = nextQ.creditsLeftPct
          rec.belowThreshold = nextQ.belowThreshold
        }
        return rec
      })
      .sort((a, b) => (a.pos ?? 999) - (b.pos ?? 999) || String(a.agentKey).localeCompare(String(b.agentKey)))
      .map((record) => ({ ...record, createdAt: createdMap.get(record.agentKey) || null }))
  }

  function findAgent(agentKey) {
    const list = registryStore.load()
    const raw = registryStore.findByKey(list, agentKey)
    return raw ? withAgentSettings(raw) : null
  }

  function withAgentSettings(raw) {
    const settings = userSettingsStore.getAgentSettings(raw.agentKey, {
      color: raw.color,
      model: raw.model,
      effort: raw.effort,
      runtime: raw.runtime,
      wslDistro: raw.wslDistro,
    })
    return {
      ...raw,
      color: isValidHexColor(settings.color) ? settings.color : raw.color,
      model: settings.model ?? raw.model ?? '',
      effort: settings.effort ?? raw.effort ?? '',
      runtime: settings.runtime || raw.runtime || 'windows',
      wslDistro: settings.wslDistro || raw.wslDistro || DEFAULT_WSL_DISTRO,
    }
  }

  function isNoProject(proj) {
    return Boolean(proj && (proj.isNoProject || proj.id === NO_PROJECT_ID || !proj.path))
  }

  function findProject(projectId) {
    if (projectId === NO_PROJECT_ID) {
      return projects.find((item) => item.id === NO_PROJECT_ID || item.isNoProject) || null
    }
    if (projectId !== undefined && projectId !== null && String(projectId).trim() !== '') {
      return projects.find((item) => item.id === projectId) || null
    }
    return projects.find((item) => !isNoProject(item)) || projects[0] || null
  }

  function findChatSummary(project, chatId) {
    if (!project) return null
    return project.chats.find((item) => item.chatId === chatId) || null
  }

  function buildWorkSnapshotForChat(chatId, detail) {
    const liveMap = workByChat.get(chatId)
    const persisted = Array.isArray(detail?.work) ? detail.work : []
    const persistedMap = new Map(persisted.map((item) => [item.agentId || item.agentKey, item]))
    const agents = getAgents()
    const entries = []
    for (const agent of agents) {
      const live = liveMap?.get(agent.agentKey) || null
      const saved = persistedMap.get(agent.agentKey) || null
      const source = live || saved
      const fallbackStatus = agent.connected ? 'idle' : 'offline'
      const oldStatus = source?.status
      const interrupted = !activeRuns.has(chatId) && !finishingRuns.has(chatId) &&
        ['running', 'waiting', 'retrying'].includes(oldStatus)
      const status = interrupted ? fallbackStatus : oldStatus || fallbackStatus
      const startedAt = source?.startedAt || null
      const startMs = startedAt ? Date.parse(startedAt) : NaN
      const activeTiming = status === 'running' || status === 'waiting' || status === 'retrying'
      const elapsed =
        activeTiming && Boolean(live) && Number.isFinite(startMs)
          ? Math.max(0, Date.now() - startMs)
          : Number(source?.elapsedMs || 0)
      const retryAt = source?.retryAt || null
      entries.push({
        agentId: agent.agentKey,
        agentKey: agent.agentKey,
        name: agent.label || agent.agentKey,
        provider: agent.provider,
        color: agent.color,
        runtime: source?.runtime || agent.runtime || 'windows',
        wslDistro: source?.wslDistro || agent.wslDistro || DEFAULT_WSL_DISTRO,
        status,
        currentTask: interrupted ? 'Interrupted' : source?.currentTask || '',
        input: source?.input || '',
        output: source?.output || '',
        model: source?.model ?? agent.model ?? '',
        effort: source?.effort ?? agent.effort ?? '',
        quotaPercent: agent.creditsLeftPct ?? null,
        startedAt,
        elapsedMs: elapsed,
        retryAt,
        retryAttempt: Number(source?.retryAttempt || 0),
        retryInSec: activeTiming && Boolean(live) ? computeRetryInSec(status, retryAt) : 0,
        error: source?.error ? cleanErrorText(source.error) : '',
      })
    }
    return entries
  }

  function updateWorkEntry(chatId, detail, agent, patch = {}) {
    if (!workByChat.has(chatId)) {
      const seeded = new Map()
      if (Array.isArray(detail?.work)) {
        for (const item of detail.work) {
          const key = item?.agentKey || item?.agentId
          if (key) seeded.set(key, { ...item })
        }
      }
      workByChat.set(chatId, seeded)
    }
    const chatMap = workByChat.get(chatId)
    const prev = chatMap.get(agent.agentKey) || {
      agentId: agent.agentKey,
      agentKey: agent.agentKey,
      name: agent.label || agent.agentKey,
      provider: agent.provider,
      color: resolveAgentColor(agent),
      runtime: agent.runtime || 'windows',
      wslDistro: agent.wslDistro || DEFAULT_WSL_DISTRO,
      status: 'idle',
      currentTask: '',
      input: '',
      output: '',
      model: agent.model || '',
      effort: agent.effort || '',
      quotaPercent: getAgentQuota(agent).quota.creditsLeftPct ?? null,
      startedAt: null,
      elapsedMs: 0,
      retryAt: null,
      retryAttempt: 0,
      retryInSec: 0,
      error: '',
    }
    const next = {
      ...prev,
      ...patch,
      name: agent.label || agent.agentKey,
      color: resolveAgentColor(agent),
      runtime: patch.runtime !== undefined ? patch.runtime : prev.runtime || agent.runtime || 'windows',
      wslDistro: patch.wslDistro !== undefined ? patch.wslDistro : prev.wslDistro || agent.wslDistro || DEFAULT_WSL_DISTRO,
      model: patch.model ?? prev.model ?? agent.model ?? '',
      effort: patch.effort ?? prev.effort ?? agent.effort ?? '',
      quotaPercent:
        patch.quotaPercent !== undefined
          ? patch.quotaPercent
          : getAgentQuota(agent).quota.creditsLeftPct ?? prev.quotaPercent ?? null,
    }
    chatMap.set(agent.agentKey, next)
    if (detail) {
      detail.work = [...chatMap.values()]
    }
    return next
  }

  function getWork(projectId, chatId) {
    if (!chatId) {
      return getAgents().map((agent) => ({
        agentId: agent.agentKey,
        agentKey: agent.agentKey,
        name: agent.label || agent.agentKey,
        provider: agent.provider,
        color: agent.color,
        runtime: agent.runtime || 'windows',
        wslDistro: agent.wslDistro || DEFAULT_WSL_DISTRO,
        status: agent.status,
        currentTask: agent.currentTask || '',
        input: agent.input || '',
        output: agent.output || '',
        model: agent.model || '',
        effort: agent.effort || '',
        quotaPercent: agent.creditsLeftPct ?? null,
        startedAt: agent.startedAt || null,
        elapsedMs: agent.elapsedMs || 0,
        retryAt: agent.nextRetryAt || null,
        retryAttempt: agent.retryAttempt || 0,
        retryInSec: agent.retryInSec || 0,
        error: agent.lastError || '',
      }))
    }
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    const detail = historyStore.loadChatDetail(proj, summary)
    return buildWorkSnapshotForChat(chatId, detail)
  }

  function getView() {
    const ws = getWorkspaceSettings()
    return {
      profile: profileStore.load(),
      systemCheck,
      comingSoon: COMING_SOON,
      agents: getAgents(),
      projects,
      roles: registryStore.listRoles(),
      handoff: getHandoffState(),
      executionMode: ws.executionMode,
      quotaThreshold: ws.quotaThreshold,
      workspaceSettings: ws,
      wsl: wslStatus,
      wslPaused,
      nextRefreshAt: handoffManager.getNextRefreshAt(),
      refreshIntervalMs: effectiveRefreshIntervalMs,
      activeRefreshIntervalMs: ACTIVE_REFRESH_INTERVAL_MS,
      refreshMode: activeRuns.size > 0 ? 'active' : 'idle',
    }
  }

  function checkSystem() {
    systemCheck = scanner()
    emitChanged()
    return systemCheck
  }

  async function getWslStatus(options = {}) {
    requireActiveWsl()
    const epoch = wslEpoch
    const distro = options.distro || getWorkspaceSettings().defaultWslDistro || DEFAULT_WSL_DISTRO
    if (!wslBridge || typeof wslBridge.checkStatus !== 'function') {
      wslStatus = {
        available: false,
        distro,
        distroExists: false,
        ready: false,
        state: '',
        version: 0,
        workspaceAccessible: false,
        wslWorkspacePath: '',
        hasWslConfMetadata: false,
        setupHint: 'WSL bridge unavailable.',
        error: 'WSL bridge unavailable.',
      }
      emitChanged()
      return wslStatus
    }
    const result = await wslBridge.checkStatus({
      distro,
      cliName: options.cliName || '',
      workspacePath: options.workspacePath || '',
      probe: options.probe !== false,
    })
    if (epoch !== wslEpoch) return wslStatus
    wslStatus = result
    emitChanged()
    return wslStatus
  }

  async function checkWslSystem(distro) {
    requireActiveWsl()
    const epoch = wslEpoch
    const targetDistro = distro || getWorkspaceSettings().defaultWslDistro || DEFAULT_WSL_DISTRO
    const results = await wslScanner(targetDistro)
    if (epoch !== wslEpoch) return []
    wslSystemChecks.set(targetDistro, results)
    emitChanged()
    return results
  }

  async function setupWsl(options = {}) {
    const distro = options.distro || getWorkspaceSettings().defaultWslDistro || DEFAULT_WSL_DISTRO
    const status = await getWslStatus({ distro, probe: true })
    const scripts = wslBridge?.getScriptPaths ? wslBridge.getScriptPaths() : null
    return { status, scripts }
  }

  function validateWslLoginCwd(rawCwd) {
    const clean = String(rawCwd ?? '').trim()
    if (!clean) return ''
    if (SHELL_META_RE.test(clean) || /^(\\\\|\/\/)/.test(clean)) {
      throw Error('Invalid WSL working directory.')
    }
    const valid = validateProjectDir(clean)
    if (!valid) throw Error('Invalid WSL working directory.')
    const lowerValid = process.platform === 'win32' ? valid.toLowerCase() : valid
    const allowed = projects.some((proj) => {
      if (isNoProject(proj)) return false
      const projDir = validateProjectDir(proj.path)
      if (!projDir) return false
      return (process.platform === 'win32' ? projDir.toLowerCase() : projDir) === lowerValid
    })
    if (!allowed) throw Error('WSL working directory must match a registered project.')
    return valid
  }

  async function loginWslAccount(options = {}) {
    requireActiveWsl()
    if (!wslBridge || typeof wslBridge.launchLoginInWsl !== 'function') {
      throw Error('WSL bridge is unavailable.')
    }
    const agent = options.agentKey ? findAgent(options.agentKey) : null
    if (options.agentKey && !agent) throw Error('Agent not found.')
    const distro =
      options.distro || agent?.wslDistro || getWorkspaceSettings().defaultWslDistro || DEFAULT_WSL_DISTRO
    const provider = options.provider || agent?.provider || 'agy'
    const savedTarget = agent?.runtime === 'wsl' && provider === agent.provider &&
      distro.toLowerCase() === agent.wslDistro.toLowerCase()
    if ((agent || options.interactive === false) && !savedTarget) {
      throw Error('Save the WSL agent and distro before signing in from Uranium.')
    }
    if (savedTarget && options.interactive !== true) {
      return signIn(agent.agentKey, options.method || '')
    }
    const safeCwd = validateWslLoginCwd(options.cwd)
    const launched = await wslBridge.launchLoginInWsl({
      distro,
      provider,
      interactive: true,
      cwd: safeCwd,
    })
    if (launched?.launched && savedTarget && sameRuntime(agent, findAgent(agent.agentKey))) {
      const previous = stateStore.getState(agent)
      if (previous.explicitLoggedOut) stateStore.saveState(agent, { ...previous, explicitLoggedOut: false })
    }
    emitChanged()
    return { launched: Boolean(launched?.launched), distro, provider }
  }

  function completeOnboarding() {
    const profile = profileStore.markOnboarded()
    emitChanged()
    return profile
  }

  function resetUser() {
    const profile = profileStore.reset()
    emitChanged()
    return profile
  }

  async function refreshQuota(agent, cliPath) {
    try {
      const windows = await quotaFn(agent, cliPath, paths.writableRoot)
      if (Array.isArray(windows) && windows.length) {
        if (!sameRuntime(agent, findAgent(agent.agentKey)) || stateStore.getState(agent).explicitLoggedOut) return
        stateStore.updateWindows(agent, windows)
        return
      }
    } catch {}
  }

  async function refreshAll({ rescan = true } = {}) {
    if (isRefreshing) return getView()
    isRefreshing = true
    try {
      if (rescan) systemCheck = scanner()
      const ws = getWorkspaceSettings()
      const rawList = registryStore.load().map(withAgentSettings)
      const hasWslAgent = rawList.some((item) => item.runtime === 'wsl')
      if (!wslPaused && (hasWslAgent || rescan)) {
        getWslStatus({ distro: ws.defaultWslDistro, probe: false }).catch(() => {})
      }
      if (!wslPaused && hasWslAgent && rescan) {
        const distros = [...new Set(rawList.filter((item) => item.runtime === 'wsl').map((item) => item.wslDistro || ws.defaultWslDistro))]
        await Promise.all(distros.map((distro) => checkWslSystem(distro).catch(() => {})))
      }
      await Promise.all(
        rawList.map(async (agent) => {
          if (agent.runtime === 'wsl' && wslPaused) return
          const epoch = wslEpoch
          const state = stateStore.getState(agent)
          if (state.explicitLoggedOut || (!state.connected && !(rescan && agent.runtime === 'wsl'))) return
          const sys = await ensureRuntimeSystemEntry(agent)
          if (!sameRuntime(agent, findAgent(agent.agentKey))) return
          if (!sys?.path) {
            stateStore.recordProbeResult(agent, null, sys?.error || 'CLI not detected.')
            return
          }
          try {
            const result = await probeFn(agent, sys.path, paths.writableRoot)
            if ((agent.runtime === 'wsl' && epoch !== wslEpoch) || !sameRuntime(agent, findAgent(agent.agentKey))) return
            const latestState = stateStore.getState(agent)
            if (latestState.explicitLoggedOut) return
            if (result && result.identity) {
              stateStore.recordProbeResult(agent, result)
              await refreshQuota(agent, sys.path)
              if (!sameRuntime(agent, findAgent(agent.agentKey))) return
              if (!modelsCache.has(agent.agentKey)) {
                listModels(agent.agentKey).catch(() => {})
              }
              const { quota } = getAgentQuota(agent)
              for (const run of activeRuns.values()) {
                run.quotaWatchers.get(agent.agentKey)?.(quota.creditsLeftPct)
              }
              if (quota.belowThreshold) {
                emitEvent({
                  type: 'quota-low',
                  agentKey: agent.agentKey,
                  name: agent.label || agent.agentKey,
                  provider: agent.provider,
                  color: resolveAgentColor(agent),
                  runtime: agent.runtime || 'windows',
                  quotaPercent: quota.creditsLeftPct,
                  creditsLeftPct: quota.creditsLeftPct,
                  thresholdPct: quota.thresholdPct,
                })
              }
            } else {
              stateStore.recordProbeResult(agent, null)
            }
          } catch (err) {
            if ((agent.runtime === 'wsl' && epoch !== wslEpoch) || !sameRuntime(agent, findAgent(agent.agentKey))) return
            const latestState = stateStore.getState(agent)
            if (latestState.explicitLoggedOut) return
            stateStore.recordProbeResult(agent, null, cleanErrorText(err?.message))
          }
        }),
      )
      handoffManager.updateNextRefresh(Date.now() + currentRefreshIntervalMs())
      emitChanged()
      return getView()
    } finally {
      isRefreshing = false
    }
  }

  function appendHandoffLog(proj, chatId, payload) {
    if (!proj || !chatId) return
    const summary = findChatSummary(proj, chatId)
    if (!summary) return
    interAgentLog.appendEntry(historyStore.chatDir(proj, summary), payload)
  }

  function handoffDirectories(proj, chatId) {
    const summary = chatId && findChatSummary(proj, chatId)
    const fallbackDir = summary ? historyStore.chatDir(proj, summary) : ''
    const projectPath = isNoProject(proj) ? fallbackDir : validateProjectDir(proj.path)
    return { projectPath, fallbackDir }
  }

  function triggerHandoff({
    projectId,
    chatId,
    fromAgentKey,
    reason,
    tasks,
    doneTasks,
    modifiedFiles,
    notes,
    originalGoal,
    pendingPrompt,
    instructions,
    planning,
  } = {}) {
    const proj = findProject(projectId)
    if (!proj) throw Error('Project not found.')
    const ws = getWorkspaceSettings()
    const handoffAgents = getHandoffAgents(ws.quotaThreshold)
    let triggerAgent = null
    if (fromAgentKey) {
      triggerAgent = handoffAgents.find((item) => item.agentKey === fromAgentKey) || null
      if (!triggerAgent) throw Error('Agent not found.')
    } else {
      triggerAgent =
        handoffAgents.find((item) => proj.selectedAgents.includes(item.agentKey) && item.connected) ||
        handoffAgents.find((item) => item.connected) ||
        handoffAgents[0] ||
        null
    }
    const { projectPath, fallbackDir } = handoffDirectories(proj, chatId)
    const detectedFiles = Array.isArray(modifiedFiles) ? modifiedFiles :
      isNoProject(proj) ? [] : detectModifiedFiles(projectPath)
    const evalResult = handoffManager.evaluateAndHandle({
      projectId: proj.id,
      projectPath,
      fallbackDir,
      chatId: chatId || null,
      triggerAgent,
      agents: handoffAgents,
      tasks,
      doneTasks,
      modifiedFiles: detectedFiles,
      notes,
      originalGoal: originalGoal || pendingPrompt,
      pendingPrompt,
      instructions,
      planning,
      reason,
      force: true,
      sequential: ws.executionMode === 'one_go',
    })
    const serialized = serializeHandoffState(evalResult.state)
    if (evalResult.action === 'handoff') {
      appendHandoffLog(proj, chatId || evalResult.state.chatId, {
        from: triggerAgent?.agentKey || 'System',
        to: evalResult.toAgent?.agentKey || 'All',
        order: 'Quota Handoff',
        result: 'Handoff',
        agentKey: triggerAgent?.agentKey || 'System',
        subject: 'Quota Handoff',
        toAgent: evalResult.toAgent?.agentKey || 'None',
        type: 'Handoff',
        provider: triggerAgent?.providerName || 'Uranium',
        role: triggerAgent?.role || 'Coordinator',
        status: 'Running',
        priority: 'High',
        filesTouched: evalResult.state.fileName ? [evalResult.state.fileName] : ['Continue.md'],
        summary: summarizeLine(evalResult.state.reason || 'Handoff triggered'),
        message: evalResult.handoffPrompt || evalResult.state.reason || 'Handoff triggered.',
      })
      emitEvent({
        type: 'handoff',
        projectId: proj.id,
        chatId: evalResult.state.chatId,
        agentKey: triggerAgent?.agentKey || null,
        fromAgentKey: evalResult.state.fromAgentKey,
        toAgentKey: evalResult.toAgent?.agentKey || null,
        fileName: evalResult.state.fileName,
        filePath: evalResult.filePath || null,
        status: serialized.raceStatus,
        handoff: serialized,
      })
    } else if (evalResult.action === 'stopped') {
      appendHandoffLog(proj, chatId || evalResult.state.chatId, {
        from: triggerAgent?.agentKey || 'System',
        to: 'All',
        order: 'Stopped — All Agents Low',
        result: 'Blocked',
        agentKey: triggerAgent?.agentKey || 'System',
        subject: 'Stopped — All Agents Low',
        toAgent: 'All',
        type: 'Error',
        provider: triggerAgent?.providerName || 'Uranium',
        role: triggerAgent?.role || 'Coordinator',
        status: 'Blocked',
        priority: 'Blocking',
        filesTouched: evalResult.state.fileName ? [evalResult.state.fileName] : ['Stopped.md'],
        summary: summarizeLine(evalResult.state.reason || 'All agents below threshold'),
        message: evalResult.state.reason || 'All agents are at or below token threshold.',
      })
      emitEvent({
        type: 'stopped',
        projectId: proj.id,
        chatId: evalResult.state.chatId,
        agentKey: triggerAgent?.agentKey || null,
        fromAgentKey: evalResult.state.fromAgentKey,
        toAgentKey: null,
        fileName: evalResult.state.fileName,
        filePath: evalResult.filePath || null,
        status: serialized.raceStatus,
        handoff: serialized,
      })
    }
    emitChanged()
    return {
      action: evalResult.action,
      toAgentKey: evalResult.toAgent?.agentKey || null,
      filePath: evalResult.filePath || null,
      handoffPrompt: evalResult.handoffPrompt || '',
      handoff: serialized,
    }
  }

  async function refreshTokensNow(projectId) {
    await refreshAll()
    const ws = getWorkspaceSettings()
    const targetProjects = projectId ? projects.filter((item) => item.id === projectId) : projects
    let anyChanged = false

    for (const proj of targetProjects) {
      const current = handoffManager.getState(proj.id)
      if (current.state !== 'stopped' && current.state !== 'handoff') continue
      if (current.chatId && (activeRuns.has(current.chatId) || finishingRuns.has(current.chatId))) continue
      const handoffAgents = getHandoffAgents(current.runOptions?.quotaThreshold ?? ws.quotaThreshold)
      const res = handoffManager.resolveOnRefresh({
        projectId: proj.id,
        ...handoffDirectories(proj, current.chatId),
        agents: handoffAgents,
      })
      if (res.action !== 'resume' && res.action !== 'original_recovered') continue
      anyChanged = true
      const serialized = serializeHandoffState(res.state)
      const targetKey = res.toAgent?.agentKey || serialized.toAgentKey || null
      const subject =
        res.action === 'resume' ? 'Resumed From Stopped.md' : 'Original Agent Recovered'
      appendHandoffLog(proj, res.state.chatId, {
        from: targetKey || 'System',
        to: targetKey || 'All',
        order: subject,
        result: 'Running',
        agentKey: targetKey || 'System',
        subject,
        toAgent: targetKey || 'All',
        type: 'Handoff',
        provider: res.toAgent?.providerName || 'Uranium',
        role: res.toAgent?.role || 'Coordinator',
        status: 'Running',
        priority: 'High',
        filesTouched: res.state.fileName ? [res.state.fileName] : ['Continue.md'],
        summary: summarizeLine(res.state.reason || subject),
        message: res.handoffPrompt || res.state.reason || subject,
      })
      emitEvent({
        type: 'handoff',
        action: res.action,
        projectId: proj.id,
        chatId: res.state.chatId,
        agentKey: targetKey,
        fromAgentKey: res.state.fromAgentKey,
        toAgentKey: targetKey,
        fileName: res.state.fileName,
        filePath: res.filePath || res.state.filePath || null,
        status: serialized.raceStatus,
        handoff: serialized,
      })

      if (res.action === 'resume' && res.toAgent && res.state.chatId) {
        const chatSummary = findChatSummary(proj, res.state.chatId)
        const sys = await ensureRuntimeSystemEntry(res.toAgent)
        const agentState = stateStore.getState(res.toAgent)
        if (chatSummary && sys?.path && agentState.connected && !activeRuns.has(chatSummary.chatId) && !finishingRuns.has(chatSummary.chatId)) {
          const claim = handoffManager.claimHandoff({
            projectId: proj.id,
            agentKey: res.toAgent.agentKey,
            claimToken: res.state.claimToken,
          })
          if (claim.ok) {
            const handoffContext = {
              fileName: claim.state.fileName,
              filePath: claim.state.filePath,
              fromAgentKey: claim.state.fromAgentKey,
              reason: claim.state.reason,
              claimToken: claim.state.claimToken,
              doneTasks: claim.state.doneTasks,
              notes: claim.state.notes,
            }
            const options = claim.state.runOptions
            const continuationPrompt =
              claim.state.originalGoal || claim.state.pendingPrompt || res.handoffPrompt || 'Continue pending tasks.'
            dispatchPrompt(
              {
                projectId: proj.id,
                chatId: chatSummary.chatId,
                mode: 'common',
                prompt: continuationPrompt,
                access: options?.access || proj.access || 'plan',
                executionMode: options?.executionMode,
                quotaThreshold: options?.quotaThreshold,
                restrictToTargets: options?.restrictToTargets,
                targetAgents: [res.toAgent.agentKey],
              },
              { handoffContext, targetAgents: options?.targetAgents },
            ).catch(() => {})
          }
        }
      }
    }

    if (activeRuns.size > 0) {
      handoffManager.updateNextRefresh(Date.now() + ACTIVE_REFRESH_INTERVAL_MS)
    }
    if (anyChanged) emitChanged()
    return {
      view: getView(),
      handoff: getHandoffState(projectId),
    }
  }

  function resolveLoginUrlWaiters(agentKey, url = '') {
    const waiters = loginUrlWaiters.get(agentKey)
    if (!waiters) return
    loginUrlWaiters.delete(agentKey)
    for (const finish of waiters) finish(url)
  }

  function waitForLoginUrl(agentKey, timeoutMs = 4000) {
    const active = activeLogins.get(agentKey)
    if (!active) return Promise.resolve('')
    if (active.url) return Promise.resolve(active.url)
    return new Promise((resolve) => {
      const finish = (url) => {
        clearTimeout(timer)
        resolve(url || activeLogins.get(agentKey)?.url || '')
      }
      const timer = setTimeout(() => {
        const list = loginUrlWaiters.get(agentKey) || []
        const next = list.filter((item) => item !== finish)
        if (next.length) loginUrlWaiters.set(agentKey, next)
        else loginUrlWaiters.delete(agentKey)
        resolve(activeLogins.get(agentKey)?.url || '')
      }, timeoutMs)
      const list = loginUrlWaiters.get(agentKey) || []
      list.push(finish)
      loginUrlWaiters.set(agentKey, list)
    })
  }

  async function completeInteractiveLogin(agent, sysPath, loginHandle, requestedMethod) {
    const rt = getRuntime(agent.agentKey)
    let loginError = null
    try {
      await loginHandle.done
    } catch (err) {
      loginError = err
    } finally {
      if (activeLogins.get(agent.agentKey) === loginHandle.state) {
        activeLogins.delete(agent.agentKey)
      }
      resolveLoginUrlWaiters(agent.agentKey, loginHandle.state.url || '')
      emitChanged()
    }
    if (loginHandle.state.canceled || rt !== runtimeStatus.get(agent.agentKey) || !sameRuntime(agent, findAgent(agent.agentKey))) {
      throw Error('Sign-in canceled.')
    }
    let result = null
    try {
      result = await probeFn(agent, sysPath, paths.writableRoot)
    } catch {}
    if (loginHandle.state.canceled || rt !== runtimeStatus.get(agent.agentKey) || !sameRuntime(agent, findAgent(agent.agentKey))) {
      throw Error('Sign-in canceled.')
    }
    if (!result || !result.identity) {
      if (loginError) throw Error(cleanErrorText(loginError.message || 'Sign-in failed.'))
      throw Error('Could not verify ' + agent.providerName + ' sign-in yet. Finish login and retry.')
    }
    modelsCache.delete(agent.agentKey)
    const nextState = stateStore.markSignedIn(agent, {
      identity: result.identity,
      accountLabel: result.accountLabel || result.identity,
      authMethod:
        requestedMethod === 'system' || requestedMethod === 'browser' ? requestedMethod : agent.authMethod,
      windows: result.windows || [],
    })
    rt.status = 'idle'
    emitEvent({
      type: 'agent-auth',
      agentKey: agent.agentKey,
      name: agent.label || agent.agentKey,
      provider: agent.provider,
      color: resolveAgentColor(agent),
      runtime: agent.runtime || 'windows',
      status: 'idle',
    })
    emitChanged()
    listModels(agent.agentKey).catch(() => {})
    return nextState
  }

  function startManagedLogin(agent, sysPath, requestedMethod, suppressOpenUrl) {
    const rt = getRuntime(agent.agentKey)
    rt.connecting = true
    const loginHandle = loginFn(agent, sysPath, paths.writableRoot, requestedMethod, {
      onUpdate: (nextState) => {
        if (nextState?.url) resolveLoginUrlWaiters(agent.agentKey, nextState.url)
        emitChanged()
      },
      onOpenUrl: (url) => {
        if (url) resolveLoginUrlWaiters(agent.agentKey, url)
        if (!suppressOpenUrl) onOpenUrl(url)
      },
    })
    activeLogins.set(agent.agentKey, loginHandle.state)
    if (loginHandle.state?.url) resolveLoginUrlWaiters(agent.agentKey, loginHandle.state.url)
    emitChanged()
    return loginHandle
  }

  async function signIn(agentKey, method = '') {
    const agent = findAgent(agentKey)
    if (!agent) throw Error('Agent not found.')
    const rt = getRuntime(agent.agentKey)
    if (rt.connecting) throw Error('Sign-in already in progress.')
    rt.connecting = true
    emitChanged()
    try {
      const sys = await ensureRuntimeSystemEntry(agent)
      if (rt !== runtimeStatus.get(agent.agentKey)) throw Error('Sign-in canceled.')
      if (!sys?.path) {
        if (sys?.error) throw Error(sys.error)
        throw Error(
          agent.providerName +
            (agent.runtime === 'wsl' ? ' CLI is not installed in WSL ' + agent.wslDistro + '.' : ' CLI is not installed. Download it first.'),
        )
      }
      const requestedMethod = String(method || '').trim().toLowerCase()
      const shouldProbeFirst = requestedMethod === 'system' || (!requestedMethod && agent.authMethod === 'system')
      let result = null
      if (shouldProbeFirst) {
        try {
          result = await probeFn(agent, sys.path, paths.writableRoot)
        } catch {}
      }
      if (rt !== runtimeStatus.get(agent.agentKey) || !sameRuntime(agent, findAgent(agent.agentKey))) {
        throw Error('Sign-in canceled.')
      }
      if (result && result.identity) {
        modelsCache.delete(agent.agentKey)
        const nextState = stateStore.markSignedIn(agent, {
          identity: result.identity,
          accountLabel: result.accountLabel || result.identity,
          authMethod: requestedMethod === 'system' ? 'system' : agent.authMethod,
          windows: result.windows || [],
        })
        rt.status = 'idle'
        emitEvent({
          type: 'agent-auth',
          agentKey: agent.agentKey,
          name: agent.label || agent.agentKey,
          provider: agent.provider,
          color: resolveAgentColor(agent),
          runtime: agent.runtime || 'windows',
          status: 'idle',
        })
        emitChanged()
        listModels(agent.agentKey).catch(() => {})
        return nextState
      }
      const loginHandle = startManagedLogin(agent, sys.path, requestedMethod, requestedMethod === 'copy')
      return await completeInteractiveLogin(agent, sys.path, loginHandle, requestedMethod)
    } catch (err) {
      const existing = stateStore.getState(agent)
      if (!existing.connected && rt === runtimeStatus.get(agent.agentKey) && sameRuntime(agent, findAgent(agent.agentKey))) {
        stateStore.recordProbeResult(agent, null, cleanErrorText(err?.message))
      }
      throw err
    } finally {
      rt.connecting = false
      emitChanged()
    }
  }

  async function prepareLoginLink(agentKey, { start = true, timeoutMs = 4000 } = {}) {
    const agent = findAgent(agentKey)
    if (!agent) throw Error('Agent not found.')
    const defaultUrl = agent.runtime === 'wsl' ? '' : getDefaultLoginUrl(agent.provider)
    const existing = activeLogins.get(agent.agentKey)
    if (existing?.url) {
      return {
        url: existing.url,
        code: existing.code || '',
        live: true,
        defaultUrl,
      }
    }
    const rt = getRuntime(agent.agentKey)
    const sys = await ensureRuntimeSystemEntry(agent)
    if (rt !== runtimeStatus.get(agent.agentKey) || !sameRuntime(agent, findAgent(agent.agentKey))) {
      throw Error('Sign-in canceled.')
    }
    if (agent.runtime === 'wsl' && (!sys?.path || sys.isWindowsInterop || sys.nativeLinux === false || !sys.path.startsWith('/'))) {
      throw Error(sys?.error || 'Install the native Linux ' + agent.providerName + ' CLI in ' + agent.wslDistro + '.')
    }
    if ((!start && agent.runtime !== 'wsl') || !sys?.path) {
      return {
        url: defaultUrl,
        code: '',
        live: false,
        defaultUrl,
      }
    }
    if (!start && !rt.connecting && agent.runtime === 'wsl') throw Error('Start WSL sign-in before copying the link.')
    if (!activeLogins.get(agent.agentKey) && !rt.connecting) {
      try {
        const loginHandle = startManagedLogin(agent, sys.path, 'copy', true)
        completeInteractiveLogin(agent, sys.path, loginHandle, 'copy')
          .catch((err) => {
            if (!loginHandle.state.canceled && rt === runtimeStatus.get(agent.agentKey) && sameRuntime(agent, findAgent(agent.agentKey))) {
              const saved = stateStore.getState(agent)
              if (!saved.connected) stateStore.recordProbeResult(agent, null, cleanErrorText(err?.message))
            }
          })
          .finally(() => {
            rt.connecting = false
            emitChanged()
          })
      } catch (err) {
        rt.connecting = false
        emitChanged()
        if (agent.runtime === 'wsl') throw err
        return {
          url: defaultUrl,
          code: '',
          live: false,
          defaultUrl,
        }
      }
    }
    await waitForLoginUrl(agent.agentKey, timeoutMs)
    if (rt !== runtimeStatus.get(agentKey) || !sameRuntime(agent, findAgent(agentKey))) throw Error('Sign-in canceled.')
    const active = activeLogins.get(agent.agentKey)
    const liveUrl = active?.url || ''
    if (agent.runtime === 'wsl' && !liveUrl) throw Error('No live WSL login link yet. Retry Copy Link or use Account 2 Login in Setup.')
    return {
      url: liveUrl || defaultUrl,
      code: active?.code || '',
      live: Boolean(liveUrl),
      defaultUrl,
    }
  }

  function cancelLogin(agentKey) {
    const login = activeLogins.get(agentKey)
    if (!login) return false
    login.canceled = true
    const rt = runtimeStatus.get(agentKey)
    if (rt) runtimeStatus.set(agentKey, { ...rt, connecting: false })
    stopProcessTree(login.proc)
    activeLogins.delete(agentKey)
    resolveLoginUrlWaiters(agentKey, '')
    emitChanged()
    return true
  }

  function getLoginUrl(agentKey) {
    const live = activeLogins.get(agentKey)?.url || ''
    if (live) return live
    const agent = findAgent(agentKey)
    return agent && agent.runtime !== 'wsl' ? getDefaultLoginUrl(agent.provider) : ''
  }

  function getLoginLinkInfo(agentKey) {
    const agent = findAgent(agentKey)
    if (!agent) return { url: '', code: '', live: false, defaultUrl: '' }
    const active = activeLogins.get(agent.agentKey)
    const defaultUrl = agent.runtime === 'wsl' ? '' : getDefaultLoginUrl(agent.provider)
    const liveUrl = active?.url || ''
    return {
      url: liveUrl || defaultUrl,
      code: active?.code || '',
      live: Boolean(liveUrl),
      defaultUrl,
    }
  }

  function submitLoginCode(agentKey, code) {
    const login = activeLogins.get(agentKey)
    const cleanCode = String(code ?? '').trim()
    if (!login?.proc?.stdin?.writable || login.proc.stdin.destroyed) {
      throw Error('No sign-in is waiting for a code.')
    }
    if (!cleanCode || /[\r\n]/.test(cleanCode) || cleanCode.length > 512) {
      throw Error('Enter a valid verification code.')
    }
    login.proc.stdin.write(cleanCode + '\n')
    login.awaitingCode = false
    emitChanged()
    return true
  }

  function logout(agentKey) {
    const agent = findAgent(agentKey)
    if (!agent) throw Error('Agent not found.')
    cancelLogin(agentKey)
    modelsCache.delete(agentKey)
    runtimeStatus.delete(agentKey)
    const state = stateStore.markExplicitLogout(agent)
    const rt = getRuntime(agent.agentKey)
    rt.status = 'offline'
    rt.currentTask = ''
    rt.waitingFor = null
    rt.retryAttempt = 0
    rt.nextRetryAt = null
    rt.retryInSec = 0
    for (const proj of projects) {
      proj.selectedAgents = proj.selectedAgents.filter((key) => key !== agentKey)
    }
    historyStore.saveProjects(projects)
    emitEvent({
      type: 'agent-auth',
      agentKey: agent.agentKey,
      name: agent.label || agent.agentKey,
      provider: agent.provider,
      color: resolveAgentColor(agent),
      runtime: agent.runtime || 'windows',
      status: 'offline',
    })
    emitChanged()
    return state
  }

  function createAgent(payload = {}) {
    const {
      provider,
      name,
      role,
      roles,
      color,
      thresholdPct,
      runtime,
      wslDistro,
      model,
      effort,
      taskMd,
    } = payload
    const { agent } = registryStore.createAgent({
      provider,
      name,
      role,
      roles,
      color,
      thresholdPct,
      runtime,
      wslDistro,
      model,
      effort,
      taskMd,
    })
    stateStore.saveState(agent, {
      connected: false,
      explicitLoggedOut: false,
      authMethod: agent.authMethod,
      identity: '',
      accountLabel: '',
    })
    emitChanged()
    return {
      agent: buildAgentRecord(agent),
      agents: getAgents(),
    }
  }

  function updateAgent(payload = {}) {
    const {
      agentKey,
      label,
      role,
      roles,
      color,
      pos,
      thresholdPct,
      runtime,
      wslDistro,
      model,
      effort,
    } = payload
    const previous = findAgent(agentKey)
    const { agent } = registryStore.updateAgent({
      agentKey,
      label,
      role,
      roles,
      color,
      pos,
      thresholdPct,
      runtime,
      wslDistro,
      model,
      effort,
    })
    const settingsPatch = {}
    if (color !== undefined) settingsPatch.color = color
    if (model !== undefined) settingsPatch.model = model
    if (effort !== undefined) settingsPatch.effort = effort
    if (runtime !== undefined) settingsPatch.runtime = runtime
    if (wslDistro !== undefined) settingsPatch.wslDistro = wslDistro
    if (Object.keys(settingsPatch).length) {
      userSettingsStore.saveAgentSettings(agent.agentKey, settingsPatch)
    }
    resetChangedRuntime(previous, agent)
    emitChanged()
    return buildAgentRecord(agent)
  }

  function assertValidAgentKey(agentKey, requireRegistered = false) {
    const clean = typeof agentKey === 'string' ? agentKey.trim() : ''
    if (!clean || !AGENT_KEY_RE.test(clean)) throw Error('Invalid agent key.')
    if (requireRegistered && !registryStore.findByKey(registryStore.load(), clean)) {
      throw Error('Agent not found.')
    }
    return clean
  }

  function getAgentSettings(agentKey) {
    const cleanKey = assertValidAgentKey(agentKey)
    const agent = findAgent(cleanKey)
    if (!agent) return userSettingsStore.getAgentSettings(cleanKey)
    return userSettingsStore.getAgentSettings(cleanKey, {
      color: agent.color,
      model: agent.model,
      effort: agent.effort,
      runtime: agent.runtime,
      wslDistro: agent.wslDistro,
    })
  }

  function saveAgentSettings(agentKey, patch = {}) {
    const cleanKey = assertValidAgentKey(agentKey, true)
    const previous = findAgent(cleanKey)
    const saved = userSettingsStore.saveAgentSettings(cleanKey, patch)
    const existing = registryStore.findByKey(registryStore.load(), cleanKey)
    if (existing) {
      registryStore.updateAgent({
        agentKey: cleanKey,
        ...(patch.color !== undefined ? { color: saved.color } : {}),
        ...(patch.model !== undefined ? { model: saved.model } : {}),
        ...(patch.effort !== undefined ? { effort: saved.effort } : {}),
        ...(patch.runtime !== undefined ? { runtime: saved.runtime } : {}),
        ...(patch.wslDistro !== undefined ? { wslDistro: saved.wslDistro } : {}),
      })
    }
    resetChangedRuntime(previous, { ...previous, ...saved })
    emitChanged()
    return saved
  }

  function reorderAgents(orderedKeys) {
    registryStore.reorderAgents(orderedKeys)
    emitChanged()
    return getAgents()
  }

  function listRoles() {
    return registryStore.listRoles()
  }

  function addRole(role) {
    const roles = registryStore.addRole(role)
    emitChanged()
    return roles
  }

  function editRole(oldRole, newRole) {
    registryStore.editRole(oldRole, newRole)
    emitChanged()
    return {
      roles: registryStore.listRoles(),
      agents: getAgents(),
    }
  }

  function deleteRole(role) {
    registryStore.deleteRole(role)
    emitChanged()
    return {
      roles: registryStore.listRoles(),
      agents: getAgents(),
    }
  }

  function removeAgent(agentKey) {
    cancelLogin(agentKey)
    resolveLoginUrlWaiters(agentKey, '')
    registryStore.removeAgent(agentKey)
    stateStore.deleteState(agentKey)
    userSettingsStore.deleteAgentSettings(agentKey)
    modelsCache.delete(agentKey)
    runtimeStatus.delete(agentKey)
    for (const chatMap of workByChat.values()) {
      chatMap.delete(agentKey)
    }
    for (const proj of projects) {
      proj.selectedAgents = proj.selectedAgents.filter((key) => key !== agentKey)
    }
    historyStore.saveProjects(projects)
    emitChanged()
    return getAgents()
  }

  function getTaskMd(agentKey) {
    return registryStore.readTaskMd(agentKey)
  }

  function saveTaskMd(agentKey, content) {
    const saved = registryStore.saveTaskMd(agentKey, content)
    emitChanged()
    return saved
  }

  function listInstructions() {
    return instructionsStore.listScopes(getAgents())
  }

  function readInstruction(scope, id) {
    return instructionsStore.readInstruction(scope, id)
  }

  function saveInstruction(scope, id, content, options) {
    const saved = instructionsStore.saveInstruction(scope, id, content, options)
    emitChanged()
    return saved
  }

  function linkInstructionFile(scope, id, localPath, mode = 'link') {
    const linked = instructionsStore.linkLocalFile(scope, id, localPath, mode)
    emitChanged()
    return linked
  }

  function unlinkInstructionFile(scope, id) {
    const unlinked = instructionsStore.unlinkLocalFile(scope, id)
    emitChanged()
    return unlinked
  }

  async function listModels(agentKey) {
    const agent = findAgent(agentKey)
    if (!agent || !stateStore.getState(agent).connected) return []
    const accountRuntime = getRuntime(agentKey)
    const sys = await ensureRuntimeSystemEntry(agent)
    if (!sys?.path) return modelsCache.get(agentKey) || []
    const raw = await modelsFn(agent, sys.path, paths.writableRoot)
    if (accountRuntime !== runtimeStatus.get(agentKey) ||
      !sameRuntime(agent, findAgent(agentKey)) || !stateStore.getState(agent).connected) return []
    const unlocked = (Array.isArray(raw) ? raw : []).filter(isModelAvailable)
    const normalized = unlocked.length && unlocked.every((item) => item.baseId && Array.isArray(item.levels))
      ? unlocked
      : normalizeModels(agent.provider, unlocked)
    modelsCache.set(agentKey, normalized)
    emitChanged()
    return normalized
  }

  function getCommands(prefix, query, agentKeyOrProvider) {
    const rawPrefix = String(prefix ?? '').trim()
    const rawQuery = String(query ?? '').trim()
    let agents = getAgents()
    if (agentKeyOrProvider) {
      const needle = String(agentKeyOrProvider).trim().toLowerCase()
      const filtered = agents.filter(
        (item) => item.agentKey.toLowerCase() === needle || item.provider.toLowerCase() === needle,
      )
      if (filtered.length) agents = filtered
    }
    if (!rawQuery) return buildCommandCatalog(agents, rawPrefix)
    if (/^[/@$#]/.test(rawQuery)) return buildCommandCatalog(agents, rawQuery)
    if (/^[/@$#]$/.test(rawPrefix)) return buildCommandCatalog(agents, rawPrefix + rawQuery)
    return buildCommandCatalog(agents, rawQuery)
  }

  function formatCommand(provider, command, args = '') {
    return formatSlashCommand(provider, command, args)
  }

  function addProject(rootPath, name) {
    const proj = historyStore.createProject(projects, { rootPath, name })
    emitChanged()
    return proj
  }

  function selectProject(projectId) {
    const proj = projects.find((item) => item.id === projectId)
    if (!proj) throw Error('Project not found.')
    projects = [proj, ...projects.filter((item) => item.id !== projectId)]
    historyStore.saveProjects(projects)
    emitChanged()
    return proj
  }

  function removeProject(projectId) {
    const target = projects.find((item) => item.id === projectId)
    if (!target) throw Error('Project not found.')
    if (isNoProject(target)) throw Error('No Project cannot be removed.')
    const realCount = projects.filter((item) => !isNoProject(item)).length
    if (realCount <= 1) throw Error('Keep at least one project.')
    for (const chat of target.chats || []) {
      const active = activeRuns.get(chat.chatId)
      const finishing = finishingRuns.get(chat.chatId)
      if (active) active.deleted = true
      if (finishing) finishing.deleted = true
      if (active) stopRun(target.id, chat.chatId)
      workByChat.delete(chat.chatId)
    }
    handoffManager.markCompleted({ projectId: target.id })
    projects = projects.filter((item) => item.id !== projectId)
    historyStore.saveProjects(projects)
    emitChanged()
    return projects
  }

  function toggleAgent(projectId, agentKey) {
    const proj = findProject(projectId)
    if (!proj) throw Error('Project not found.')
    if (!findAgent(agentKey)) throw Error('Agent not found.')
    if (proj.selectedAgents.includes(agentKey)) {
      proj.selectedAgents = proj.selectedAgents.filter((key) => key !== agentKey)
    } else {
      proj.selectedAgents = [...proj.selectedAgents, agentKey]
    }
    historyStore.saveProjects(projects)
    emitChanged()
    return proj.selectedAgents
  }

  function createChat(projectId, title) {
    const proj = findProject(projectId)
    if (!proj) throw Error('Project not found.')
    const created = historyStore.createChat(projects, proj, title)
    emitChanged()
    return {
      ...created.detail,
      communication: [],
      agentsPvt: pvtGuard.listAllAgents(historyStore.chatDir(proj, created.summary), getAgents()),
      work: buildWorkSnapshotForChat(created.summary.chatId, created.detail),
    }
  }

  function renameChat(projectId, chatId, title) {
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    if (activeRuns.has(chatId) || finishingRuns.has(chatId)) throw Error('Stop the active run before renaming this chat.')
    const res = historyStore.renameChat(projects, proj, summary, title)
    emitChanged()
    return res
  }

  function deleteChat(projectId, chatId) {
    const proj = findProject(projectId)
    if (!proj) throw Error('Project not found.')
    if (!findChatSummary(proj, chatId)) throw Error('Chat not found.')
    const active = activeRuns.get(chatId)
    const finishing = finishingRuns.get(chatId)
    const affectedAgents = new Set()
    for (const [key, runtime] of runtimeStatus) {
      if (runtime.chatId === chatId) affectedAgents.add(key)
    }
    if (active) {
      active.deleted = true
      for (const key of active.agentKeys || []) affectedAgents.add(key)
    }
    if (finishing) {
      finishing.deleted = true
      for (const key of finishing.agentKeys || []) affectedAgents.add(key)
    }
    if (active) stopRun(proj.id, chatId)
    for (const key of affectedAgents) {
      const rt = runtimeStatus.get(key)
      if (rt?.chatId === chatId) {
        rt.chatId = null
        rt.input = ''
        rt.output = ''
        rt.elapsedMs = 0
        rt.startedAt = null
        rt.status = 'idle'
        rt.currentTask = 'Stopped'
        rt.waitingFor = null
        rt.retryAttempt = 0
        rt.nextRetryAt = null
        rt.retryInSec = 0
        rt.lastError = ''
      }
    }
    workByChat.delete(chatId)
    if (handoffManager.getState(proj.id).chatId === chatId) {
      handoffManager.markCompleted({ projectId: proj.id })
    }
    historyStore.deleteChat(projects, proj, chatId)
    emitChanged()
    return true
  }

  function getChat(projectId, chatId) {
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    const detail = historyStore.loadChatDetail(proj, summary)
    const chatDir = historyStore.chatDir(proj, summary)
    return {
      ...detail,
      communication: interAgentLog.readEntries(chatDir),
      agentsPvt: pvtGuard.listAllAgents(chatDir, getAgents()),
      work: buildWorkSnapshotForChat(chatId, detail),
    }
  }

  function getInterAgentLog(projectId, chatId) {
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    const dir = historyStore.chatDir(proj, summary)
    const raw = interAgentLog.readLog(dir)
    const entries = interAgentLog.readEntries(dir)
    return { raw, entries }
  }

  function listAgentsPvt(projectId, chatId) {
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    return pvtGuard.listAllAgents(historyStore.chatDir(proj, summary), getAgents())
  }

  function readAgentPvt(projectId, chatId, agentKey) {
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    return pvtGuard.readFile(historyStore.chatDir(proj, summary), agentKey)
  }

  function getChatPvtCoordinator(chatDir) {
    const key = path.resolve(chatDir)
    if (!chatPvtCoordinators.has(key)) {
      chatPvtCoordinators.set(key, {
        count: 0,
        batchActors: new Set(),
        baseSnapshot: null,
        writesChain: Promise.resolve(),
      })
    }
    return { key, state: chatPvtCoordinators.get(key) }
  }

  function snapshotPvtFileRecord(filePath) {
    try {
      const stat = fs.lstatSync(filePath)
      if (!stat.isFile() || stat.isSymbolicLink()) return null
      const content = fs.readFileSync(filePath)
      return {
        filePath,
        hash: createHash('sha256').update(content).digest('hex'),
        content,
      }
    } catch {
      return null
    }
  }

  async function coordinatePvt(chatDir, operation) {
    const { key, state } = getChatPvtCoordinator(chatDir)
    const run = state.writesChain.then(() => operation(state))
    const tail = run.catch(() => {})
    state.writesChain = tail
    try {
      return await run
    } finally {
      if (!state.count && state.writesChain === tail && chatPvtCoordinators.get(key) === state) {
        chatPvtCoordinators.delete(key)
      }
    }
  }

  async function writePvtCoordinated(chatDir, ownerAgentKey, actorAgentKey, content, isAlive) {
    const safeContent = scrubSecrets(String(content ?? ''))
    const safeOwner = safeSegment(ownerAgentKey, 'agent')
    return coordinatePvt(chatDir, async (state) => {
      if (!isAlive()) throw Error('Chat not found.')
      const written = await pvtGuard.writeFile(chatDir, ownerAgentKey, actorAgentKey, safeContent, isAlive)
      if (state.baseSnapshot?.files) {
        const rec = snapshotPvtFileRecord(written.path)
        if (rec) state.baseSnapshot.files.set(safeOwner + '.md', rec)
      }
      return written
    })
  }

  async function runGuardedCoordinated(chatDir, actorAgentKey, taskFn, isAlive = () => true) {
    const safeActor = safeSegment(actorAgentKey, 'agent')
    await coordinatePvt(chatDir, async (state) => {
      if (!isAlive()) throw Error('Stopped.')
      if (!state.count) {
        state.baseSnapshot = pvtGuard.captureSnapshot(chatDir, '__none__')
        await pvtGuard.lockForeignFiles(state.baseSnapshot, isAlive)
      }
      state.count += 1
      state.batchActors.add(safeActor)
    })
    let result
    let violations = []
    try {
      if (!isAlive()) throw Error('Stopped.')
      result = await taskFn()
    } finally {
      await coordinatePvt(chatDir, async (state) => {
        state.count -= 1
        if (state.count || !state.baseSnapshot) return
        try {
          if (isAlive()) {
            const verifySnap = {
              ...state.baseSnapshot,
              chatDir,
              actorAgentKeys: [...state.batchActors],
              actorAgentKey: state.batchActors.size === 1 ? [...state.batchActors][0] : '__none__',
            }
            violations = await pvtGuard.verifyAndRestore(verifySnap, isAlive)
          }
        } finally {
          if (isAlive()) {
            await pvtGuard.unlockForeignFiles(state.baseSnapshot, isAlive)
          }
          state.baseSnapshot = null
          state.batchActors.clear()
        }
      })
    }
    return { result, violations }
  }

  async function writeAgentPvt(projectId, chatId, ownerAgentKey, actorAgentKey, content) {
    const proj = findProject(projectId)
    const summary = findChatSummary(proj, chatId)
    if (!summary) throw Error('Chat not found.')
    const originalDir = summary.dirName
    return writePvtCoordinated(historyStore.chatDir(proj, summary), ownerAgentKey, actorAgentKey, content,
      () => findChatSummary(findProject(projectId), chatId)?.dirName === originalDir)
  }

  function buildPvtContext(chatDir, currentAgentKey) {
    const entries = pvtGuard.listAllAgents(chatDir, getAgents())
    const parts = []
    for (const item of entries) {
      if (item.empty || !item.content.trim()) continue
      const label = item.agentKey === currentAgentKey ? item.agentKey + ' (yours)' : item.agentKey + ' (read-only)'
      parts.push('### ' + label + '\n' + scrubSecrets(item.content.slice(0, 800)))
    }
    return parts.join('\n\n')
  }

  function buildStructuredLogContext(chatDir, agentKey, provider, runInputMode, promptId) {
    const entries = interAgentLog.readEntries(chatDir)
    const peerOrdersToHide = new Set([
      'Task Complete',
      'Task Failed',
      'Quota Exhausted',
      'Stopped',
    ])
    const eligible = entries
      .filter((entry) => {
        if (entry.id === promptId || entry.id.startsWith(promptId + '-')) return false
        if (entry.to !== agentKey && entry.to !== 'All') return false
        if (entry.order === 'Per-Agent Prompt') return entry.to === agentKey
        if (runInputMode === 'individual') {
          const isPeer = entry.from !== agentKey && entry.from !== 'User' && entry.from !== 'System'
          if (isPeer && (peerOrdersToHide.has(entry.order) || String(entry.order || '').startsWith('Network Retry'))) {
            return false
          }
        }
        return true
      })
    const relevant = eligible.slice(-20)
    const brief = eligible.findLast(entry => entry.from === 'User' && /^(Common|Per-Agent) Prompt$/.test(entry.order))
    if (brief && !relevant.includes(brief)) relevant.unshift(brief)
    const context = relevant
      .map((entry) => {
        const safeMessage = scrubSecrets(entry.message)
        const body =
          provider && (entry.order === 'Common Prompt' || entry.order === 'Per-Agent Prompt')
            ? formatPromptSlashCommands(provider, safeMessage).replace(/^\s*\[[a-z0-9_-]+\]\s*\(slashCommand;[a-z0-9_-]+\)\s*/i, '')
            : safeMessage
        return '[' + entry.timestamp + '] ' + entry.from + ' -> ' + entry.to + ' | ' + entry.order + ' | ' + entry.result + '\n' + body
      })
      .join('\n\n')
    if (!brief || context.length <= 6000) return context
    const goal = scrubSecrets(brief.message || '').slice(0, 1800)
    return context.slice(-3800) + '\n\nPrevious user brief for reference only:\n' + goal
  }

  function setAgentLive(proj, summary, detail, agent, status, taskText, waitingFor = null, extra = {}, runRecord = null) {
    if (runRecord && (runRecord.deleted || !findChatSummary(proj, summary.chatId))) return
    const agentKey = typeof agent === 'string' ? agent : agent.agentKey
    const agentObj = typeof agent === 'string' ? findAgent(agent) || { agentKey, provider: '', color: '', runtime: 'windows' } : agent
    const rt = getRuntime(agentKey)
    rt.chatId = summary.chatId
    rt.status = status
    rt.currentTask = taskText || ''
    rt.waitingFor = waitingFor || null
    if (extra.input !== undefined) rt.input = String(extra.input ?? '')
    if (extra.output !== undefined) rt.output = String(extra.output ?? '')
    if (extra.startedAt !== undefined) {
      rt.startedAt = typeof extra.startedAt === 'number' ? extra.startedAt : Date.parse(extra.startedAt) || null
    }
    if (extra.elapsedMs !== undefined) rt.elapsedMs = Number(extra.elapsedMs) || 0
    if (extra.retryAttempt !== undefined) rt.retryAttempt = Number(extra.retryAttempt) || 0
    if (extra.nextRetryAt !== undefined) rt.nextRetryAt = extra.nextRetryAt
    if (extra.retryInSec !== undefined) rt.retryInSec = Number(extra.retryInSec) || 0
    if (extra.error !== undefined) rt.lastError = extra.error ? cleanErrorText(extra.error) : ''

    const activeSet = new Set(detail.activeAgents || [])
    if (status === 'running' || status === 'waiting' || status === 'retrying') activeSet.add(agentKey)
    else activeSet.delete(agentKey)
    detail.activeAgents = [...activeSet]
    detail.waitingMap = detail.waitingMap && typeof detail.waitingMap === 'object' ? { ...detail.waitingMap } : {}
    if (waitingFor) detail.waitingMap[agentKey] = waitingFor
    else delete detail.waitingMap[agentKey]

    const workEntry = updateWorkEntry(summary.chatId, detail, agentObj, {
      status,
      currentTask: rt.currentTask,
      ...(extra.input !== undefined ? { input: rt.input } : {}),
      ...(extra.output !== undefined ? { output: rt.output } : {}),
      ...(extra.startedAt !== undefined ? { startedAt: rt.startedAt ? new Date(rt.startedAt).toISOString() : null } : {}),
      ...(extra.elapsedMs !== undefined ? { elapsedMs: rt.elapsedMs } : {}),
      ...(extra.retryAttempt !== undefined ? { retryAttempt: rt.retryAttempt } : {}),
      ...(extra.nextRetryAt !== undefined ? { retryAt: rt.nextRetryAt } : {}),
      ...(extra.retryInSec !== undefined ? { retryInSec: rt.retryInSec } : {}),
      ...(extra.error !== undefined ? { error: rt.lastError } : {}),
      ...(extra.model !== undefined ? { model: extra.model } : {}),
      ...(extra.effort !== undefined ? { effort: extra.effort } : {}),
      ...(extra.runtime !== undefined ? { runtime: extra.runtime } : {}),
      ...(extra.wslDistro !== undefined ? { wslDistro: extra.wslDistro } : {}),
    })

    historyStore.saveChatDetail(projects, proj, summary, detail)
    emitEvent({
      type: 'agent-status',
      projectId: proj.id,
      chatId: summary.chatId,
      agentKey,
      name: workEntry.name,
      provider: workEntry.provider,
      color: workEntry.color,
      runtime: workEntry.runtime,
      status,
      currentTask: rt.currentTask,
      waitingFor: rt.waitingFor,
      input: workEntry.input,
      output: workEntry.output,
      model: workEntry.model,
      effort: workEntry.effort,
      quotaPercent: workEntry.quotaPercent,
      startedAt: workEntry.startedAt,
      elapsedMs: workEntry.elapsedMs,
      retryAttempt: workEntry.retryAttempt,
      nextRetryAt: workEntry.retryAt,
      retryInSec: workEntry.retryInSec,
      error: workEntry.error,
      totalChatDurationMs: detail.totalDurationMs,
    })
    emitChanged()
  }

  function stopRun(projectId, chatId) {
    const run = activeRuns.get(chatId)
    if (!run) return false
    if (projectId && run.projectId && run.projectId !== projectId) return false
    run.stopped = true
    activeRuns.delete(chatId)
    if (run.done) finishingRuns.set(chatId, run)
    run.controller.abort()
    run.queue.resetAll()
    syncRefreshMode()
    emitChanged()
    return true
  }

  async function dispatchPrompt(
    {
      projectId,
      chatId,
      mode = 'common',
      prompt = '',
      promptsByAgent = {},
      targetAgents = [],
      restrictToTargets = false,
      access = 'turbo',
      executionMode,
      quotaThreshold,
    },
    internalOpts = {},
  ) {
    const proj = findProject(projectId)
    if (!proj) throw Error('Project not found.')
    if (!['common', 'individual'].includes(mode)) throw Error('Invalid prompt input mode.')
    const chosenAccess = !isNoProject(proj) && ['turbo', 'edit', 'plan'].includes(access) ? access : 'plan'
    const ws = getWorkspaceSettings()
    const runMode =
      executionMode === 'one_go' || executionMode === 'parallel'
        ? executionMode
        : ws.executionMode || DEFAULT_WORKSPACE_SETTINGS.executionMode
    const effectiveThreshold = normalizeQuotaThreshold(quotaThreshold, ws.quotaThreshold)
    const initialHandoffContext = internalOpts.handoffContext || null
    const effectiveProjectPath = isNoProject(proj) ? '' : validateProjectDir(proj.path)
    if (!isNoProject(proj) && !effectiveProjectPath) throw Error('The project folder is unavailable. Check its path and try again.')

    const uniqueTargets = [...new Set(Array.isArray(targetAgents) ? targetAgents : [])]
    if (!uniqueTargets.length) throw Error('Select at least one agent.')

    const agentsMap = new Map()
    for (const key of uniqueTargets) {
      const agent = findAgent(key)
      if (!agent) throw Error('Unknown agent: ' + key)
      if (agent.runtime === 'wsl') requireActiveWsl()
      const state = stateStore.getState(agent)
      if (!state.connected) throw Error('Sign in to ' + agent.agentKey + ' first.')
      agentsMap.set(key, agent)
    }

    const promptMap = {}
    if (mode === 'common') {
      const text = String(prompt ?? '').replace(/^\r?\n+|\r?\n+$/g, '')
      if (!text.trim()) throw Error('Enter a prompt.')
      for (const key of uniqueTargets) promptMap[key] = text
    } else {
      if (!promptsByAgent || typeof promptsByAgent !== 'object') throw Error('Invalid per-agent prompts.')
      for (const key of uniqueTargets) {
        const text = String(promptsByAgent[key] ?? '').replace(/^\r?\n+|\r?\n+$/g, '')
        if (text.trim()) promptMap[key] = text
      }
      if (!Object.keys(promptMap).length) throw Error('Enter at least one agent prompt.')
    }

    const activeKeys = uniqueTargets
      .filter((key) => promptMap[key])
      .sort((a, b) => {
        const pa = Number.isFinite(Number(agentsMap.get(a)?.pos)) ? Number(agentsMap.get(a).pos) : 999
        const pb = Number.isFinite(Number(agentsMap.get(b)?.pos)) ? Number(agentsMap.get(b).pos) : 999
        return pa - pb || a.localeCompare(b)
      })
    const titleSource = mode === 'common' ? prompt : promptMap[activeKeys[0]] || 'Chat'
    const fallbackTitle = deriveChatTitle(titleSource.replace(/^\s*\\?\[([a-z][\w-]*)\\?\]\s*\\?\(slashCommand;\1\\?\)(?=\s|$)/i, '/$1'))

    if (chatId) {
      if (activeRuns.has(chatId)) throw Error('A run is already active in this chat.')
      if (!findChatSummary(proj, chatId)) throw Error('Chat not found.')
    }
    const pendingFinish = chatId ? finishingRuns.get(chatId) : null
    if (pendingFinish?.done) {
      await pendingFinish.done.catch(() => {})
      if (activeRuns.has(chatId)) throw Error('A run is already active in this chat.')
      if (!findChatSummary(proj, chatId)) throw Error('Chat not found.')
    }

    let summary = chatId ? findChatSummary(proj, chatId) : null
    let detail
    if (!summary) {
      const created = historyStore.createChat(projects, proj, fallbackTitle || 'New Chat')
      summary = created.summary
      detail = created.detail
    } else {
      detail = historyStore.loadChatDetail(proj, summary)
    }

    if (activeRuns.has(summary.chatId)) {
      throw Error('A run is already active in this chat.')
    }

    const currentChatDir = () => historyStore.chatDir(proj, summary)
    const promptId = randomUUID()
    const promptStartedAt = nowMs()
    const baseTotalMs = Number(detail.totalDurationMs) || 0
    const userDisplayText =
      mode === 'common'
        ? String(prompt).replace(/^\r?\n+|\r?\n+$/g, '')
        : activeKeys.map((key) => key + ': ' + promptMap[key]).join('\n\n')
    const safeUserDisplayText = scrubSecrets(userDisplayText)

    detail.status = 'running'
    detail.messages.push({
      id: randomUUID(),
      sender: 'user',
      promptId,
      promptText: safeUserDisplayText,
      response: safeUserDisplayText,
      status: 'completed',
      startedAt: new Date(promptStartedAt).toISOString(),
      finishedAt: new Date(promptStartedAt).toISOString(),
      durationMs: 0,
      totalChatDurationMs: baseTotalMs,
    })
    historyStore.saveChatDetail(projects, proj, summary, detail)

    if (mode === 'common') {
      interAgentLog.appendEntry(currentChatDir(), {
        from: 'User',
        to: activeKeys.length > 1 ? 'All' : activeKeys[0],
        order: 'Common Prompt',
        result: 'Queued',
        agentKey: 'User',
        subject: 'Common Prompt',
        toAgent: activeKeys.length > 1 ? 'All' : activeKeys[0],
        type: 'Order',
        provider: 'Uranium',
        role: 'User',
        status: 'Queued',
        priority: 'Normal',
        messageId: promptId,
        summary: summarizeLine(safeUserDisplayText, 120),
        message: safeUserDisplayText,
      })
    } else {
      for (const key of activeKeys) {
        const safeAgentPrompt = scrubSecrets(promptMap[key])
        interAgentLog.appendEntry(currentChatDir(), {
          from: 'User',
          to: key,
          order: 'Per-Agent Prompt',
          result: 'Queued',
          agentKey: 'User',
          subject: 'Per-Agent Prompt',
          toAgent: key,
          type: 'Order',
          provider: 'Uranium',
          role: 'User',
          status: 'Queued',
          priority: 'Normal',
          messageId: promptId + '-' + key,
          summary: summarizeLine(safeAgentPrompt, 120),
          message: safeAgentPrompt,
        })
      }
    }

    const controller = new AbortController()
    const queue = createDependencyQueue({ timeoutMs: waitTimeoutMs })
    const runId = ++runSeq
    const runRecord = {
      runId,
      projectId: proj.id,
      controller,
      queue,
      deleted: false,
      stopped: false,
      agentKeys: new Set(activeKeys),
      quotaWatchers: new Map(),
      done: null,
    }
    activeRuns.set(summary.chatId, runRecord)
    syncRefreshMode()
    emitChanged()

    const isChatAlive = () => !runRecord.deleted && Boolean(findChatSummary(proj, summary.chatId))
    const safeAppendLog = (entry) => {
      if (!isChatAlive()) return
      const payload = {
        ...entry,
        ...(entry.summary !== undefined ? { summary: scrubSecrets(entry.summary) } : {}),
        ...(entry.message !== undefined ? { message: scrubSecrets(entry.message) } : {}),
      }
      interAgentLog.appendEntry(currentChatDir(), payload)
    }

    const collaborators = activeKeys.map((key) => {
      const a = agentsMap.get(key)
      const roles = registryStore.readRolesFromTask(a)
      return { agentKey: a.agentKey, role: roles.join(', '), roles }
    })

    let triggeredHandoffInRun = false
    const orderedTargets = internalOpts.targetAgents || activeKeys
    const commonGoal = mode === 'common' ? scrubSecrets(String(prompt).trim()) : ''
    const priorDoneTasks = initialHandoffContext
      ? [...(handoffManager.getState(proj.id).doneTasks || [])]
      : []
    const completedDoneTasks = [...priorDoneTasks]
    const inFlightAgents = new Set()

    function mergeDoneTasks(extra = []) {
      const seen = new Set(completedDoneTasks)
      for (const item of extra) {
        const cleanItem = scrubSecrets(String(item ?? '').trim())
        if (cleanItem && !seen.has(cleanItem)) {
          seen.add(cleanItem)
          completedDoneTasks.push(cleanItem)
        }
      }
      return [...completedDoneTasks]
    }

    if (!initialHandoffContext) {
      const primaryKey = activeKeys[0]
      const primaryGoal = commonGoal || scrubSecrets(promptMap[primaryKey])
      const primaryTaskMd = scrubSecrets(registryStore.readTaskMd(primaryKey).slice(0, 2000))
      handoffManager.recordTaskContext({
        projectId: proj.id,
        chatId: summary.chatId,
        originalGoal: primaryGoal,
        pendingPrompt: primaryGoal,
        tasks: [primaryGoal],
        doneTasks: [],
        modifiedFiles: [],
        notes: '',
        instructions: primaryTaskMd,
      })
    }

    const runPromise = (async () => {
      const activeSet = new Set(activeKeys)

      async function handleThresholdHandoff({
        agent,
        role,
        promptText,
        doneTasks,
        tasksList,
        notes,
        instructions,
        messageRecord,
        agentStart,
        visitedSet,
        force = false,
        reason = '',
      }) {
        if (!isChatAlive() || controller.signal.aborted || runRecord.stopped) {
          if (messageRecord) queue.failAgent(agent.agentKey, 'Stopped.')
          return { handled: true, fallbackOutput: '' }
        }
        const safePromptText = scrubSecrets(promptText)
        const goalForAgent = mode === 'common' ? commonGoal || safePromptText : safePromptText
        const mergedDone = mergeDoneTasks(doneTasks)
        const safeTasks = Array.isArray(tasksList) && tasksList.length
          ? tasksList.map((t) => scrubSecrets(t))
          : goalForAgent
            ? [goalForAgent]
            : []
        const safeNotes = scrubSecrets(notes)
        const safeInstructions = scrubSecrets(instructions)
        const safeReason = scrubSecrets(reason)
        const handoffAgents = getHandoffAgents(effectiveThreshold).filter((item) =>
          (runMode === 'parallel' && !restrictToTargets) || orderedTargets.includes(item.agentKey),
        )
        const triggerSnapshot = handoffAgents.find((item) => item.agentKey === agent.agentKey) || {
          ...buildAgentRecord(agent),
          thresholdPct: effectiveThreshold,
        }
        const modifiedFiles = detectModifiedFiles(effectiveProjectPath)
        const evalResult = handoffManager.evaluateAndHandle({
          projectId: proj.id,
          projectPath: effectiveProjectPath || currentChatDir(),
          fallbackDir: currentChatDir(),
          chatId: summary.chatId,
          triggerAgent: triggerSnapshot,
          agents: handoffAgents,
          originalGoal: goalForAgent,
          tasks: safeTasks,
          doneTasks: mergedDone,
          modifiedFiles,
          notes: safeNotes,
          pendingPrompt: goalForAgent,
          instructions: safeInstructions,
          reason: safeReason,
          force,
          sequential: runMode === 'one_go',
          visitedSet: runMode === 'parallel' && mode === 'common'
            ? visitedSet
            : new Set([...visitedSet, ...inFlightAgents]),
          runOptions: {
            executionMode: runMode,
            restrictToTargets,
            access: chosenAccess,
            quotaThreshold: effectiveThreshold,
            targetAgents: orderedTargets,
          },
        })
        if (evalResult.action === 'none') return { handled: false, fallbackOutput: '' }

        triggeredHandoffInRun = true
        const serialized = serializeHandoffState(evalResult.state)

        if (evalResult.action === 'stopped') {
          safeAppendLog({
            from: agent.agentKey,
            to: 'All',
            order: 'Stopped — All Agents Low',
            result: 'Blocked',
            agentKey: agent.agentKey,
            subject: 'Stopped — All Agents Low',
            toAgent: 'All',
            type: 'Error',
            provider: agent.providerName,
            role,
            status: 'Blocked',
            durationMs: elapsedMs(agentStart),
            priority: 'Blocking',
            filesTouched: [evalResult.state.fileName || 'Stopped.md'],
            summary: summarizeLine(evalResult.state.reason || 'All agents below threshold', 120),
            message: evalResult.state.reason || 'All agents are at or below token threshold.',
          })
          if (isChatAlive()) {
            emitEvent({
              type: 'stopped',
              projectId: proj.id,
              chatId: summary.chatId,
              agentKey: agent.agentKey,
              fromAgentKey: agent.agentKey,
              toAgentKey: null,
              fileName: evalResult.state.fileName,
              filePath: evalResult.filePath || null,
              status: serialized.raceStatus,
              handoff: serialized,
            })
          }
          if (messageRecord) {
            const stoppedMsg = 'Stopped — no eligible agent has enough quota.' +
              ' Wrote Stopped.md.'
            messageRecord.response = stoppedMsg
            messageRecord.status = 'stopped'
            messageRecord.finishedAt = new Date().toISOString()
            messageRecord.durationMs = elapsedMs(agentStart)
            messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
            queue.failAgent(agent.agentKey, stoppedMsg)
            setAgentLive(proj, summary, detail, agent, 'idle', 'Waiting for quota reset', null, {
              output: stoppedMsg,
              elapsedMs: messageRecord.durationMs,
              retryAttempt: 0,
              nextRetryAt: null,
              retryInSec: 0,
            }, runRecord)
          } else {
            emitChanged()
          }
          return { handled: true, fallbackOutput: '' }
        }

        const fallback = evalResult.toAgent
        if (!fallback || visitedSet.has(fallback.agentKey) || inFlightAgents.has(fallback.agentKey) ||
            (runMode === 'parallel' && mode === 'common' && activeSet.has(fallback.agentKey))) {
          if (isChatAlive()) {
            emitEvent({
              type: 'handoff',
              projectId: proj.id,
              chatId: summary.chatId,
              agentKey: agent.agentKey,
              fromAgentKey: agent.agentKey,
              toAgentKey: fallback?.agentKey || null,
              fileName: evalResult.state.fileName,
              filePath: evalResult.filePath || null,
              status: serialized.raceStatus,
              handoff: serialized,
            })
          }
          if (messageRecord) {
            const wroteMsg = fallback
              ? fallback.agentKey + ' already has this task.'
              : 'No handoff target is available.'
            messageRecord.response = wroteMsg
            messageRecord.status = 'completed'
            messageRecord.finishedAt = new Date().toISOString()
            messageRecord.durationMs = elapsedMs(agentStart)
            messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
            queue.markCompleted(agent.agentKey, wroteMsg)
            setAgentLive(proj, summary, detail, agent, 'done', wroteMsg, null, {
              output: wroteMsg,
              elapsedMs: messageRecord.durationMs,
            }, runRecord)
          }
          emitChanged()
          return { handled: true, fallbackOutput: '' }
        }

        const claim = handoffManager.claimHandoff({
          projectId: proj.id,
          agentKey: fallback.agentKey,
          claimToken: evalResult.state.claimToken,
        })
        if (!claim.ok) {
          if (messageRecord) {
            const skippedMsg = 'Handoff claim skipped (' + (claim.reason || 'unavailable') + ').'
            messageRecord.response = skippedMsg
            messageRecord.status = 'stopped'
            messageRecord.finishedAt = new Date().toISOString()
            messageRecord.durationMs = elapsedMs(agentStart)
            messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
            queue.failAgent(agent.agentKey, skippedMsg)
            setAgentLive(proj, summary, detail, agent, 'idle', skippedMsg, null, {
              output: skippedMsg,
              elapsedMs: messageRecord.durationMs,
            }, runRecord)
          }
          emitChanged()
          return { handled: true, fallbackOutput: '' }
        }

        const claimedSerialized = serializeHandoffState(claim.state)
        safeAppendLog({
          from: agent.agentKey,
          to: fallback.agentKey,
          order: 'Quota Handoff (Continue.md)',
          result: 'Handoff',
          agentKey: agent.agentKey,
          subject: 'Quota Handoff',
          toAgent: fallback.agentKey,
          type: 'Handoff',
          provider: agent.providerName,
          role,
          status: 'Running',
          durationMs: elapsedMs(agentStart),
          priority: 'High',
          filesTouched: [claim.state.fileName || 'Continue.md'],
          summary: summarizeLine(claim.state.reason || 'Handoff to ' + fallback.agentKey, 120),
          message: evalResult.handoffPrompt || claim.state.reason || 'Handed off due to low quota.',
        })
        if (isChatAlive()) {
          emitEvent({
            type: 'handoff',
            projectId: proj.id,
            chatId: summary.chatId,
            agentKey: agent.agentKey,
            fromAgentKey: agent.agentKey,
            toAgentKey: fallback.agentKey,
            fileName: claim.state.fileName,
            filePath: claim.state.filePath,
            status: claimedSerialized.raceStatus,
            handoff: claimedSerialized,
          })
        }

        if (messageRecord) {
          const handoffMsg =
            'Handed off to ' + fallback.agentKey + ' via Continue.md.'
          messageRecord.response = handoffMsg
          messageRecord.status = 'completed'
          messageRecord.finishedAt = new Date().toISOString()
          messageRecord.durationMs = elapsedMs(agentStart)
          messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
          setAgentLive(proj, summary, detail, agent, 'done', handoffMsg, null, {
            output: handoffMsg,
            elapsedMs: messageRecord.durationMs,
            retryAttempt: 0,
            nextRetryAt: null,
            retryInSec: 0,
          }, runRecord)
        } else {
          emitChanged()
        }

        const nextVisited = new Set(visitedSet)
        nextVisited.add(agent.agentKey)
        nextVisited.add(fallback.agentKey)
        const handoffContext = {
          fileName: claim.state.fileName,
          filePath: claim.state.filePath,
          fromAgentKey: claim.state.fromAgentKey,
          reason: claim.state.reason,
          claimToken: claim.state.claimToken,
        }
        const fallbackAgent = findAgent(fallback.agentKey)
        if (!fallbackAgent || !isChatAlive() || controller.signal.aborted) {
          if (messageRecord) {
            queue.markCompleted(agent.agentKey, messageRecord.response || 'Handoff target unavailable.')
          }
          return { handled: true, fallbackOutput: '' }
        }
        handoffContext.doneTasks = mergedDone
        handoffContext.notes = safeNotes
        const fallbackOutput = await executeSingleAgent({
          agent: fallbackAgent,
          promptText: goalForAgent,
          handoffContext,
          visitedSet: nextVisited,
        })
        if (messageRecord) {
          queue.markCompleted(agent.agentKey, fallbackOutput || messageRecord.response)
        }
        return { handled: true, fallbackOutput }
      }

      async function executeSingleAgent({
        agent,
        promptText,
        handoffContext = null,
        visitedSet,
      }) {
        const agentKey = agent.agentKey
        runRecord.agentKeys.add(agentKey)
        inFlightAgents.add(agentKey)
        let messageRecord = null
        let agentStart = nowMs()
        let sys = null
        let role = ''
        let failedMessage = ''
        let retryAttempt = 0
        let hitQuotaError = false
        const quotaController = new AbortController()
        const taskSignal = AbortSignal.any([controller.signal, quotaController.signal])
        let lastActivity = ''
        let handoffAttempted = false
        let queuedSettled = false
        const markDoneQueue = (out) => {
          queuedSettled = true
          queue.markCompleted(agentKey, out)
        }
        const failQueue = (msg) => {
          queuedSettled = true
          queue.failAgent(agentKey, msg)
        }

        try {
          const roles = registryStore.readRolesFromTask(agent)
          role = roles.join(', ')
          sys = await ensureRuntimeSystemEntry(agent)
          if (agent.model || agent.effort) {
            const catalog = await listModels(agentKey).catch(() => modelsCache.get(agentKey) || [])
            const choice = resolveModelChoice(agent.model, agent.effort, catalog)
            agent = { ...agent, model: choice.model, effort: choice.effort }
          }
          if (!isChatAlive() || controller.signal.aborted || runRecord.stopped) {
            failQueue('Stopped.')
            return ''
          }
          agentStart = nowMs()
          const msgId = randomUUID()
          const formattedPrompt = formatPromptSlashCommands(agent.provider, promptText)
          const safeFormattedPrompt = scrubSecrets(formattedPrompt)
          const slashPrefix = extractLeadingFormattedSlash(formattedPrompt)
          messageRecord = {
            id: msgId,
            sender: 'agent',
            agentKey: agent.agentKey,
            runtime: agent.runtime || 'windows',
            provider: agent.provider,
            color: resolveAgentColor(agent),
            promptId,
            promptText: safeFormattedPrompt,
            response: '',
            status: 'running',
            startedAt: new Date(agentStart).toISOString(),
            finishedAt: null,
            durationMs: 0,
            totalChatDurationMs: baseTotalMs,
          }
          detail.messages.push(messageRecord)
          if (!formattedPrompt.trim()) {
            const skippedMsg = 'Skipped unsupported command for ' + (agent.providerName || agent.provider) + '.'
            const finishedMs = elapsedMs(agentStart)
            messageRecord.response = skippedMsg
            messageRecord.status = 'completed'
            messageRecord.finishedAt = new Date().toISOString()
            messageRecord.durationMs = finishedMs
            messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
            markDoneQueue(skippedMsg)
            setAgentLive(proj, summary, detail, agent, 'done', skippedMsg, null, {
              input: '',
              output: skippedMsg,
              startedAt: agentStart,
              elapsedMs: finishedMs,
              model: agent.model || '',
              effort: agent.effort || '',
              runtime: agent.runtime || 'windows',
              wslDistro: agent.wslDistro || DEFAULT_WSL_DISTRO,
              retryAttempt: 0,
              nextRetryAt: null,
              retryInSec: 0,
              error: '',
            }, runRecord)
            return skippedMsg
          }

          setAgentLive(proj, summary, detail, agent, 'running', summarizeLine(safeFormattedPrompt, 120) || 'Working', null, {
            input: safeFormattedPrompt,
            output: '',
            startedAt: agentStart,
            elapsedMs: 0,
            model: agent.model || '',
            effort: agent.effort || '',
            runtime: agent.runtime || 'windows',
            wslDistro: agent.wslDistro || DEFAULT_WSL_DISTRO,
            retryAttempt: 0,
            nextRetryAt: null,
            retryInSec: 0,
            error: '',
          }, runRecord)

          const taskMdInitial = registryStore.readTaskMd(agentKey)
          const agentGoal = mode === 'common' ? commonGoal || scrubSecrets(promptText) : scrubSecrets(promptText)

          const preCheck = getAgentQuota(agent, effectiveThreshold)
          if (!preCheck.state.connected || preCheck.state.explicitLoggedOut || !sameRuntime(agent, findAgent(agentKey))) {
            throw Error('The agent account changed. Select a connected account and retry.')
          }
          if (
            !controller.signal.aborted &&
            preCheck.state.connected &&
            !preCheck.state.explicitLoggedOut &&
            preCheck.quota.belowThreshold
          ) {
            handoffAttempted = true
            const outcome = await handleThresholdHandoff({
              agent,
              role,
              promptText,
              doneTasks: [],
              tasksList: agentGoal ? [agentGoal] : [],
              notes: agentKey + ' started at or below quota threshold (' + preCheck.quota.creditsLeftPct + '%).',
              instructions: taskMdInitial.slice(0, 2000),
              messageRecord,
              agentStart,
              visitedSet,
            })
            if (outcome.handled) return outcome.fallbackOutput
          }

          if (!sys?.path) throw Error(sys?.error || 'CLI not detected. Check the agent installation and rescan.')
          if (runMode === 'one_go') {
            runRecord.quotaWatchers.set(agentKey, (remaining) => {
              if (remaining !== null && remaining <= effectiveThreshold) {
                quotaController.abort(Error('Remaining quota reached ' + remaining + '%.'))
              }
            })
          }
          const promptPath = (filePath) =>
            filePath && agent.runtime === 'wsl' && wslBridge?.toWslPath ? wslBridge.toWslPath(filePath) : filePath
          let dependencyOutputs = []
          let finalCleanResponse = ''
          const runCollaborators = collaborators.some((item) => item.agentKey === agentKey)
            ? collaborators
            : [...collaborators, { agentKey, role, roles }]

          for (let attempt = 0; attempt < 2; attempt++) {
            const taskMd = registryStore.readTaskMd(agentKey)
            const logText = buildStructuredLogContext(currentChatDir(), agentKey, agent.provider, mode, promptId)
            const pvtSummary = buildPvtContext(currentChatDir(), agentKey)
            const instructionDocs = instructionsStore.resolveForAgent(agent)
            const taskCwd = isNoProject(proj) ? currentChatDir() : effectiveProjectPath || currentChatDir()
            const fullPrompt = buildAgentPrompt({
              agent: { ...agent, role, roles },
              taskMd,
              collaborators: runCollaborators,
              interAgentLog: logText,
              pvtSummary,
              userPrompt: formattedPrompt,
              projectBrief: mode === 'common' ? formattedPrompt : '',
              dependencyOutputs,
              access: chosenAccess,
              handoffContext: handoffContext && {
                ...handoffContext,
                filePath: promptPath(handoffContext.filePath),
              },
              instructionDocs,
              projectId: proj.id,
              projectPath: promptPath(effectiveProjectPath),
              executionMode: runMode,
              slashPrefix,
            })

            let guardedOut
            while (true) {
              if (disposed || taskSignal.aborted || runRecord.stopped || !isChatAlive()) {
                throw Error('Stopped.')
              }
              let taskActive = true
              try {
                guardedOut = await runGuardedCoordinated(
                  currentChatDir(),
                  agentKey,
                  () =>
                    runTaskFn(agent, sys.path, taskCwd, fullPrompt, chosenAccess, taskSignal, (note) => {
                      if (!taskActive || disposed || taskSignal.aborted || !isChatAlive()) return
                      const cleanNote = cleanErrorText(note)
                      if (cleanNote) lastActivity = cleanNote
                      setAgentLive(proj, summary, detail, agent, 'running', cleanNote || 'Working', null, {
                        elapsedMs: elapsedMs(agentStart),
                      }, runRecord)
                    }),
                  isChatAlive,
                )
                taskActive = false
                quotaController.signal.throwIfAborted()
                if (retryAttempt > 0) {
                  retryAttempt = 0
                  messageRecord.status = 'running'
                  setAgentLive(proj, summary, detail, agent, 'running', 'Recovered', null, {
                    retryAttempt: 0,
                    nextRetryAt: null,
                    retryInSec: 0,
                    error: '',
                    elapsedMs: elapsedMs(agentStart),
                  }, runRecord)
                }
                break
              } catch (runErr) {
                taskActive = false
                if (disposed || taskSignal.aborted || runRecord.stopped || !isChatAlive()) throw runErr
                const classified = classifyError(runErr)
                const errText = cleanErrorText(runErr?.message || classified.message || 'Agent run failed.')
                if (classified.isQuota || isQuotaError(runErr)) {
                  hitQuotaError = true
                  throw Error(errText)
                }
                if (classified.retryable) {
                  if (retryAttempt >= effectiveMaxNetworkRetries) {
                    throw Error('Network retry limit reached: ' + errText)
                  }
                  retryAttempt += 1
                  const retryDelayMs = effectiveNetworkRetryMs
                  const retryInSec = Math.max(1, Math.ceil(retryDelayMs / 1000))
                  const nextRetryAt = Date.now() + retryDelayMs
                  const retryNote = 'Retrying in ' + retryInSec + 's'
                  messageRecord.status = 'retrying'
                  messageRecord.response = retryNote + ' — ' + errText
                  if (retryAttempt <= MAX_RETRY_LOG_ENTRIES) {
                    safeAppendLog({
                      from: agentKey,
                      to: 'All',
                      order: 'Network Retry #' + retryAttempt,
                      result: 'Retrying',
                      agentKey,
                      subject: 'Network Retry',
                      toAgent: 'All',
                      type: 'Status',
                      provider: agent.providerName,
                      role,
                      status: 'Waiting',
                      durationMs: elapsedMs(agentStart),
                      priority: 'High',
                      summary: retryNote,
                      message: errText,
                    })
                  }
                  setAgentLive(proj, summary, detail, agent, 'retrying', retryNote, null, {
                    retryAttempt,
                    nextRetryAt,
                    retryInSec,
                    error: errText,
                    output: retryNote,
                    elapsedMs: elapsedMs(agentStart),
                  }, runRecord)
                  await sleepCancelable(retryDelayMs, taskSignal)
                  if (disposed || controller.signal.aborted || runRecord.stopped || !isChatAlive()) {
                    throw Error('Stopped.')
                  }
                  messageRecord.status = 'running'
                  messageRecord.response = ''
                  setAgentLive(proj, summary, detail, agent, 'running', 'Retrying task', null, {
                    retryAttempt,
                    output: '',
                    nextRetryAt: null,
                    retryInSec: 0,
                    error: '',
                    elapsedMs: elapsedMs(agentStart),
                  }, runRecord)
                  continue
                }
                throw Error(errText)
              }
            }

            if (!isChatAlive() || controller.signal.aborted || runRecord.stopped) {
              throw Error('Stopped.')
            }

            const { result, violations } = guardedOut
            if (violations.length) {
              safeAppendLog({
                from: agentKey,
                to: 'All',
                order: 'Agents_Pvt Tamper Restored',
                result: 'Blocked',
                agentKey,
                subject: 'Agents_Pvt Tamper Restored',
                toAgent: 'All',
                type: 'Error',
                provider: agent.providerName,
                role,
                status: 'Blocked',
                durationMs: elapsedMs(agentStart),
                priority: 'Blocking',
                filesTouched: violations.map((v) => 'Agents_Pvt/' + v.fileName),
                summary: 'Unauthorized edit blocked and restored.',
                message: JSON.stringify(violations),
              })
            }

            const rawOutput = cleanMessageText(result?.response || '')
            const directives = parseDirectives(rawOutput)

            if (directives.pvtWrite && isChatAlive()) {
              try {
                await writePvtCoordinated(currentChatDir(), agentKey, agentKey, directives.pvtWrite, isChatAlive)
              } catch (pvtErr) {
                safeAppendLog({
                  from: agentKey,
                  to: agentKey,
                  order: 'Agents_Pvt Write Failed',
                  result: 'Failed',
                  agentKey,
                  subject: 'Agents_Pvt Write Failed',
                  toAgent: agentKey,
                  type: 'Error',
                  provider: agent.providerName,
                  role,
                  status: 'Failed',
                  durationMs: elapsedMs(agentStart),
                  priority: 'Normal',
                  summary: 'Failed to save private note.',
                  message: cleanErrorText(pvtErr?.message || 'Write failed.'),
                })
              }
            }

            const validHandoffs = (Array.isArray(directives.handoffs) ? directives.handoffs : [])
              .filter((handoff) => handoff && activeSet.has(handoff.target) && handoff.target !== agentKey)
              .slice(0, MAX_HANDOFF_DIRECTIVES)
            for (const handoff of validHandoffs) {
              const safeNote = scrubSecrets(String(handoff.note ?? '').slice(0, MAX_HANDOFF_NOTE_LEN))
              safeAppendLog({
                from: agentKey,
                to: handoff.target,
                order: 'Handoff',
                result: 'Running',
                agentKey,
                subject: 'Handoff to ' + handoff.target,
                toAgent: handoff.target,
                type: 'Handoff',
                provider: agent.providerName,
                role,
                status: 'Running',
                durationMs: elapsedMs(agentStart),
                priority: 'High',
                summary: summarizeLine(safeNote, 120),
                message: safeNote,
              })
            }

            const depMap = new Map()
            for (const dep of [
              ...directives.waits.map((target) => ({ target, question: 'Waiting for completion.' })),
              ...directives.asks.map((item) => ({ target: item.target, question: item.question })),
            ]) {
              if (!activeSet.has(dep.target) || dep.target === agentKey) continue
              if (!depMap.has(dep.target) || dep.question !== 'Waiting for completion.') {
                depMap.set(dep.target, dep)
              }
            }
            const requestedDeps = runMode === 'parallel' ? [...depMap.values()].slice(0, MAX_DEP_REQUESTS) : []

            if (attempt === 0 && requestedDeps.length) {
              const resolved = []
              let totalDepLen = 0
              for (const dep of requestedDeps) {
                safeAppendLog({
                  from: agentKey,
                  to: dep.target,
                  order: 'Wait',
                  result: 'Waiting',
                  agentKey,
                  subject: 'Waiting for ' + dep.target,
                  toAgent: dep.target,
                  type: 'Wait',
                  provider: agent.providerName,
                  role,
                  status: 'Waiting',
                  dependsOn: dep.target,
                  durationMs: elapsedMs(agentStart),
                  priority: 'Blocking',
                  summary: summarizeLine(dep.question, 120),
                  message: dep.question,
                })
                setAgentLive(proj, summary, detail, agent, 'waiting', 'Waiting for ' + dep.target, dep.target, {
                  elapsedMs: elapsedMs(agentStart),
                }, runRecord)
                const rawDepOut = await queue.waitFor(agentKey, dep.target, controller.signal)
                const remaining = Math.max(0, MAX_TOTAL_DEP_OUTPUT_LEN - totalDepLen)
                const clippedOut = scrubSecrets(String(rawDepOut ?? '')).slice(0, Math.min(MAX_DEP_OUTPUT_LEN, remaining))
                totalDepLen += clippedOut.length
                resolved.push({ agentKey: dep.target, output: clippedOut })
              }
              dependencyOutputs = resolved
              setAgentLive(proj, summary, detail, agent, 'running', 'Resuming', null, {
                elapsedMs: elapsedMs(agentStart),
              }, runRecord)
              continue
            }

            finalCleanResponse = scrubSecrets(stripDirectives(rawOutput) || 'Completed.')
            break
          }

          runRecord.quotaWatchers.delete(agentKey)
          quotaController.signal.throwIfAborted()
          if (!controller.signal.aborted && !runRecord.stopped && isChatAlive() && sys?.path) {
            await refreshQuota(agent, sys.path)
          }
          if (controller.signal.aborted || runRecord.stopped || !isChatAlive()) throw Error('Stopped.')

          const finishedMs = elapsedMs(agentStart)
          const doneSummary = agentKey + ': ' + (summarizeLine(finalCleanResponse, 120) || 'Completed')
          mergeDoneTasks([doneSummary])
          messageRecord.response = finalCleanResponse
          messageRecord.status = 'completed'
          messageRecord.finishedAt = new Date().toISOString()
          messageRecord.durationMs = finishedMs
          messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
          markDoneQueue(finalCleanResponse)

          safeAppendLog({
            from: agentKey,
            to: 'All',
            order: 'Task Complete',
            result: 'Completed',
            agentKey,
            subject: 'Task Complete',
            toAgent: 'All',
            type: 'Done',
            provider: agent.providerName,
            role,
            status: 'Completed',
            dependsOn: dependencyOutputs.length
              ? dependencyOutputs.map((item) => item.agentKey).join(', ')
              : 'None',
            durationMs: finishedMs,
            priority: 'Normal',
            summary: summarizeLine(finalCleanResponse, 120),
            message: finalCleanResponse,
          })

          setAgentLive(proj, summary, detail, agent, 'done', 'Completed', null, {
            output: finalCleanResponse,
            elapsedMs: finishedMs,
            retryAttempt: 0,
            nextRetryAt: null,
            retryInSec: 0,
            error: '',
          }, runRecord)

          const postCheck = getAgentQuota(agent, effectiveThreshold)
          if (
            !controller.signal.aborted &&
            !runRecord.stopped &&
            isChatAlive() &&
            postCheck.state.connected &&
            !postCheck.state.explicitLoggedOut &&
            postCheck.quota.belowThreshold
          ) {
            handoffAttempted = true
            await handleThresholdHandoff({
              agent,
              role,
              promptText,
              doneTasks: [doneSummary],
              tasksList: ['Verify completed work against the original goal. Finish only the outstanding requirements.'],
              notes: finalCleanResponse.slice(0, 1200),
              instructions: registryStore.readTaskMd(agentKey).slice(0, 2000),
              messageRecord: null,
              agentStart,
              visitedSet,
            })
          }
          return finalCleanResponse
        } catch (err) {
          runRecord.quotaWatchers.delete(agentKey)
          failedMessage = cleanErrorText(quotaController.signal.reason?.message || err?.message || 'Agent run failed.')
          if (!handoffAttempted && messageRecord && !controller.signal.aborted && !runRecord.stopped && isChatAlive()) {
            try {
              if (!quotaController.signal.aborted && sys?.path) await refreshQuota(agent, sys.path)
              const errCheck = getAgentQuota(agent, effectiveThreshold)
              if (errCheck.state.connected && !errCheck.state.explicitLoggedOut &&
                  (hitQuotaError || quotaController.signal.aborted || errCheck.quota.belowThreshold)) {
                const outcome = await handleThresholdHandoff({
                  agent,
                  role,
                  promptText,
                  doneTasks: [],
                  notes: failedMessage + (lastActivity ? '\nLast activity: ' + lastActivity : ''),
                  instructions: registryStore.readTaskMd(agentKey).slice(0, 2000),
                  messageRecord,
                  agentStart,
                  visitedSet,
                  force: hitQuotaError || quotaController.signal.aborted,
                  reason: hitQuotaError ? agentKey + ' hit quota exhaustion.' : failedMessage,
                })
                if (outcome.handled && !controller.signal.aborted) return outcome.fallbackOutput
              }
            } catch (handoffError) {
              failedMessage += ' Handoff failed: ' + cleanErrorText(handoffError?.message || 'Unknown error.')
            }
          }
          const finishedMs = elapsedMs(agentStart)
          const wasStopped = controller.signal.aborted || runRecord.stopped || disposed
          if (messageRecord) {
            messageRecord.response = failedMessage
            messageRecord.status = wasStopped ? 'stopped' : 'error'
            messageRecord.finishedAt = new Date().toISOString()
            messageRecord.durationMs = finishedMs
            messageRecord.totalChatDurationMs = baseTotalMs + elapsedMs(promptStartedAt)
          }
          if (!queuedSettled) failQueue(failedMessage)

          safeAppendLog({
            from: agentKey,
            to: 'All',
            order: wasStopped ? 'Stopped' : hitQuotaError ? 'Quota Exhausted' : 'Task Failed',
            result: wasStopped ? 'Stopped' : 'Failed',
            agentKey,
            subject: wasStopped ? 'Stopped' : 'Task Failed',
            toAgent: 'All',
            type: 'Error',
            provider: agent.providerName,
            role,
            status: 'Failed',
            durationMs: finishedMs,
            priority: 'Blocking',
            summary: summarizeLine(failedMessage, 120),
            message: failedMessage,
          })

          setAgentLive(
            proj,
            summary,
            detail,
            agent,
            wasStopped ? 'idle' : 'error',
            wasStopped ? 'Stopped' : summarizeLine(failedMessage, 80),
            null,
            {
              output: failedMessage,
              error: wasStopped ? '' : failedMessage,
              elapsedMs: finishedMs,
              retryAttempt: 0,
              nextRetryAt: null,
              retryInSec: 0,
            },
            runRecord,
          )

          return failedMessage
        } finally {
          inFlightAgents.delete(agentKey)
        }
      }

      try {
        if (runMode === 'one_go') {
          if (mode === 'common') {
            const primaryKey = activeKeys[0]
            await executeSingleAgent({
              agent: agentsMap.get(primaryKey),
              promptText: promptMap[primaryKey],
              handoffContext: initialHandoffContext,
              visitedSet: new Set([primaryKey]),
            })
          } else {
            for (const agentKey of activeKeys) {
              if (controller.signal.aborted || runRecord.stopped || !isChatAlive()) break
              await executeSingleAgent({
                agent: agentsMap.get(agentKey),
                promptText: promptMap[agentKey],
                handoffContext: initialHandoffContext,
                visitedSet: new Set([agentKey]),
              })
            }
          }
        } else {
          const tasks = activeKeys.map((agentKey) =>
            executeSingleAgent({
              agent: agentsMap.get(agentKey),
              promptText: promptMap[agentKey],
              handoffContext: initialHandoffContext,
              visitedSet: new Set([agentKey]),
            }),
          )
          await Promise.allSettled(tasks)
        }

        if (isChatAlive()) {
          const promptDurationMs = elapsedMs(promptStartedAt)
          detail.lastPromptDurationMs = promptDurationMs
          detail.totalDurationMs = baseTotalMs + promptDurationMs
          detail.activeAgents = []
          detail.waitingMap = {}
          const anyError = detail.messages
            .filter((msg) => msg.promptId === promptId && msg.sender === 'agent')
            .some((msg) => msg.status === 'error')
          const pendingQuota = triggeredHandoffInRun && handoffManager.getState(proj.id).state === 'stopped'
          detail.status = controller.signal.aborted || runRecord.stopped || pendingQuota ? 'stopped' : anyError ? 'error' : 'completed'
          for (const msg of detail.messages) {
            if (msg.promptId === promptId) {
              msg.totalChatDurationMs = detail.totalDurationMs
            }
          }
          if (!controller.signal.aborted && !runRecord.stopped && !anyError && !triggeredHandoffInRun && !initialHandoffContext) {
            if (handoffManager.getState(proj.id).state === 'handoff') {
              handoffManager.markCompleted({ projectId: proj.id })
            }
          }
          historyStore.saveChatDetail(projects, proj, summary, detail)
          emitEvent({
            type: 'run-finished',
            projectId: proj.id,
            chatId: summary.chatId,
            durationMs: promptDurationMs,
            totalChatDurationMs: detail.totalDurationMs,
            status: detail.status,
          })
        }
      } finally {
        if (activeRuns.get(summary.chatId)?.runId === runId) {
          activeRuns.delete(summary.chatId)
        }
        if (finishingRuns.get(summary.chatId)?.runId === runId) {
          finishingRuns.delete(summary.chatId)
        }
        syncRefreshMode()
        emitChanged()
      }
    })()

    runRecord.done = runPromise

    return {
      chatId: summary.chatId,
      promptId,
      executionMode: runMode,
      done: runPromise,
    }
  }

  function sendPrompt(args) {
    return dispatchPrompt(args)
  }

  function providerDownloadUrl(providerId) {
    return PROVIDERS.find((item) => item.provider === providerId)?.downloadUrl || ''
  }

  return {
    paths,
    pvtGuard,
    registryStore,
    stateStore,
    historyStore,
    instructionsStore,
    profileStore,
    userSettingsStore,
    getView,
    getAgents,
    checkSystem,
    stopWsl,
    startWsl,
    checkWslSystem,
    getWslStatus,
    setupWsl,
    loginWslAccount,
    completeOnboarding,
    resetUser,
    getWorkspaceSettings,
    saveWorkspaceSettings,
    getAgentSettings,
    saveAgentSettings,
    refreshAll,
    refreshTokensNow,
    getHandoffState,
    triggerHandoff,
    signIn,
    cancelLogin,
    getLoginUrl,
    getLoginLinkInfo,
    prepareLoginLink,
    submitLoginCode,
    logout,
    createAgent,
    updateAgent,
    reorderAgents,
    removeAgent,
    listRoles,
    addRole,
    editRole,
    deleteRole,
    getTaskMd,
    saveTaskMd,
    listInstructions,
    readInstruction,
    saveInstruction,
    linkInstructionFile,
    unlinkInstructionFile,
    listModels,
    getCommands,
    formatCommand,
    addProject,
    selectProject,
    removeProject,
    toggleAgent,
    createChat,
    renameChat,
    deleteChat,
    getChat,
    getInterAgentLog,
    listAgentsPvt,
    readAgentPvt,
    writeAgentPvt,
    getWork,
    sendPrompt,
    stopRun,
    dispose,
    providerDownloadUrl,
    formatDuration,
  }
}

module.exports = { createAgentEngine, ACTIVE_REFRESH_INTERVAL_MS, NETWORK_RETRY_DELAY_MS, MAX_NETWORK_RETRIES }
