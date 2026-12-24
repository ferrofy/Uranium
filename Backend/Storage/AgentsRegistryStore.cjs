const fs = require('node:fs')
const path = require('node:path')
const {
  PROVIDERS,
  DEFAULT_ROLES,
  isValidHexColor,
  getProvider,
  makeAgentKey,
} = require('../Providers/catalog.cjs')
const { readJsonSafe, writeJsonAtomic, readTextSafe, writeTextAtomic } = require('./fsAtomic.cjs')
const { safeSegment, assertInside } = require('./paths.cjs')
const {
  DEFAULT_WSL_DISTRO,
  VALID_RUNTIMES,
  isValidDistroName,
  normalizeRuntime,
  normalizeDistro,
} = require('./UserSettingsStore.cjs')

const MAX_ROLES = 12
const MAX_ROLE_LEN = 40
const MAX_ROLE_STR_LEN = 120
const DEFAULT_THRESHOLD_PCT = 10
const MAX_THRESHOLD_PCT = 95
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/
const EFFORT_RE = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/
const AGENT_FOLDER_RE = /^Agent_[1-9]\d*$/
const AGENT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const PY_ID_RE = /^[A-Za-z0-9_]+$/

function normalizeSingleRole(value) {
  return String(value ?? '').trim().slice(0, MAX_ROLE_LEN)
}

function normalizeRoles(input, fallback = ['Other']) {
  const source = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(',')
      : []
  const out = []
  const seen = new Set()
  for (const raw of source) {
    const cleaned = normalizeSingleRole(raw)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= MAX_ROLES) break
  }
  if (out.length) return out
  const fb = Array.isArray(fallback) ? fallback : [fallback]
  const cleanFallback = []
  const fbSeen = new Set()
  for (const raw of fb) {
    const cleaned = normalizeSingleRole(raw)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (fbSeen.has(key)) continue
    fbSeen.add(key)
    cleanFallback.push(cleaned)
    if (cleanFallback.length >= MAX_ROLES) break
  }
  return cleanFallback.length ? cleanFallback : ['Other']
}

function normalizePresetRoles(list) {
  const out = []
  const seen = new Set()
  for (const raw of list) {
    const cleaned = normalizeSingleRole(raw)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
  }
  return out
}

function syncRoleString(roles) {
  return roles.join(', ').slice(0, MAX_ROLE_STR_LEN)
}

function normalizeThresholdPct(value, fallback = DEFAULT_THRESHOLD_PCT) {
  if (value === undefined || value === null || value === '') return fallback
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(0, Math.min(MAX_THRESHOLD_PCT, Math.round(num)))
}

function normalizePos(value, fallback) {
  const num = Number(value)
  if (Number.isInteger(num) && num >= 1) return num
  return fallback
}

function sortAndNormalizePositions(list) {
  const sorted = [...list].sort((a, b) => {
    const pa = Number.isFinite(Number(a.pos)) && Number(a.pos) >= 1 ? Number(a.pos) : Number.MAX_SAFE_INTEGER
    const pb = Number.isFinite(Number(b.pos)) && Number(b.pos) >= 1 ? Number(b.pos) : Number.MAX_SAFE_INTEGER
    if (pa !== pb) return pa - pb
    return String(a.agentKey).localeCompare(String(b.agentKey))
  })
  for (let i = 0; i < sorted.length; i += 1) {
    sorted[i].pos = i + 1
  }
  return sorted
}

function buildDefaultTaskMd(agent) {
  const roles = normalizeRoles(agent.roles || agent.role, ['Other'])
  return [
    '# ' + agent.agentKey,
    '',
    'Role: ' + syncRoleString(roles),
    'Provider: ' + agent.providerName,
    '',
    '## Responsibilities',
    agent.instructions || 'Deliver accurate, concise work aligned with your assigned role.',
    '',
    '## Collaboration Rules',
    '- Follow the user’s brief and report progress, results and remaining work.',
    '- Uranium supplies chat context and saves communication. Leave log and note files to Uranium.',
    '- Save a note for your own agent with `[[PVT_WRITE:<notes>]]`.',
    '- In Parallel only, request a dependency with `[[WAIT:<Agent_Key>]]` or `[[ASK:<Agent_Key>:<question>]]`.',
  ].join('\n')
}

