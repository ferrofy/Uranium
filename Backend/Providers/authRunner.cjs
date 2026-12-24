const { spawn } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')
const { stripVTControlCharacters: clean } = require('node:util')
const github = require('./github.cjs')
const { executeSilent, stopProcessTree } = require('./silentExec.cjs')
const { buildEnvironment, sanitizeWslEnv, buildInvocation, buildLoginCommand, buildTaskCommand } = require('./commands.cjs')
const {
  extractEmail,
  redactSecrets,
  formatError,
  kiroWindows,
  parseOutput,
  normalizeModels,
  parseActivity,
  isNetworkError,
  isQuotaError,
  isAuthError,
  classifyError,
} = require('./parsers.cjs')
const { extractLoginUrl, extractVerificationCode } = require('../Bridge/loginUrls.cjs')

function loadWslBridge() {
  try {
    return require('../../WSL/wslBridge.cjs')
  } catch {
    return null
  }
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function runtimeOpts(agent) {
  return {
    runtime: agent?.runtime === 'wsl' ? 'wsl' : 'windows',
    wslDistro: agent?.wslDistro || 'UraniumAgents',
  }
}

function parseJsonLoose(raw) {
  const text = clean(String(raw ?? '')).trim()
  try {
    return JSON.parse(text)
  } catch {}
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    return JSON.parse(text.slice(start, end + 1))
  }
  throw Error('Invalid JSON response.')
}

function spawnForAgent(agent, exe, args, cwd, env) {
  if (agent?.runtime === 'wsl') {
    const wsl = loadWslBridge()
    if (!wsl) throw Error('WSL bridge is unavailable.')
    return wsl.spawnInWsl({
      distro: agent.wslDistro,
      command: exe,
      args,
      cwd,
      env: sanitizeWslEnv(env),
      stdio: 'pipe',
    })
  }
  return spawn(exe, args, {
    cwd,
    env,
    windowsHide: true,
    shell: false,
    stdio: 'pipe',
  })
}

function codexAppServerRequest(agent, cliPath, env, cwd, method = 'account/rateLimits/read') {
  return new Promise((resolve) => {
    let proc
    try {
      proc = spawnForAgent(agent, cliPath, ['app-server'], cwd, env)
    } catch {
      return resolve([])
    }
    let settled = false
    let pending = ''
    const MAX_LINE_BYTES = 2 * 1024 * 1024
    const decoder = new StringDecoder('utf8')
    const timer = setTimeout(() => finish([]), 15000)
    function finish(data) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        proc.stdin.end()
      } catch {}
      try {
        proc.stdout?.destroy()
        proc.stderr?.destroy()
      } catch {}
      stopProcessTree(proc)
      resolve(data)
    }
    proc.on('error', () => finish([]))
    proc.on('close', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve([])
    })
    proc.stdin.on('error', () => {})
    proc.stdout.on('error', () => finish([]))
    proc.stderr.on('error', () => {})
    proc.stderr.on('data', () => {})
    const send = (obj) => {
      if (settled || proc.stdin.destroyed || !proc.stdin.writable) return
      try {
        proc.stdin.write(JSON.stringify(obj) + '\n')
      } catch {}
    }
    proc.stdout.on('data', (chunk) => {
      if (settled) return
      pending += decoder.write(chunk)
      if (Buffer.byteLength(pending, 'utf8') > MAX_LINE_BYTES && !pending.includes('\n')) {
        return finish([])
      }
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() || ''
      if (Buffer.byteLength(pending, 'utf8') > MAX_LINE_BYTES) {
        return finish([])
      }
      for (const line of lines) {
        if (settled || !line) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        if (obj.id === 1) {
          send({ method: 'initialized' })
          send({ id: 2, method, params: {} })
        } else if (obj.id === 2) {
          if (method === 'model/list') return finish(Array.isArray(obj.result?.data) ? obj.result.data : [])
          const limits = obj.result?.rateLimits
          return finish(
            [limits?.primary, limits?.secondary].flatMap((w) => {
              if (!w) return []
              const usedPercent = finiteNumber(w.usedPercent)
              if (usedPercent === null) return []
              const mins = finiteNumber(w.windowDurationMins)
              const rawReset = finiteNumber(w.resetsAt)
              return [
                {
                  label:
                    mins === 10080
                      ? 'Weekly'
                      : mins !== null && mins > 0
                        ? mins % 60 === 0
                          ? mins / 60 + 'h'
                          : mins + 'm'
                        : 'Usage',
                  left: Math.min(100, Math.max(0, 100 - usedPercent)),
                  reset:
                    rawReset !== null && rawReset > 0
                      ? Math.round(rawReset < 1e12 ? rawReset * 1000 : rawReset)
                      : 0,
                },
              ]
            }),
          )
        }
      }
    })
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'uranium', version: '1.0.0' } } })
  })
}

