const MAX_TIMER_MS = 2147483647

function detectCycle(waitingMap, startAgent, targetAgent) {
  if (!waitingMap || typeof waitingMap !== 'object') return false
  if (!startAgent || !targetAgent) return false
  if (startAgent === targetAgent) return true
  const visited = new Set([startAgent])
  let cursor = targetAgent
  while (cursor) {
    if (visited.has(cursor)) return true
    visited.add(cursor)
    cursor = Object.prototype.hasOwnProperty.call(waitingMap, cursor) ? waitingMap[cursor] || null : null
  }
  return false
}

function resolveWaitLimit(customTimeoutMs, defaultTimeoutMs) {
  const fallbackNum = Number(defaultTimeoutMs)
  const safeDefault = Number.isFinite(fallbackNum) && fallbackNum > 0 ? fallbackNum : 120000
  const candidate = customTimeoutMs !== undefined && customTimeoutMs !== null ? Number(customTimeoutMs) : safeDefault
  const chosen = Number.isFinite(candidate) && candidate > 0 ? candidate : safeDefault
  return Math.min(MAX_TIMER_MS, Math.max(100, chosen))
}

function createDependencyQueue({ timeoutMs = 120000 } = {}) {
  const waitingMap = Object.create(null)
  const completions = new Map()
  const failed = new Map()
  const waiters = new Map()

  function markCompleted(agentKey, output) {
    const value = String(output ?? '')
    failed.delete(agentKey)
    completions.set(agentKey, value)
    delete waitingMap[agentKey]
    const pending = waiters.get(agentKey) || []
    waiters.delete(agentKey)
    for (const entry of pending) {
      entry.resolve(value)
    }
  }

  function rejectWaiters(targetKey, reason) {
    const pending = waiters.get(targetKey) || []
    waiters.delete(targetKey)
    if (!pending.length) return
    const err = reason instanceof Error ? reason : Error(String(reason || 'Agent ' + targetKey + ' failed.'))
    for (const entry of pending) {
      entry.reject(err)
    }
  }

  function failAgent(agentKey, reason) {
    if (!agentKey) return
    const rootErr =
      reason instanceof Error
        ? reason
        : Error(String(reason || 'Dependency ' + agentKey + ' failed before completing.'))
    const queueKeys = [agentKey]
    const seen = new Set()
    while (queueKeys.length) {
      const current = queueKeys.shift()
      if (!current || seen.has(current)) continue
      seen.add(current)
      delete waitingMap[current]
      const currentErr =
        current === agentKey
          ? rootErr
          : Error('Dependency ' + current + ' failed because ' + agentKey + ' failed.')
      failed.set(current, currentErr)
      const pending = waiters.get(current) || []
      waiters.delete(current)
      for (const entry of pending) {
        if (entry.agentKey && !seen.has(entry.agentKey)) {
          queueKeys.push(entry.agentKey)
        }
        entry.reject(currentErr)
      }
    }
  }

  function clearAgent(agentKey, reason) {
    delete waitingMap[agentKey]
    if (reason !== undefined) {
      rejectWaiters(agentKey, reason || 'Dependency ' + agentKey + ' did not complete.')
    } else {
      failed.delete(agentKey)
    }
  }

  function resetAll() {
    for (const key of Object.keys(waitingMap)) delete waitingMap[key]
    const groups = [...waiters.values()]
    waiters.clear()
    completions.clear()
    failed.clear()
    const err = Error('Dependency queue canceled.')
    for (const pending of groups) {
      for (const entry of pending) {
        entry.reject(err)
      }
    }
  }

  function snapshotWaiting() {
    return { ...waitingMap }
  }

  function waitFor(agentKey, targetKey, signal, customTimeoutMs) {
    if (signal?.aborted) {
      return Promise.reject(Error('Stopped while waiting for ' + targetKey + '.'))
    }
    if (completions.has(targetKey)) {
      return Promise.resolve(completions.get(targetKey))
    }
    if (failed.has(targetKey)) {
      return Promise.reject(failed.get(targetKey))
    }
    if (detectCycle(waitingMap, agentKey, targetKey)) {
      return Promise.reject(
        Error('Deadlock detected: ' + agentKey + ' cannot wait on ' + targetKey + ' due to cycle.'),
      )
    }
    waitingMap[agentKey] = targetKey
    const waitLimit = resolveWaitLimit(customTimeoutMs, timeoutMs)
    return new Promise((resolve, reject) => {
      let settled = false
      let entry
      const cleanup = () => {
        if (entry?.timer !== undefined && entry?.timer !== null) {
          clearTimeout(entry.timer)
          entry.timer = null
        }
        if (waitingMap[agentKey] === targetKey) {
          delete waitingMap[agentKey]
        }
        const list = waiters.get(targetKey)
        if (list) {
          const next = list.filter((item) => item !== entry)
          if (next.length) waiters.set(targetKey, next)
          else waiters.delete(targetKey)
        }
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(Error('Stopped while waiting for ' + targetKey + '.'))
      }
      entry = {
        agentKey,
        resolve: (value) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        },
        reject: (err) => {
          if (settled) return
          settled = true
          cleanup()
          reject(err)
        },
        timer: setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          reject(Error('Timed out waiting for ' + targetKey + '.'))
        }, waitLimit),
      }
      const existing = waiters.get(targetKey) || []
      existing.push(entry)
      waiters.set(targetKey, existing)
      entry.timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  return {
    markCompleted,
    failAgent,
    clearAgent,
    resetAll,
    snapshotWaiting,
    waitFor,
    hasCompleted: (agentKey) => completions.has(agentKey),
    getOutput: (agentKey) => completions.get(agentKey) || '',
  }
}

module.exports = {
  detectCycle,
  createDependencyQueue,
}