function buildDefaultSigninPy(providerInfo, agentKey) {
  const safeProvider = String(providerInfo?.provider ?? '')
  const safeKey = String(agentKey ?? '')
  if (!PY_ID_RE.test(safeProvider) || !PY_ID_RE.test(safeKey)) {
    throw Error('Invalid agent identifier for Signin.py.')
  }
  return [
    'import sys',
    'from pathlib import Path',
    '',
    'ROOT = Path(__file__).resolve().parents[2]',
    'if str(ROOT) not in sys.path:',
    '    sys.path.insert(0, str(ROOT))',
    '',
    'from common_auth import run_cli',
    '',
    "if __name__ == '__main__':",
    '    raise SystemExit(run_cli(' + JSON.stringify(safeProvider) + ', ' + JSON.stringify(safeKey) + '))',
  ].join('\n')
}

function isRemovedProvider(providerId) {
  return String(providerId ?? '').trim().toLowerCase() === 'cursor'
}

function isRemovedAgent(raw) {
  if (!raw || typeof raw !== 'object') return false
  if (isRemovedProvider(raw.provider)) return true
  const key = String(raw.agentKey ?? '').trim().toLowerCase()
  return key === 'cursor' || key.startsWith('cursor_')
}

function agentKeyId(value) {
  const str = String(value ?? '')
  return process.platform === 'win32' ? str.toLowerCase() : str
}

function createSeedAgents() {
  const orderedProviders = [...PROVIDERS]
    .filter((info) => !isRemovedProvider(info.provider))
    .sort((a, b) => (a.defaultPos || 99) - (b.defaultPos || 99))
  const list = []
  for (let i = 0; i < orderedProviders.length; i += 1) {
    const info = orderedProviders[i]
    const agentFolder = 'Agent_1'
    const agentKey = makeAgentKey(info, agentFolder)
    const roles = normalizeRoles([info.defaultRoles[0] || 'Other'], ['Other'])
    list.push({
      agentKey,
      provider: info.provider,
      providerName: info.name,
      color: info.color,
      agentFolder,
      label: info.name + ' Agent 1',
      roles,
      role: syncRoleString(roles),
      pos: info.defaultPos || i + 1,
      thresholdPct: DEFAULT_THRESHOLD_PCT,
      runtime: 'windows',
      wslDistro: DEFAULT_WSL_DISTRO,
      instructions: info.defaultInstructions,
      agentDataDir: info.agentDataDir,
      dataDir: info.dataDir,
      authMethod: info.authMethod,
      model: '',
      effort: '',
      isDefault: true,
      createdAt: new Date().toISOString(),
    })
  }
  return sortAndNormalizePositions(list)
}

