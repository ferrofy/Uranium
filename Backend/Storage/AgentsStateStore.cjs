const fs = require('node:fs')
const { readJsonSafe, writeJsonAtomic } = require('./fsAtomic.cjs')
const { assertInside } = require('./paths.cjs')
const { normalizeDistro } = require('./UserSettingsStore.cjs')
const { redactSecrets } = require('./InterAgentLog.cjs')

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function hasOwn(obj, key) {
  return isPlainObject(obj) && Object.prototype.hasOwnProperty.call(obj, key)
}

function runtimeScope(record) {
  const runtime = record.runtime === 'wsl' ? 'wsl' : 'windows'
  return { runtime, wslDistro: runtime === 'wsl' ? normalizeDistro(record.wslDistro) : '' }
}

function matchesScope(record, agent) {
  if (!isPlainObject(record)) return false
  if (record.agentKey && record.agentKey !== agent.agentKey) return false
  if (record.provider && record.provider !== agent.provider) return false
  if (record.runtime && !['windows', 'wsl'].includes(record.runtime)) return false
  const previous = runtimeScope(record)
  const current = runtimeScope(agent)
  return previous.runtime === current.runtime && previous.wslDistro.toLowerCase() === current.wslDistro.toLowerCase()
}

function emptyState(agent) {
  return {
    ...runtimeScope(agent),
    agentKey: agent.agentKey,
    provider: agent.provider,
    connected: false,
    identity: '',
    accountLabel: '',
    authMethod: agent.authMethod || 'system',
    lastVerifiedAt: null,
    explicitLoggedOut: false,
    authError: '',
    windows: [],
    stale: false,
  }
}

function isRemovedEntry(key, value) {
  const k = String(key ?? '').trim().toLowerCase()
  if (k === 'cursor' || k.startsWith('cursor_')) return true
  if (isPlainObject(value)) {
    if (String(value.provider ?? '').trim().toLowerCase() === 'cursor') return true
    const agentKey = String(value.agentKey ?? '').trim().toLowerCase()
    if (agentKey === 'cursor' || agentKey.startsWith('cursor_')) return true
  }
  return false
}

