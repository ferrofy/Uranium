const fs = require('node:fs')
const path = require('node:path')
const { isAllowedDownloadUrl, isAllowedExternalUrl, isAllowedLoginUrl, parseSafeHttpsUrl } = require('./loginUrls.cjs')
const { assertInside } = require('../Storage/paths.cjs')
const { redactSecrets } = require('../Providers/parsers.cjs')
const { PROVIDERS, getProvider } = require('../Providers/catalog.cjs')

const { repository } = require('../../Versions/source.json')

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const DISTRO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const EXECUTION_MODES = new Set(['one_go', 'parallel'])
const RUNTIMES = new Set(['windows', 'wsl'])
const ACCESS_MODES = new Set(['turbo', 'edit', 'plan'])
const MAX_QUOTA_THRESHOLD = 95
const MAX_WRITE_BYTES = 2 * 1024 * 1024
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function sanitizePayload(value, depth = 0, budget = { items: 10000 }) {
  if (depth > 8 || --budget.items < 0) throw Error('IPC arguments are too complex.')
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    if (value.length > budget.items) throw Error('IPC arguments are too complex.')
    return value.map((item) => sanitizePayload(item, depth + 1, budget))
  }
  if (![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw Error('Invalid IPC arguments.')
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    out[key] = sanitizePayload(value[key], depth + 1, budget)
  }
  return out
}

function sanitizeErrorMessage(err) {
  const raw =
    typeof err?.message === 'string' && err.message
      ? err.message
      : typeof err === 'string' && err
        ? err
        : 'Operation failed.'
  const cleaned = redactSecrets(raw
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\b(Basic|Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [redacted]')
    .replace(/\b(https?:\/\/)[^/\s?]+@/gi, '$1[redacted]@'))
    .replace(/(\b(?:gh_token|github_token|copilot_github_token|id_token|auth_token|token|secret)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[redacted]')
    .trim()
  return (cleaned || 'Operation failed.').slice(0, 500)
}

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw Error(label + ' is required.')
  }
  return value.trim()
}

function requireRawString(value, label) {
  if (typeof value !== 'string') {
    throw Error(label + ' must be a string.')
  }
  return value
}

function requireBoolean(value, label) {
  if (typeof value !== 'boolean') throw Error(label + ' must be a boolean.')
  return value
}

function optionalString(value, label) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw Error(label + ' must be a string.')
  }
  return value
}

function optionalNonEmptyString(value, label) {
  if (value === undefined || value === null || value === '') return undefined
  return requireNonEmptyString(value, label)
}

function validateHexColor(value) {
  if (typeof value !== 'string') throw Error('Use a valid #RRGGBB hex color.')
  const trimmed = value.trim()
  if (trimmed && !HEX_COLOR_RE.test(trimmed)) {
    throw Error('Use a valid #RRGGBB hex color.')
  }
  return trimmed
}

function validateDistro(value, allowEmpty = true) {
  if (typeof value !== 'string') throw Error('Invalid WSL distro name.')
  const trimmed = value.trim()
  if (!trimmed) {
    if (allowEmpty) return ''
    throw Error('Invalid WSL distro name.')
  }
  if (!DISTRO_RE.test(trimmed)) {
    throw Error('Invalid WSL distro name.')
  }
  return trimmed
}

function validateExecutionMode(value) {
  if (typeof value !== 'string') throw Error('Execution mode must be one_go or parallel.')
  const mode = value.trim().toLowerCase()
  if (!EXECUTION_MODES.has(mode)) {
    throw Error('Execution mode must be one_go or parallel.')
  }
  return mode
}

function validateRuntime(value) {
  if (typeof value !== 'string') throw Error('Runtime must be windows or wsl.')
  const runtime = value.trim().toLowerCase()
  if (!RUNTIMES.has(runtime)) {
    throw Error('Runtime must be windows or wsl.')
  }
  return runtime
}