function createAgentsRegistryStore(paths, options = {}) {
  const rolesFile = path.join(paths.userDataDir, 'roles.json')
  const userSettingsStore = options?.userSettingsStore || null

  function syncSettings(agent) {
    if (!userSettingsStore || !agent?.agentKey) return
    userSettingsStore.saveAgentSettings(agent.agentKey, {
      color: agent.color,
      model: agent.model || '',
      effort: agent.effort || '',
      runtime: agent.runtime || 'windows',
      wslDistro: agent.wslDistro || DEFAULT_WSL_DISTRO,
    })
  }

  function agentDir(agent) {
    const provDir = safeSegment(agent.agentDataDir, 'Agent')
    const folder = safeSegment(agent.agentFolder, 'Agent_1')
    return assertInside(paths.agentsDataDir, path.join(provDir, folder))
  }

  function dataDir(agent) {
    const provDir = safeSegment(agent.dataDir, 'Agent')
    const folder = safeSegment(agent.agentFolder, 'Agent_1')
    return assertInside(paths.dataDir, path.join(provDir, folder))
  }

  function taskMdPath(agent) {
    return assertInside(agentDir(agent), 'Task.md')
  }

  function signinPyPath(agent) {
    return assertInside(agentDir(agent), 'Signin.py')
  }

  function ensureAgentFiles(agent, taskMdOverride, overwriteTask = false) {
    fs.mkdirSync(agentDir(agent), { recursive: true })
    fs.mkdirSync(dataDir(agent), { recursive: true })
    const taskFile = taskMdPath(agent)
    if (typeof taskMdOverride === 'string' && taskMdOverride.trim()) {
      writeTextAtomic(taskFile, taskMdOverride.trim() + '\n')
    } else if (overwriteTask || !fs.existsSync(taskFile)) {
      writeTextAtomic(taskFile, buildDefaultTaskMd(agent) + '\n')
    }
    const signinFile = signinPyPath(agent)
    if (!fs.existsSync(signinFile)) {
      const info = getProvider(agent.provider)
      if (info) writeTextAtomic(signinFile, buildDefaultSigninPy(info, agent.agentKey) + '\n')
    }
  }

  function syncTaskMdRole(agent) {
    const taskFile = taskMdPath(agent)
    if (!fs.existsSync(taskFile)) {
      ensureAgentFiles(agent)
      return
    }
    const roleLine = 'Role: ' + syncRoleString(normalizeRoles(agent.roles || agent.role, ['Other']))
    const existing = readTextSafe(taskFile, '')
    let next
    if (/^Role:.*$/im.test(existing)) {
      next = existing.replace(/^Role:.*$/im, () => roleLine)
    } else if (/^#\s+.*$/m.test(existing)) {
      next = existing.replace(/^#\s+.*$/m, (line) => line + '\n\n' + roleLine)
    } else {
      next = roleLine + '\n\n' + existing
    }
    writeTextAtomic(taskFile, next)
  }

  function normalizeAgent(raw, index = 0) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    if (isRemovedAgent(raw)) return null
    const info = getProvider(raw.provider)
    if (!info) return null
    const rawFolder = String(raw.agentFolder || 'Agent_1').trim()
    const agentFolder = AGENT_FOLDER_RE.test(rawFolder) ? rawFolder : 'Agent_1'
    const fallbackKey = makeAgentKey(info, agentFolder)
    const rawKey = typeof raw.agentKey === 'string' ? raw.agentKey.trim() : ''
    const agentKey = rawKey && AGENT_KEY_RE.test(rawKey) ? rawKey : fallbackKey
    const fallbackRole = [info.defaultRoles[0] || 'Other']
    const roleSource = Array.isArray(raw.roles) && raw.roles.length ? raw.roles : raw.role
    const roles = normalizeRoles(roleSource, fallbackRole)
    const candidateColor = typeof raw.color === 'string' ? raw.color.trim() : ''
    const color = isValidHexColor(candidateColor) ? candidateColor : info.color
    const pos = normalizePos(raw.pos, info.defaultPos || index + 1)
    const thresholdPct = normalizeThresholdPct(raw.thresholdPct, DEFAULT_THRESHOLD_PCT)
    const runtime = agentFolder === 'Agent_2' ? 'wsl' : normalizeRuntime(raw.runtime, 'windows')
    const wslDistro = normalizeDistro(raw.wslDistro, DEFAULT_WSL_DISTRO)
    const rawModel = typeof raw.model === 'string' ? raw.model.trim() : ''
    const model = rawModel && MODEL_RE.test(rawModel) ? rawModel : ''
    const rawEffort = typeof raw.effort === 'string' ? raw.effort.trim() : ''
    const effort = rawEffort && EFFORT_RE.test(rawEffort) ? rawEffort : ''
    return {
      agentKey,
      provider: info.provider,
      providerName: info.name,
      color,
      agentFolder,
      label: String(raw.label || info.name + ' ' + agentFolder.replace('_', ' ')).trim().slice(0, 64),
      roles,
      role: syncRoleString(roles),
      pos,
      thresholdPct,
      runtime,
      wslDistro,
      instructions: String(raw.instructions || info.defaultInstructions).trim(),
      agentDataDir: info.agentDataDir,
      dataDir: info.dataDir,
      authMethod: info.authMethod,
      model,
      effort,
      isDefault: Boolean(raw.isDefault),
      createdAt: raw.createdAt || new Date().toISOString(),
    }
  }

  function dedupeAndNormalize(rawList) {
    const seenKeys = new Set()
    const out = []
    for (let i = 0; i < rawList.length; i += 1) {
      const normalized = normalizeAgent(rawList[i], i)
      if (!normalized) continue
      const id = agentKeyId(normalized.agentKey)
      if (seenKeys.has(id)) continue
      seenKeys.add(id)
      out.push(normalized)
    }
    return sortAndNormalizePositions(out)
  }

  function load() {
    const raw = readJsonSafe(paths.agentsRegistryFile, null)
    const rawArray = Array.isArray(raw) ? raw : []
    let list = dedupeAndNormalize(rawArray)
    const posChanged =
      list.length === rawArray.length &&
      list.some((item, idx) => {
        const orig = rawArray[idx]
        if (!orig || typeof orig !== 'object') return true
        return (
          orig.agentKey !== item.agentKey ||
          orig.pos !== item.pos ||
          orig.runtime !== item.runtime ||
          orig.color !== item.color ||
          orig.model !== item.model ||
          orig.effort !== item.effort
        )
      })
    const dirty = Array.isArray(raw) && (list.length < rawArray.length || posChanged)
    if (!list.length) {
      list = createSeedAgents()
      writeJsonAtomic(paths.agentsRegistryFile, list)
    } else if (dirty) {
      writeJsonAtomic(paths.agentsRegistryFile, list)
    }
    for (const agent of list) {
      ensureAgentFiles(agent)
      if (userSettingsStore && !fs.existsSync(userSettingsStore.settingsFilePath(agent.agentKey))) {
        syncSettings(agent)
      }
    }
    return list
  }

  function save(list) {
    if (!Array.isArray(list)) throw Error('Agents list must be an array.')
    const sorted = dedupeAndNormalize(list)
    writeJsonAtomic(paths.agentsRegistryFile, sorted)
    return sorted
  }

  function findByKey(list, agentKey) {
    return list.find((item) => item.agentKey === agentKey) || null
  }

  function nextFolderNumber(list, providerId) {
    const used = new Set()
    for (const item of list) {
      if (item.provider !== providerId) continue
      const match = String(item.agentFolder || '').match(/^Agent_(\d+)$/)
      if (!match) continue
      const num = Number(match[1])
      if (Number.isInteger(num) && num >= 1) used.add(num)
    }
    let candidate = 1
    while (used.has(candidate)) candidate += 1
    return candidate
  }

  function listRoles() {
    const raw = readJsonSafe(rolesFile, null)
    if (!Array.isArray(raw)) {
      const seeded = [...DEFAULT_ROLES]
      writeJsonAtomic(rolesFile, seeded)
      return seeded
    }
    return normalizePresetRoles(raw)
  }

  function saveRoles(list) {
    const normalized = normalizePresetRoles(list)
    writeJsonAtomic(rolesFile, normalized)
    return normalized
  }

  function addRole(role) {
    const cleaned = normalizeSingleRole(role)
    if (!cleaned) throw Error('Role name is required.')
    const current = listRoles()
    if (current.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
      return current
    }
    current.push(cleaned)
    return saveRoles(current)
  }

  function editRole(oldRole, newRole) {
    const oldClean = normalizeSingleRole(oldRole)
    const newClean = normalizeSingleRole(newRole)
    if (!oldClean) throw Error('Original role is required.')
    if (!newClean) throw Error('New role name is required.')
    const oldKey = oldClean.toLowerCase()
    const currentRoles = listRoles()
    const updatedRoles = saveRoles(
      currentRoles.map((item) => (item.toLowerCase() === oldKey ? newClean : item)),
    )
    const list = load()
    let agentsChanged = false
    for (const agent of list) {
      if (!agent.roles.some((item) => item.toLowerCase() === oldKey)) continue
      agent.roles = normalizeRoles(
        agent.roles.map((item) => (item.toLowerCase() === oldKey ? newClean : item)),
        ['Other'],
      )
      agent.role = syncRoleString(agent.roles)
      syncTaskMdRole(agent)
      agentsChanged = true
    }
    const agents = agentsChanged ? save(list) : list
    return { roles: updatedRoles, agents }
  }

  function deleteRole(role) {
    const target = normalizeSingleRole(role)
    if (!target) throw Error('Role name is required.')
    const targetKey = target.toLowerCase()
    const currentRoles = listRoles()
    const updatedRoles = saveRoles(currentRoles.filter((item) => item.toLowerCase() !== targetKey))
    const list = load()
    let agentsChanged = false
    for (const agent of list) {
      if (!agent.roles.some((item) => item.toLowerCase() === targetKey)) continue
      const remaining = agent.roles.filter((item) => item.toLowerCase() !== targetKey)
      agent.roles = normalizeRoles(remaining, ['Other'])
      agent.role = syncRoleString(agent.roles)
      syncTaskMdRole(agent)
      agentsChanged = true
    }
    const agents = agentsChanged ? save(list) : list
    return { roles: updatedRoles, agents }
  }

  function reorderAgents(orderedKeys) {
    const list = load()
    const byKey = new Map(list.map((item) => [item.agentKey, item]))
    const ordered = []
    const seen = new Set()
    if (Array.isArray(orderedKeys)) {
      for (const key of orderedKeys) {
        if (typeof key !== 'string' || seen.has(key)) continue
        const found = byKey.get(key)
        if (!found) continue
        seen.add(key)
        ordered.push(found)
      }
    }
    for (const item of list) {
      if (seen.has(item.agentKey)) continue
      seen.add(item.agentKey)
      ordered.push(item)
    }
    for (let i = 0; i < ordered.length; i += 1) {
      ordered[i].pos = i + 1
    }
    return save(ordered)
  }

  function createAgent({ provider, name, role, roles, color, thresholdPct, runtime, wslDistro, model, effort, taskMd }) {
    if (isRemovedProvider(provider)) throw Error('Cursor provider has been removed.')
    const info = getProvider(provider)
    if (!info) throw Error('Unknown provider.')
    const list = load()
    const num = nextFolderNumber(list, info.provider)
    const agentFolder = 'Agent_' + num
    const agentKey = makeAgentKey(info, agentFolder)
    const fallbackRole = [info.defaultRoles[0] || 'Other']
    const roleSource = Array.isArray(roles) && roles.length ? roles : role
    const resolvedRoles = normalizeRoles(roleSource, fallbackRole)
    let resolvedColor = info.color
    if (typeof color === 'string' && color.trim()) {
      const trimmedColor = color.trim()
      if (!isValidHexColor(trimmedColor)) {
        throw Error('Use a valid #RRGGBB hex color.')
      }
      resolvedColor = trimmedColor
    }
    let resolvedRuntime = num === 2 ? 'wsl' : 'windows'
    if (runtime !== undefined && runtime !== '') {
      const candidate = String(runtime).trim().toLowerCase()
      if (!VALID_RUNTIMES.includes(candidate)) {
        throw Error('Runtime must be windows or wsl.')
      }
      resolvedRuntime = num === 2 ? 'wsl' : candidate
    }
    let resolvedDistro = DEFAULT_WSL_DISTRO
    if (wslDistro !== undefined && String(wslDistro).trim()) {
      const candidate = String(wslDistro).trim()
      if (!isValidDistroName(candidate)) {
        throw Error('Invalid WSL distro name.')
      }
      resolvedDistro = candidate
    }
    let resolvedModel = ''
    if (typeof model === 'string' && model.trim()) {
      const trimmed = model.trim()
      if (!MODEL_RE.test(trimmed)) {
        throw Error('Use a CLI model ID without spaces.')
      }
      resolvedModel = trimmed
    }
    let resolvedEffort = ''
    if (typeof effort === 'string' && effort.trim()) {
      const trimmed = effort.trim()
      if (!EFFORT_RE.test(trimmed)) {
        throw Error('Unknown thinking level.')
      }
      resolvedEffort = trimmed
    }
    const maxPos = list.reduce((acc, item) => Math.max(acc, Number(item.pos) || 0), 0)
    const agent = {
      agentKey,
      provider: info.provider,
      providerName: info.name,
      color: resolvedColor,
      agentFolder,
      label: String(name || info.name + ' Agent ' + num).trim().slice(0, 64),
      roles: resolvedRoles,
      role: syncRoleString(resolvedRoles),
      pos: maxPos + 1,
      thresholdPct: normalizeThresholdPct(thresholdPct, DEFAULT_THRESHOLD_PCT),
      runtime: resolvedRuntime,
      wslDistro: resolvedDistro,
      instructions: info.defaultInstructions,
      agentDataDir: info.agentDataDir,
      dataDir: info.dataDir,
      authMethod: info.authMethod,
      model: resolvedModel,
      effort: resolvedEffort,
      isDefault: false,
      createdAt: new Date().toISOString(),
    }
    ensureAgentFiles(agent, taskMd, true)
    list.push(agent)
    const saved = save(list)
    syncSettings(agent)
    return { agent, list: saved }
  }

  function updateAgent({ agentKey, label, role, roles, color, pos, thresholdPct, runtime, wslDistro, model, effort }) {
    let list = load()
    const agent = findByKey(list, agentKey)
    if (!agent) throw Error('Agent not found.')
    if (typeof label === 'string' && label.trim()) agent.label = label.trim().slice(0, 64)
    let rolesChanged = false
    if (Array.isArray(roles)) {
      agent.roles = normalizeRoles(roles, ['Other'])
      agent.role = syncRoleString(agent.roles)
      rolesChanged = true
    } else if (typeof role === 'string' && role.trim()) {
      agent.roles = normalizeRoles(role, ['Other'])
      agent.role = syncRoleString(agent.roles)
      rolesChanged = true
    }
    if (typeof color === 'string') {
      const trimmedColor = color.trim()
      if (!trimmedColor) {
        const info = getProvider(agent.provider)
        if (info) agent.color = info.color
      } else if (!isValidHexColor(trimmedColor)) {
        throw Error('Use a valid #RRGGBB hex color.')
      } else {
        agent.color = trimmedColor
      }
    }
    if (thresholdPct !== undefined) {
      agent.thresholdPct = normalizeThresholdPct(thresholdPct, agent.thresholdPct)
    }
    if (runtime !== undefined) {
      const candidate = String(runtime ?? '').trim().toLowerCase()
      if (!VALID_RUNTIMES.includes(candidate)) {
        throw Error('Runtime must be windows or wsl.')
      }
      if (agent.agentFolder === 'Agent_2' && candidate !== 'wsl') throw Error('Account 2 requires WSL.')
      agent.runtime = candidate
    }
    if (wslDistro !== undefined) {
      const candidate = String(wslDistro ?? '').trim()
      if (candidate && !isValidDistroName(candidate)) {
        throw Error('Invalid WSL distro name.')
      }
      agent.wslDistro = candidate || DEFAULT_WSL_DISTRO
    }
    if (typeof model === 'string') {
      const trimmed = model.trim()
      if (trimmed && !MODEL_RE.test(trimmed)) {
        throw Error('Use a CLI model ID without spaces.')
      }
      agent.model = trimmed
    }
    if (typeof effort === 'string') {
      const trimmed = effort.trim()
      if (trimmed && !EFFORT_RE.test(trimmed)) {
        throw Error('Unknown thinking level.')
      }
      agent.effort = trimmed
    }
    if (pos !== undefined && pos !== null && pos !== '') {
      const numPos = Number(pos)
      if (Number.isFinite(numPos)) {
        const others = list.filter((item) => item.agentKey !== agentKey)
        const targetIdx = Math.max(0, Math.min(others.length, Math.round(numPos) - 1))
        others.splice(targetIdx, 0, agent)
        for (let i = 0; i < others.length; i += 1) {
          others[i].pos = i + 1
        }
        list = others
      }
    }
    if (rolesChanged) syncTaskMdRole(agent)
    const saved = save(list)
    const updated = findByKey(saved, agentKey) || agent
    const settings = {}
    for (const [key, value] of Object.entries({ color, runtime, wslDistro, model, effort })) {
      if (value !== undefined) settings[key] = updated[key]
    }
    if (userSettingsStore && Object.keys(settings).length) userSettingsStore.saveAgentSettings(agentKey, settings)
    return { agent: updated, list: saved }
  }

  function removeAgent(agentKey) {
    const list = load()
    const agent = findByKey(list, agentKey)
    if (!agent) throw Error('Agent not found.')
    const providerCount = list.filter((item) => item.provider === agent.provider).length
    if (providerCount <= 1) {
      throw Error('Keep at least one ' + agent.providerName + ' agent.')
    }
    const next = list.filter((item) => item.agentKey !== agentKey)
    const saved = save(next)
    if (userSettingsStore) {
      try {
        userSettingsStore.deleteAgentSettings(agentKey)
      } catch {}
    }
    return saved
  }

  function readTaskMd(agentKey) {
    const list = load()
    const agent = findByKey(list, agentKey)
    if (!agent) throw Error('Agent not found.')
    ensureAgentFiles(agent)
    return readTextSafe(taskMdPath(agent), '')
  }

  function saveTaskMd(agentKey, content) {
    const list = load()
    const agent = findByKey(list, agentKey)
    if (!agent) throw Error('Agent not found.')
    ensureAgentFiles(agent)
    const text = String(content ?? '').slice(0, 12000)
    writeTextAtomic(taskMdPath(agent), text)
    const roleMatch = text.match(/^Role:\s*(.+)$/im)
    if (roleMatch && roleMatch[1].trim()) {
      agent.roles = normalizeRoles(roleMatch[1], agent.roles)
      agent.role = syncRoleString(agent.roles)
      save(list)
    }
    return text
  }

  function readRolesFromTask(agent) {
    const text = readTextSafe(taskMdPath(agent), '')
    const match = text.match(/^Role:\s*(.+)$/im)
    const fallback = Array.isArray(agent.roles) && agent.roles.length ? agent.roles : [agent.role || 'Other']
    if (match && match[1].trim()) {
      return normalizeRoles(match[1], fallback)
    }
    return normalizeRoles(fallback, ['Other'])
  }

  function readRoleFromTask(agent) {
    return syncRoleString(readRolesFromTask(agent))
  }

  return {
    load,
    save,
    findByKey,
    agentDir,
    dataDir,
    taskMdPath,
    signinPyPath,
    createAgent,
    updateAgent,
    removeAgent,
    readTaskMd,
    saveTaskMd,
    readRoleFromTask,
    readRolesFromTask,
    listRoles,
    addRole,
    editRole,
    deleteRole,
    reorderAgents,
  }
}

module.exports = { createAgentsRegistryStore, buildDefaultTaskMd, buildDefaultSigninPy, DEFAULT_THRESHOLD_PCT }