function createAgentsStateStore(paths, registryStore) {
  function authFilePath(agent) {
    return assertInside(registryStore.dataDir(agent), 'auth.json')
  }

  function loadAllMap() {
    const saved = readJsonSafe(paths.agentsStateFile, null)
    if (!isPlainObject(saved)) {
      if (fs.existsSync(paths.agentsStateFile)) {
        writeJsonAtomic(paths.agentsStateFile, {})
      }
      return {}
    }
    const cleaned = Object.create(null)
    let removed = false
    for (const [key, value] of Object.entries(saved)) {
      if (isRemovedEntry(key, value) || !isPlainObject(value)) {
        removed = true
        continue
      }
      cleaned[key] = value
    }
    if (removed) {
      writeJsonAtomic(paths.agentsStateFile, cleaned)
    }
    return cleaned
  }

  function isConnectedRecord(rec) {
    if (!rec || typeof rec !== 'object') return false
    if (rec.explicitLoggedOut) return false
    return Boolean(rec.connected || rec.signedIn)
  }

  function pickNewer(primary, secondary) {
    if (!primary && !secondary) return null
    if (!primary) return secondary
    if (!secondary) return primary
    const pTime = Date.parse(primary.updatedAt || primary.lastVerifiedAt || 0) || 0
    const sTime = Date.parse(secondary.updatedAt || secondary.lastVerifiedAt || 0) || 0
    if (primary.explicitLoggedOut && !secondary.explicitLoggedOut) {
      return pTime >= sTime ? primary : secondary
    }
    const pConn = isConnectedRecord(primary)
    const sConn = isConnectedRecord(secondary)
    if (pConn && !sConn) {
      if (secondary.explicitLoggedOut && sTime > pTime) return secondary
      return primary
    }
    if (sConn && !pConn) {
      if (primary.explicitLoggedOut && pTime > sTime) return primary
      return secondary
    }
    return sTime > pTime ? secondary : primary
  }

  function getState(agent) {
    const map = loadAllMap()
    const fromCentral = hasOwn(map, agent.agentKey) ? map[agent.agentKey] : null
    const rawAgentFile = readJsonSafe(authFilePath(agent), null)
    const fromAgentFile = isPlainObject(rawAgentFile) ? rawAgentFile : null
    const chosen = pickNewer(
      matchesScope(fromCentral, agent) ? fromCentral : null,
      matchesScope(fromAgentFile, agent) ? fromAgentFile : null,
    )
    const base = emptyState(agent)
    if (!isPlainObject(chosen)) return base
    const connected = isConnectedRecord(chosen)
    const identity = String(chosen.identity || chosen.account || '')
    const accountLabel = String(chosen.accountLabel || chosen.account || identity)
    return {
      ...base,
      ...chosen,
      agentKey: agent.agentKey,
      provider: agent.provider,
      identity,
      accountLabel,
      authMethod: chosen.authMethod || chosen.method || agent.authMethod || 'system',
      connected,
      explicitLoggedOut: Boolean(chosen.explicitLoggedOut),
      windows: Array.isArray(chosen.windows) ? chosen.windows : [],
    }
  }

  function saveState(agent, nextState) {
    const connected = Boolean(nextState.connected) && !Boolean(nextState.explicitLoggedOut)
    const identity = String(nextState.identity || '')
    const accountLabel = String(nextState.accountLabel || identity)
    const payload = {
      ...runtimeScope(agent),
      agentKey: agent.agentKey,
      provider: agent.provider,
      connected,
      signedIn: connected,
      identity,
      account: accountLabel,
      accountLabel,
      authMethod: String(nextState.authMethod || agent.authMethod || 'system'),
      lastVerifiedAt: nextState.lastVerifiedAt || null,
      explicitLoggedOut: Boolean(nextState.explicitLoggedOut),
      authError: redactSecrets(nextState.authError),
      windows: Array.isArray(nextState.windows) ? nextState.windows : [],
      stale: Boolean(nextState.stale),
      updatedAt: new Date().toISOString(),
    }
    const map = loadAllMap()
    map[agent.agentKey] = payload
    writeJsonAtomic(paths.agentsStateFile, map)
    writeJsonAtomic(authFilePath(agent), payload)
    return payload
  }

  function markSignedIn(agent, details = {}) {
    const existing = getState(agent)
    const identity = String(details.identity || existing.identity || agent.providerName + ' account')
    const accountLabel = String(details.accountLabel || identity)
    return saveState(agent, {
      ...existing,
      connected: true,
      explicitLoggedOut: false,
      identity,
      accountLabel,
      authMethod: details.authMethod || agent.authMethod || existing.authMethod,
      lastVerifiedAt: new Date().toISOString(),
      authError: '',
      windows: Array.isArray(details.windows) && details.windows.length ? details.windows : existing.windows,
      stale: false,
    })
  }

  function recordProbeResult(agent, probeResult, softError = '') {
    const existing = getState(agent)
    if (existing.explicitLoggedOut) return existing
    if (probeResult && probeResult.identity) {
      const keepExistingLabel =
        existing.connected &&
        !existing.explicitLoggedOut &&
        existing.identity &&
        existing.identity.includes('@') &&
        !probeResult.identity.includes('@')
      return saveState(agent, {
        ...existing,
        connected: true,
        identity: keepExistingLabel ? existing.identity : probeResult.identity,
        accountLabel: keepExistingLabel
          ? existing.accountLabel
          : probeResult.accountLabel || probeResult.identity,
        lastVerifiedAt: new Date().toISOString(),
        authError: '',
        windows:
          Array.isArray(probeResult.windows) && probeResult.windows.length
            ? probeResult.windows
            : existing.windows,
        stale: false,
      })
    }
    if (existing.connected && !existing.explicitLoggedOut) {
      return saveState(agent, {
        ...existing,
        connected: true,
        explicitLoggedOut: false,
        authError: softError ? String(softError) : existing.authError,
        stale: true,
      })
    }
    return saveState(agent, {
      ...existing,
      authError: softError ? String(softError) : existing.authError,
    })
  }

  function updateWindows(agent, windows, stale = false) {
    const existing = getState(agent)
    if (existing.explicitLoggedOut) return existing
    return saveState(agent, {
      ...existing,
      windows: Array.isArray(windows) ? windows : existing.windows,
      stale: Boolean(stale),
      lastVerifiedAt: !stale ? new Date().toISOString() : existing.lastVerifiedAt,
    })
  }

  function markExplicitLogout(agent) {
    return saveState(agent, {
      ...emptyState(agent),
      connected: false,
      explicitLoggedOut: true,
      lastVerifiedAt: null,
      authError: '',
    })
  }

  function deleteState(agentKey) {
    if (typeof agentKey !== 'string' || !agentKey) return
    const map = loadAllMap()
    if (hasOwn(map, agentKey)) {
      delete map[agentKey]
      writeJsonAtomic(paths.agentsStateFile, map)
    }
  }

  return {
    authFilePath,
    getState,
    saveState,
    markSignedIn,
    recordProbeResult,
    updateWindows,
    markExplicitLogout,
    deleteState,
  }
}

module.exports = { createAgentsStateStore, emptyState }