function validateQuotaThreshold(value) {
  if (typeof value === 'boolean' || (typeof value !== 'number' && typeof value !== 'string')) {
    throw Error('Quota threshold must be a number between 0 and ' + MAX_QUOTA_THRESHOLD + '.')
  }
  if (typeof value === 'string' && !value.trim()) {
    throw Error('Quota threshold must be a number between 0 and ' + MAX_QUOTA_THRESHOLD + '.')
  }
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0 || num > MAX_QUOTA_THRESHOLD) {
    throw Error('Quota threshold must be between 0 and ' + MAX_QUOTA_THRESHOLD + '.')
  }
  return Math.round(num)
}

function validateStringArray(value, label, allowEmpty = true) {
  if (!Array.isArray(value)) throw Error(label + ' must be an array.')
  if (!allowEmpty && !value.length) throw Error(label + ' cannot be empty.')
  return value.map((item) => requireNonEmptyString(item, label + ' item'))
}

function pickWorkspacePatch(params) {
  const patch = {}
  if (params.executionMode !== undefined) patch.executionMode = validateExecutionMode(params.executionMode)
  if (params.quotaThreshold !== undefined) patch.quotaThreshold = validateQuotaThreshold(params.quotaThreshold)
  if (params.defaultWslDistro !== undefined) patch.defaultWslDistro = validateDistro(params.defaultWslDistro, true)
  return patch
}

function pickAgentSettingsPatch(params) {
  const patch = {}
  if (params.color !== undefined) patch.color = validateHexColor(params.color)
  if (params.runtime !== undefined) patch.runtime = validateRuntime(params.runtime)
  if (params.wslDistro !== undefined) patch.wslDistro = validateDistro(params.wslDistro, true)
  if (params.model !== undefined) patch.model = requireRawString(params.model, 'Model')
  if (params.effort !== undefined) patch.effort = requireRawString(params.effort, 'Effort')
  if (params.accountSlot !== undefined) {
    const slot = Number(params.accountSlot)
    if (typeof params.accountSlot === 'boolean' || !Number.isInteger(slot) || slot < 1) {
      throw Error('Account slot must be a positive integer.')
    }
    patch.accountSlot = slot
  }
  return patch
}

function isUncPath(rawPath) {
  return typeof rawPath === 'string' && /^[\\/]{2}/.test(rawPath.trim())
}

function normalizePathKey(filePath) {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath
}

function assertNotGitPath(baseDir, resolvedTarget) {
  const rel = path.relative(path.resolve(baseDir), resolvedTarget)
  if (rel && rel.split(/[\\/]+/).some((seg) => seg.toLowerCase() === '.git')) {
    throw Error('Access to .git is blocked.')
  }
}

function isInsideOrEqual(baseDir, candidateReal) {
  if (!baseDir || isUncPath(baseDir) || !path.isAbsolute(baseDir)) return false
  let baseReal
  try {
    if (!fs.lstatSync(baseDir).isDirectory()) return false
    baseReal = fs.realpathSync(baseDir)
  } catch {
    return false
  }
  const rel = path.relative(baseReal, candidateReal)
  if (rel === '') return true
  if (path.isAbsolute(rel) || rel.split(path.sep).includes('..')) return false
  return true
}

function workspaceFile(proj, subPath) {
  if (!path.isAbsolute(proj.path) || isUncPath(proj.path)) throw Error('Invalid workspace folder.')
  const target = assertInside(proj.path, subPath)
  assertNotGitPath(fs.realpathSync(proj.path), target)
  return target
}

function withFile(target, existing, writable, use) {
  if (!existing?.isFile() || existing.nlink > 1) throw Error('Expected an unlinked regular file.')
  const fd = fs.openSync(target, writable ? 'r+' : 'r')
  try {
    const current = fs.fstatSync(fd)
    if (current.dev !== existing.dev || current.ino !== existing.ino ||
        !current.isFile() || current.nlink > 1) throw Error('File changed on disk. Reopen before saving.')
    return use(fd, current)
  } finally {
    fs.closeSync(fd)
  }
}