async function probeStatus(agent, cliPath, cwd) {
  if (!cliPath) return null
  if (agent.runtime === 'wsl') cwd = ''
  const env = buildEnvironment(agent)
  const opts = runtimeOpts(agent)
  if (agent.provider === 'github') {
    return github.inspect(cliPath, env, cwd, false, opts)
  }
  const argsByProvider = {
    codex: ['login', 'status'],
    agy: ['login', '--status'],
    kiro: ['whoami', '--format', 'json'],
  }
  const args = argsByProvider[agent.provider]
  if (!args) return null
  const [exe, argv] = buildInvocation(agent, cliPath, args)
  const out = await executeSilent(exe, argv, { cwd, env, timeout: 15000, includeStderr: true, ...opts })
  if (!out || /not (logged|signed) in|unauthenticated|login required/i.test(out)) return null
  if (agent.provider === 'codex') {
    return { identity: extractEmail(out) || 'Codex account' }
  }
  if (agent.provider === 'agy') {
    if (!/signed in as/i.test(out)) return null
    return { identity: extractEmail(out) || 'Google account' }
  }
  if (agent.provider === 'kiro') {
    try {
      const result = parseJsonLoose(out)
      if (result?.isAuthenticated === false || result?.loggedIn === false) return null
      const hasAny = result.account || result.email || result.accountType || result.provider
      return hasAny ? { identity: result.email || extractEmail(out) || 'Kiro account' } : null
    } catch {
      if (/not (logged|signed) in|unauthenticated|login required/i.test(out)) return null
      return out ? { identity: extractEmail(out) || 'Kiro account' } : null
    }
  }
  return null
}

async function fetchQuota(agent, cliPath, cwd) {
  if (!cliPath) return []
  if (agent.runtime === 'wsl') cwd = ''
  const env = buildEnvironment(agent)
  const opts = runtimeOpts(agent)
  if (agent.provider === 'codex') {
    try {
      const windows = await codexAppServerRequest(agent, cliPath, env, cwd, 'account/rateLimits/read')
      return Array.isArray(windows) ? windows : []
    } catch {
      return []
    }
  }
  if (agent.provider === 'github') {
    try {
      const inspected = await github.inspect(cliPath, env, cwd, false, opts)
      return Array.isArray(inspected?.windows) ? inspected.windows : []
    } catch {
      return []
    }
  }
  if (agent.provider === 'kiro') {
    try {
      const [exe, argv] = buildInvocation(agent, cliPath, ['chat', '--no-interactive', '/usage'])
      const out = await executeSilent(exe, argv, {
        cwd,
        env,
        timeout: 16000,
        ...opts,
      })
      return kiroWindows(out)
    } catch {
      return []
    }
  }
  if (agent.provider === 'agy') {
    try {
      const [exe, argv] = buildInvocation(agent, cliPath, ['usage', '--json'])
      const out = parseJsonLoose(await executeSilent(exe, argv, { cwd, env, timeout: 20000, ...opts }))
      return (out?.command?.data?.groups || []).flatMap((group) =>
        (group?.buckets || []).flatMap((bucket) => {
          const frac = finiteNumber(bucket?.remaining_fraction)
          if (frac === null) return []
          return [
            {
              label: bucket.window === 'weekly' ? 'Weekly' : String(bucket.window || 'Usage'),
              left: Math.min(100, Math.max(0, Math.floor(100 * frac))),
              reset: Date.parse(bucket.reset_time) || 0,
            },
          ]
        }),
      )
    } catch {
      return []
    }
  }
  return []
}

async function fetchModels(agent, cliPath, cwd) {
  if (!cliPath) return []
  if (agent.runtime === 'wsl') cwd = ''
  const env = buildEnvironment(agent)
  const opts = runtimeOpts(agent)
  if (agent.provider === 'codex') {
    const rows = await codexAppServerRequest(agent, cliPath, env, cwd, 'model/list')
    return normalizeModels('codex', rows).filter((item) => item.available !== false)
  }
  if (agent.provider === 'github') {
    const rows = (await github.inspect(cliPath, env, cwd, true, opts)) || []
    return normalizeModels('github', rows).filter((item) => item.available !== false)
  }
  const argsByProvider = {
    agy: ['models'],
    kiro: ['chat', '--list-models', '--format', 'json'],
  }
  const args = argsByProvider[agent.provider]
  if (!args) return []
  const [exe, argv] = buildInvocation(agent, cliPath, args)
  const raw = await executeSilent(exe, argv, { cwd, env, timeout: 20000, ...opts })
  if (agent.provider === 'kiro') {
    const info = parseJsonLoose(raw)
    return normalizeModels('kiro', info.models || info).filter((item) => item.available !== false)
  }
  const rows = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
    const pair = trimmed.match(/^([\w.:-]+)(?:\t+|\s+-\s+|\s{2,})(.+)$/)
    if (!pair) continue
    const id = pair[1].trim()
    const desc = pair[2].trim()
    if (/^(?:id|model|name)$/i.test(id) && /^(?:name|display\s*name|description|status|availability)\b/i.test(desc)) {
      continue
    }
    const statusMatch = desc.match(/^(.*?)(?:\t+|\s{2,})(locked|unavailable|disabled|gated|deprecated|pro\s+only|upgrade\s+required)$/i)
    const name = (statusMatch ? statusMatch[1] : desc).replace(/\s+\((default|current)\)$/i, '').trim()
    rows.push({
      id,
      name,
      ...(statusMatch ? { available: false } : {}),
    })
  }
  return normalizeModels(agent.provider, rows).filter((item) => item.available !== false)
}