function createIpcHandler({
  engine,
  getWindow,
  dialog,
  shell,
  clipboard,
  getVersionCheck,
  refreshVersion,
  onWorkspaceReady,
}) {
  const systemUsage = require('../Main/systemUsage.cjs').createSystemUsage()
  systemUsage()
  let confirmingShutdown = false
  const authorizedInstructionPaths = new Set()

  function isNoProject(proj) {
    return Boolean(proj && (proj.isNoProject || proj.id === 'no-project' || !proj.path))
  }

  function projectById(projectId) {
    const view = engine.getView()
    if (projectId === 'no-project') {
      return view.projects.find((item) => item.id === 'no-project' || item.isNoProject) || null
    }
    if (projectId) {
      return view.projects.find((item) => item.id === projectId) || null
    }
    return view.projects[0] || null
  }

  function resolveAllowedOpenFolder(rawPath) {
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath) || isUncPath(rawPath)) {
      throw Error('Invalid folder path.')
    }
    const resolved = path.resolve(rawPath)
    if (!fs.lstatSync(resolved, { throwIfNoEntry: false })?.isDirectory()) throw Error('Folder not found.')
    const real = fs.realpathSync(resolved)
    if (!fs.statSync(real).isDirectory()) throw Error('Path is not a folder.')
    const view = engine.getView()
    const allowedBases = []
    if (engine.paths?.historyDir) allowedBases.push(engine.paths.historyDir)
    for (const proj of view.projects || []) {
      if (!isNoProject(proj) && proj.path) allowedBases.push(proj.path)
    }
    if (!allowedBases.some((base) => isInsideOrEqual(base, real))) {
      throw Error('Blocked folder path.')
    }
    return real
  }

  function validateInstructionLocalPath(rawPath, fromDialog = false) {
    if (typeof rawPath !== 'string' || !path.isAbsolute(rawPath) || isUncPath(rawPath)) {
      throw Error('Invalid instruction file path.')
    }
    const resolved = path.resolve(rawPath)
    const lst = fs.lstatSync(resolved, { throwIfNoEntry: false })
    if (!lst) throw Error('Instruction file not found.')
    if (lst.isSymbolicLink() || !lst.isFile() || lst.nlink > 1) {
      throw Error('Select a regular Markdown file.')
    }
    const real = fs.realpathSync(resolved)
    if (isUncPath(real) || real.split(/[\\/]/).some(part => part.toLowerCase() === '.git')) {
      throw Error('Invalid instruction file path.')
    }
    if (path.extname(real).toLowerCase() !== '.md') {
      throw Error('Only .md instruction files are allowed.')
    }
    if (fromDialog) {
      authorizedInstructionPaths.add(normalizePathKey(real))
      return real
    }
    if (authorizedInstructionPaths.has(normalizePathKey(real))) return real
    const allowedBases = []
    if (engine.paths?.writableRoot) allowedBases.push(engine.paths.writableRoot)
    const view = engine.getView()
    for (const proj of view.projects || []) {
      if (!isNoProject(proj) && proj.path) allowedBases.push(proj.path)
    }
    if (!allowedBases.some((base) => isInsideOrEqual(base, real))) {
      throw Error('Use the file picker to link external instruction files.')
    }
    return real
  }

  function showOpenDialog(options) {
    const win = getWindow?.()
    if (win && !win.isDestroyed()) return dialog.showOpenDialog(win, options)
    return dialog.showOpenDialog(options)
  }

  return async function handleIpc(_event, op, args = {}) {
    try {
      return await dispatch(op, args)
    } catch (err) {
      throw Error(sanitizeErrorMessage(err))
    }
  }

  async function dispatch(op, args) {
    if (typeof op !== 'string' || !op) throw Error('Invalid IPC action.')
    if (args !== null && (typeof args !== 'object' || Array.isArray(args))) throw Error('Invalid IPC arguments.')
    const params = args ? sanitizePayload(args) : {}

    switch (op) {
      case 'systemUsage':
        return systemUsage()
      case 'stopWsl': {
        if (confirmingShutdown) return false
        confirmingShutdown = true
        try {
          const { response } = await dialog.showMessageBox(getWindow(), {
            type: 'warning',
            title: 'Stop WSL?',
            message: 'Shut down all WSL distributions?',
            detail: 'This stops all Linux processes, including other apps and terminals. Uranium will cancel chats using WSL. Save your work first.',
            buttons: ['Cancel', 'Stop WSL'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          })
          if (response !== 1) return false
          await engine.stopWsl()
          return true
        } finally {
          confirmingShutdown = false
        }
      }
      case 'startWsl':
        return engine.startWsl()
      case 'view':
        return { ...engine.getView(), versionCheck: getVersionCheck?.() }
      case 'workspaceReady':
        return onWorkspaceReady()
      case 'retryVersion':
        return refreshVersion()
      case 'openUpdate':
        if (!parseSafeHttpsUrl(repository)) throw Error('Blocked update URL.')
        return shell.openExternal(repository)
      case 'refresh':
        return engine.refreshAll()
      case 'checkSystem':
        return engine.checkSystem()
      case 'completeOnboarding':
        return engine.completeOnboarding()
      case 'resetUser':
        return engine.resetUser()
      case 'getWorkspaceSettings':
        return engine.getWorkspaceSettings()
      case 'saveWorkspaceSettings':
        return engine.saveWorkspaceSettings(pickWorkspacePatch(params))
      case 'setExecutionMode':
        return engine.saveWorkspaceSettings({
          executionMode: validateExecutionMode(params.executionMode ?? params.mode),
        })
      case 'setQuotaThreshold':
        return engine.saveWorkspaceSettings({
          quotaThreshold: validateQuotaThreshold(params.quotaThreshold ?? params.threshold),
        })
      case 'getAgentSettings':
        return engine.getAgentSettings(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'saveAgentSettings':
        return engine.saveAgentSettings(
          requireNonEmptyString(params.agentKey, 'Agent key'),
          pickAgentSettingsPatch(params),
        )
      case 'getWslStatus':
      case 'wslStatus': {
        const next = {}
        if (params.distro !== undefined) next.distro = validateDistro(params.distro, true)
        if (params.cliName !== undefined) {
          next.cliName = requireRawString(params.cliName, 'CLI name')
          if (next.cliName && !PROVIDERS.some(item => item.cmd === next.cliName)) throw Error('Invalid WSL CLI name.')
        }
        if (params.workspacePath !== undefined) next.workspacePath = requireRawString(params.workspacePath, 'Workspace path')
        if (params.probe !== undefined) next.probe = requireBoolean(params.probe, 'Probe')
        return engine.getWslStatus(next)
      }
      case 'setupWsl': {
        const next = {}
        if (params.distro !== undefined) next.distro = validateDistro(params.distro, true)
        return engine.setupWsl(next)
      }
      case 'loginWslAccount':
      case 'wslLogin': {
        const next = {}
        if (params.agentKey !== undefined) next.agentKey = optionalNonEmptyString(params.agentKey, 'Agent key')
        if (params.provider !== undefined) next.provider = optionalNonEmptyString(params.provider, 'Provider')
        if (next.provider && !getProvider(next.provider)) throw Error('Invalid WSL provider.')
        if (params.distro !== undefined) next.distro = validateDistro(params.distro, true)
        if (params.method !== undefined) next.method = optionalString(params.method, 'Method')
        if (params.cwd !== undefined) next.cwd = optionalString(params.cwd, 'Working directory')
        if (params.interactive !== undefined) next.interactive = requireBoolean(params.interactive, 'Interactive')
        return engine.loginWslAccount(next)
      }
      case 'scanWsl':
        return engine.checkWslSystem(
          params.distro !== undefined ? validateDistro(params.distro, true) || undefined : undefined,
        )
      case 'openDownload': {
        const provider = requireNonEmptyString(params.provider, 'Provider')
        const url = engine.providerDownloadUrl(provider)
        if (!url || !isAllowedDownloadUrl(url)) throw Error('Download URL not found.')
        return shell.openExternal(url)
      }
      case 'openExternal': {
        const url = requireNonEmptyString(params.url, 'URL')
        if (!isAllowedExternalUrl(url)) throw Error('Blocked external URL.')
        return shell.openExternal(url)
      }
      case 'createAgent': {
        const payload = {
          provider: requireNonEmptyString(params.provider, 'Provider'),
        }
        if (params.name !== undefined) payload.name = optionalString(params.name, 'Name')
        if (params.role !== undefined) payload.role = optionalString(params.role, 'Role')
        if (params.roles !== undefined) payload.roles = validateStringArray(params.roles, 'Roles', true)
        if (params.color !== undefined) payload.color = validateHexColor(params.color)
        if (params.thresholdPct !== undefined) payload.thresholdPct = validateQuotaThreshold(params.thresholdPct)
        if (params.runtime !== undefined) payload.runtime = validateRuntime(params.runtime)
        if (params.wslDistro !== undefined) payload.wslDistro = validateDistro(params.wslDistro, true)
        if (params.model !== undefined) payload.model = optionalString(params.model, 'Model')
        if (params.effort !== undefined) payload.effort = optionalString(params.effort, 'Effort')
        if (params.taskMd !== undefined) payload.taskMd = optionalString(params.taskMd, 'Task instructions')
        return engine.createAgent(payload)
      }
      case 'removeAgent':
        return engine.removeAgent(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'updateAgent': {
        const payload = {
          agentKey: requireNonEmptyString(params.agentKey, 'Agent key'),
        }
        if (params.label !== undefined) payload.label = optionalString(params.label, 'Label')
        if (params.role !== undefined) payload.role = optionalString(params.role, 'Role')
        if (params.roles !== undefined) payload.roles = validateStringArray(params.roles, 'Roles', true)
        if (params.color !== undefined) payload.color = validateHexColor(params.color)
        if (params.pos !== undefined) {
          const pos = Number(params.pos)
          if (typeof params.pos === 'boolean' || !Number.isInteger(pos) || pos < 1) {
            throw Error('Position must be a positive integer.')
          }
          payload.pos = pos
        }
        if (params.thresholdPct !== undefined) payload.thresholdPct = validateQuotaThreshold(params.thresholdPct)
        if (params.runtime !== undefined) payload.runtime = validateRuntime(params.runtime)
        if (params.wslDistro !== undefined) payload.wslDistro = validateDistro(params.wslDistro, true)
        if (params.model !== undefined) payload.model = optionalString(params.model, 'Model')
        if (params.effort !== undefined) payload.effort = optionalString(params.effort, 'Effort')
        return engine.updateAgent(payload)
      }
      case 'reorderAgents':
        return engine.reorderAgents(validateStringArray(params.orderedKeys, 'Ordered keys', false))
      case 'listRoles':
        return engine.listRoles()
      case 'addRole':
        return engine.addRole(requireNonEmptyString(params.role, 'Role'))
      case 'editRole':
        return engine.editRole(
          requireNonEmptyString(params.oldRole, 'Existing role'),
          requireNonEmptyString(params.newRole, 'New role'),
        )
      case 'deleteRole':
        return engine.deleteRole(requireNonEmptyString(params.role, 'Role'))
      case 'getHandoffState':
        return engine.getHandoffState(optionalNonEmptyString(params.projectId, 'Project ID'))
      case 'triggerHandoff': {
        const payload = {}
        if (params.projectId !== undefined) payload.projectId = optionalNonEmptyString(params.projectId, 'Project ID')
        if (params.chatId !== undefined) payload.chatId = optionalNonEmptyString(params.chatId, 'Chat ID')
        if (params.fromAgentKey !== undefined) payload.fromAgentKey = optionalNonEmptyString(params.fromAgentKey, 'Agent key')
        if (params.reason !== undefined) payload.reason = optionalString(params.reason, 'Reason')
        if (params.tasks !== undefined) payload.tasks = validateStringArray(params.tasks, 'Tasks', true)
        if (params.doneTasks !== undefined) payload.doneTasks = validateStringArray(params.doneTasks, 'Done tasks', true)
        if (params.modifiedFiles !== undefined) payload.modifiedFiles = validateStringArray(params.modifiedFiles, 'Modified files', true)
        if (params.notes !== undefined) payload.notes = optionalString(params.notes, 'Notes')
        if (params.originalGoal !== undefined) payload.originalGoal = optionalString(params.originalGoal, 'Goal')
        if (params.pendingPrompt !== undefined) payload.pendingPrompt = optionalString(params.pendingPrompt, 'Prompt')
        if (params.instructions !== undefined) payload.instructions = optionalString(params.instructions, 'Instructions')
        if (params.planning !== undefined) payload.planning = optionalString(params.planning, 'Planning')
        return engine.triggerHandoff(payload)
      }
      case 'refreshTokensNow':
        return engine.refreshTokensNow(optionalNonEmptyString(params.projectId, 'Project ID'))
      case 'getTaskMd':
        return engine.getTaskMd(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'saveTaskMd':
        return engine.saveTaskMd(
          requireNonEmptyString(params.agentKey, 'Agent key'),
          requireRawString(params.content, 'Content'),
        )
      case 'listInstructions':
        return engine.listInstructions()
      case 'readInstruction':
        return engine.readInstruction(
          requireNonEmptyString(params.scope, 'Scope'),
          requireNonEmptyString(params.id, 'Instruction ID'),
        )
      case 'saveInstruction': {
        const options =
          params.options && typeof params.options === 'object' && !Array.isArray(params.options)
            ? params.options
            : undefined
        return engine.saveInstruction(
          requireNonEmptyString(params.scope, 'Scope'),
          requireNonEmptyString(params.id, 'Instruction ID'),
          requireRawString(params.content, 'Content'),
          options,
        )
      }
      case 'linkInstructionFile': {
        const safePath = validateInstructionLocalPath(
          requireNonEmptyString(params.localPath, 'Local path'),
          false,
        )
        return engine.linkInstructionFile(
          requireNonEmptyString(params.scope, 'Scope'),
          requireNonEmptyString(params.id, 'Instruction ID'),
          safePath,
          params.mode !== undefined ? optionalNonEmptyString(params.mode, 'Mode') : undefined,
        )
      }
      case 'unlinkInstructionFile':
        return engine.unlinkInstructionFile(
          requireNonEmptyString(params.scope, 'Scope'),
          requireNonEmptyString(params.id, 'Instruction ID'),
        )
      case 'pickInstructionFile': {
        const res = await showOpenDialog({
          title: 'Select Markdown Instruction File',
          properties: ['openFile'],
          filters: [{ name: 'Markdown', extensions: ['md'] }],
        })
        if (res.canceled || !res.filePaths?.[0]) return null
        const filePath = validateInstructionLocalPath(res.filePaths[0], true)
        if (params.scope !== undefined || params.id !== undefined) {
          return engine.linkInstructionFile(
            requireNonEmptyString(params.scope, 'Scope'),
            requireNonEmptyString(params.id, 'Instruction ID'),
            filePath,
            optionalNonEmptyString(params.mode, 'Mode') || 'link',
          )
        }
        return filePath
      }
      case 'signIn':
        return engine.signIn(
          requireNonEmptyString(params.agentKey, 'Agent key'),
          optionalString(params.method, 'Method'),
        )
      case 'cancelLogin':
        return engine.cancelLogin(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'openLoginUrl': {
        const agentKey = requireNonEmptyString(params.agentKey, 'Agent key')
        const url = engine.getLoginUrl(agentKey)
        const agent = engine.getAgents().find((item) => item.agentKey === agentKey)
        if (!url || !agent || !isAllowedLoginUrl(agent.provider, url)) {
          throw Error('No login link available.')
        }
        return shell.openExternal(url)
      }
      case 'getLoginUrl':
        return engine.getLoginLinkInfo(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'copyLoginUrl': {
        const agentKey = requireNonEmptyString(params.agentKey, 'Agent key')
        const rawTimeout = Number(params.timeoutMs)
        const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(rawTimeout, 10000) : 4000
        const info = await engine.prepareLoginLink(agentKey, {
          start: params.start === undefined || requireBoolean(params.start, 'Start'),
          timeoutMs,
        })
        const agent = engine.getAgents().find((item) => item.agentKey === agentKey)
        if (!info.url || !agent || !isAllowedLoginUrl(agent.provider, info.url)) {
          throw Error('No login link available.')
        }
        let copied = false
        if (clipboard && typeof clipboard.writeText === 'function') {
          clipboard.writeText(info.url)
          copied = true
        }
        return { ok: true, ...info, copied }
      }
      case 'copyText': {
        if (typeof params.text !== 'string') throw Error('Text must be a string.')
        const text = params.text
        if (Buffer.byteLength(text) > MAX_WRITE_BYTES) throw Error('Clipboard text exceeds 2 MB limit.')
        if (!text) return false
        if (!clipboard || typeof clipboard.writeText !== 'function') return false
        clipboard.writeText(text)
        return true
      }
      case 'submitLoginCode':
        return engine.submitLoginCode(
          requireNonEmptyString(params.agentKey, 'Agent key'),
          requireNonEmptyString(params.code, 'Verification code'),
        )
      case 'logout':
        return engine.logout(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'models':
        return engine.listModels(requireNonEmptyString(params.agentKey, 'Agent key'))
      case 'toggleAgent':
        return engine.toggleAgent(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.agentKey, 'Agent key'),
        )
      case 'commands':
        return engine.getCommands(
          optionalString(params.prefix, 'Prefix'),
          optionalString(params.query, 'Query'),
          optionalNonEmptyString(params.agentKey, 'Agent key') || optionalNonEmptyString(params.provider, 'Provider'),
        )
      case 'formatSlashCommand':
        return engine.formatCommand(
          requireNonEmptyString(params.provider, 'Provider'),
          requireNonEmptyString(params.command, 'Command'),
          optionalString(params.args, 'Arguments'),
        )
      case 'addProject': {
        const res = await showOpenDialog({
          title: 'Open Project Folder',
          properties: ['openDirectory', 'createDirectory'],
        })
        if (res.canceled || !res.filePaths?.[0]) return null
        const rootPath = fs.realpathSync(res.filePaths[0])
        return engine.addProject(rootPath, path.basename(rootPath))
      }
      case 'selectProject':
        return engine.selectProject(requireNonEmptyString(params.projectId, 'Project ID'))
      case 'removeProject':
        return engine.removeProject(requireNonEmptyString(params.projectId, 'Project ID'))
      case 'createChat':
        return engine.createChat(
          optionalNonEmptyString(params.projectId, 'Project ID'),
          optionalString(params.title, 'Title'),
        )
      case 'renameChat':
        return engine.renameChat(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
          requireNonEmptyString(params.title, 'Title'),
        )
      case 'deleteChat':
        return engine.deleteChat(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
        )
      case 'getChat':
        return engine.getChat(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
        )
      case 'getInterAgentLog':
        return engine.getInterAgentLog(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
        )
      case 'listAgentsPvt':
        return engine.listAgentsPvt(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
        )
      case 'readAgentPvt':
        return engine.readAgentPvt(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
          requireNonEmptyString(params.agentKey, 'Agent key'),
        )
      case 'getWork':
        return engine.getWork(
          optionalNonEmptyString(params.projectId, 'Project ID'),
          optionalNonEmptyString(params.chatId, 'Chat ID'),
        )
      case 'sendPrompt': {
        const payload = {}
        if (params.projectId !== undefined) payload.projectId = optionalNonEmptyString(params.projectId, 'Project ID')
        if (params.chatId !== undefined) payload.chatId = optionalNonEmptyString(params.chatId, 'Chat ID')
        if (params.mode !== undefined) {
          const mode = requireNonEmptyString(params.mode, 'Mode')
          if (mode !== 'common' && mode !== 'individual') throw Error('Invalid prompt input mode.')
          payload.mode = mode
        }
        if (params.prompt !== undefined) payload.prompt = optionalString(params.prompt, 'Prompt')
        if (params.promptsByAgent !== undefined) {
          if (!params.promptsByAgent || typeof params.promptsByAgent !== 'object' || Array.isArray(params.promptsByAgent)) {
            throw Error('Invalid per-agent prompts.')
          }
          const cleanPrompts = {}
          for (const [key, value] of Object.entries(params.promptsByAgent)) {
            if (typeof value !== 'string') throw Error('Invalid per-agent prompts.')
            cleanPrompts[key] = value
          }
          payload.promptsByAgent = cleanPrompts
        }
        if (params.targetAgents !== undefined) {
          payload.targetAgents = validateStringArray(params.targetAgents, 'Target agents', false)
        }
        if (params.restrictToTargets === true) payload.restrictToTargets = true
        if (params.access !== undefined) {
          const access = requireNonEmptyString(params.access, 'Access mode')
          if (!ACCESS_MODES.has(access)) throw Error('Invalid access mode.')
          payload.access = access
        }
        if (params.executionMode !== undefined) payload.executionMode = validateExecutionMode(params.executionMode)
        if (params.quotaThreshold !== undefined) payload.quotaThreshold = validateQuotaThreshold(params.quotaThreshold)
        const started = await engine.sendPrompt(payload)
        return { chatId: started.chatId, promptId: started.promptId, executionMode: started.executionMode }
      }
      case 'stopRun':
        return engine.stopRun(
          requireNonEmptyString(params.projectId, 'Project ID'),
          requireNonEmptyString(params.chatId, 'Chat ID'),
        )
      case 'openFolder': {
        if (params.path !== undefined && params.path !== null && params.path !== '') {
          return shell.openPath(resolveAllowedOpenFolder(params.path))
        }
        const proj = projectById(optionalNonEmptyString(params.projectId, 'Project ID'))
        if (!proj) throw Error('Project not found.')
        if (isNoProject(proj)) {
          return shell.openPath(engine.historyStore.projectHistoryDir(proj))
        }
        return shell.openPath(resolveAllowedOpenFolder(proj.path))
      }
      case 'files': {
        const proj = projectById(optionalNonEmptyString(params.projectId, 'Project ID'))
        if (!proj) throw Error('Project not found.')
        if (isNoProject(proj)) throw Error('No workspace folder for No Project.')
        const subPath = optionalString(params.subPath, 'Subpath')
        const folder = subPath ? workspaceFile(proj, subPath) : resolveAllowedOpenFolder(proj.path)
        if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
          throw Error('Folder not found.')
        }
        return fs
          .readdirSync(folder, { withFileTypes: true })
          .filter((item) => !item.isSymbolicLink() && !['.git', 'node_modules'].includes(item.name.toLowerCase()))
          .map((item) => ({ name: item.name, dir: item.isDirectory() }))
          .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
          .slice(0, 500)
      }
      case 'readFile': {
        const proj = projectById(optionalNonEmptyString(params.projectId, 'Project ID'))
        if (!proj) throw Error('Project not found.')
        if (isNoProject(proj)) throw Error('No workspace folder for No Project.')
        const subPath = requireNonEmptyString(params.subPath, 'Subpath')
        const target = workspaceFile(proj, subPath)
        return withFile(target, fs.lstatSync(target), false, (fd, stat) => {
          if (stat.size > 500000) throw Error('File exceeds 500 KB limit.')
          const content = fs.readFileSync(fd, 'utf8')
          if (/[\x00\uFFFD]/.test(content)) throw Error('Open a UTF-8 text file.')
          return content
        })
      }
      case 'writeFile': {
        const proj = projectById(optionalNonEmptyString(params.projectId, 'Project ID'))
        if (!proj) throw Error('Project not found.')
        if (isNoProject(proj)) throw Error('No workspace folder for No Project.')
        const subPath = requireNonEmptyString(params.subPath, 'Subpath')
        const content = requireRawString(params.content, 'Content')
        if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES) {
          throw Error('File exceeds 2 MB limit.')
        }
        const target = workspaceFile(proj, subPath)
        const existing = fs.lstatSync(target, { throwIfNoEntry: false })
        if (existing) {
          return withFile(target, existing, true, (fd, stat) => {
            if (stat.size > MAX_WRITE_BYTES) throw Error('File exceeds 2 MB limit.')
            if (typeof params.original !== 'string' || fs.readFileSync(fd, 'utf8') !== params.original) {
              throw Error('File changed on disk. Reopen before saving.')
            }
            const data = Buffer.from(content, 'utf8')
            let offset = 0
            while (offset < data.length) {
              const count = fs.writeSync(fd, data, offset, data.length - offset, offset)
              if (!count) throw Error('Could not finish writing the file.')
              offset += count
            }
            fs.ftruncateSync(fd, data.length)
            return true
          })
        }
        if (params.original !== undefined) throw Error('File changed on disk. Reopen before saving.')
        fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' })
        return true
      }
      case 'min':
        getWindow()?.minimize()
        return true
      case 'max': {
        const win = getWindow()
        if (!win) return false
        if (win.isMaximized()) win.unmaximize()
        else win.maximize()
        return true
      }
      case 'close':
        getWindow()?.close()
        return true
      default:
        throw Error('Unknown IPC action: ' + op)
    }
  }
}

module.exports = { createIpcHandler }