async function runAgentTask(agent, cliPath, cwd, prompt, access, signal, onProgress) {
  const env = buildEnvironment(agent)
  const [exe, args, input] = buildTaskCommand(agent, cliPath, prompt, access)
  const onLine =
    onProgress && ['codex', 'agy', 'github'].includes(agent.provider)
      ? (line) => {
          const note = parseActivity(agent.provider, line)
          if (note) onProgress(note)
        }
      : undefined
  const out = await executeSilent(exe, args, {
    env,
    cwd,
    input,
    signal,
    onLine,
    ...runtimeOpts(agent),
  })
  return parseOutput(agent.provider, out)
}

function startInteractiveLogin(agent, cliPath, cwd, method, { onUpdate, onOpenUrl }) {
  if (agent.runtime === 'wsl') cwd = ''
  const env = buildEnvironment(agent)
  if (method === 'copy' || agent?.runtime === 'wsl') {
    env.NO_OPEN_BROWSER = '1'
    env.BROWSER = 'none'
  }
  const [exe, args] = buildLoginCommand(agent, cliPath, method)
  const proc = spawnForAgent(agent, exe, args, cwd, env)
  const state = {
    proc,
    url: '',
    code: '',
    awaitingCode: false,
    opened: false,
    canceled: false,
  }
  let combined = ''
  let stderr = ''
  let settled = false
  let urlTimer = null
  const outDecoder = new StringDecoder('utf8')
  const errDecoder = new StringDecoder('utf8')

  const done = new Promise((resolve, reject) => {
    const clearTimers = () => {
      clearTimeout(timer)
      if (urlTimer) {
        clearTimeout(urlTimer)
        urlTimer = null
      }
    }

    const destroyStreams = () => {
      try {
        proc.stdin?.end()
      } catch {}
      try {
        proc.stdout?.destroy()
        proc.stderr?.destroy()
      } catch {}
    }

    const emitUrl = (url) => {
      if (settled || state.canceled || !url || state.url === url) return
      state.url = url
      if (!state.opened && method !== 'copy') {
        state.opened = true
        try {
          if (onOpenUrl) onOpenUrl(url)
        } catch {}
      }
      try {
        if (onUpdate) onUpdate(state)
      } catch {}
    }

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      clearTimers()
      destroyStreams()
      stopProcessTree(proc)
      reject(Error('Sign-in timed out. Try again.'))
    }, 600000)

    function handleChunk(chunk, isErr) {
      if (settled || state.canceled) return
      const decoded = isErr ? errDecoder.write(chunk) : outDecoder.write(chunk)
      const text = clean(decoded)
      if (!text) return
      combined = (combined + text).slice(-16000)
      if (isErr) stderr = (stderr + text).slice(-4000)
      const url = extractLoginUrl(agent.provider, text) || extractLoginUrl(agent.provider, combined)
      if (url && state.url !== url) {
        const atChunkEnd = text.endsWith(url) || combined.endsWith(url)
        if (urlTimer) {
          clearTimeout(urlTimer)
          urlTimer = null
        }
        if (atChunkEnd) {
          urlTimer = setTimeout(() => {
            urlTimer = null
            const latest = extractLoginUrl(agent.provider, combined) || url
            emitUrl(latest)
          }, 150)
          urlTimer.unref?.()
        } else {
          emitUrl(url)
        }
      }
      const code = extractVerificationCode(combined)
      if (code && state.code !== code) {
        state.code = code
        try {
          if (onUpdate) onUpdate(state)
        } catch {}
      }
      if (/paste code|authorization code|enter code|code here|paste.*token/i.test(combined) && !state.awaitingCode) {
        state.awaitingCode = true
        try {
          if (onUpdate) onUpdate(state)
        } catch {}
      }
    }

    proc.stdout.on('data', (chunk) => handleChunk(chunk, false))
    proc.stderr.on('data', (chunk) => handleChunk(chunk, true))
    proc.stdout.on('error', () => {})
    proc.stderr.on('error', () => {})
    proc.stdin.on('error', () => {})
    proc.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimers()
      destroyStreams()
      stopProcessTree(proc)
      reject(Error(formatError(err)))
    })
    proc.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimers()
      destroyStreams()
      if (state.canceled) return reject(Error('Sign-in canceled.'))
      if (code !== 0) {
        const rawErr = stderr.trim() || combined.trim().slice(-500) || 'Sign-in did not complete.'
        return reject(Error(formatError(redactSecrets(rawErr))))
      }
      resolve()
    })
  })

  return { state, done }
}

module.exports = {
  probeStatus,
  fetchQuota,
  fetchModels,
  runAgentTask,
  startInteractiveLogin,
  isNetworkError,
  isQuotaError,
  isAuthError,
  classifyError,
}
