const { spawn } = require('node:child_process')
const { formatError } = require('./parsers.cjs')
const { sanitizeWslEnv } = require('./commands.cjs')
const { stopProcessTree } = require('./silentExec.cjs')

const MAX_FRAME_BYTES = 2_000_000
const MAX_HEADER_BYTES = 16_384
const MAX_INPUT_BYTES = 4_000_000
const MAX_STDERR_CHARS = 4000
const CONTENT_LENGTH_RE = /(?:^|\r?\n)content-length:[ \t]*(\d+)[ \t]*(?=\r?\n|$)/gi

function parseContentLength(headerText) {
  const matches = [...headerText.matchAll(CONTENT_LENGTH_RE)]
  if (!matches.length) return 0
  const size = Number(matches[0][1])
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_FRAME_BYTES) return 0
  for (let i = 1; i < matches.length; i += 1) {
    if (Number(matches[i][1]) !== size) return 0
  }
  return size
}

function loadWslBridge() {
  try {
    return require('../../WSL/wslBridge.cjs')
  } catch {
    return null
  }
}

function windows(result) {
  const quotas = result?.quotaSnapshots || {}
  return Object.entries(quotas).flatMap(([type, q]) => {
    if (
      !q ||
      type === 'completions' ||
      q.isUnlimitedEntitlement ||
      (q.hasQuota === false && !(q.entitlementRequests > 0 && q.remainingPercentage === 0)) ||
      q.entitlementRequests === 0 ||
      !Number.isFinite(q.remainingPercentage)
    ) {
      return []
    }
    return [
      {
        label: type === 'premium_interactions' ? 'Premium' : type === 'chat' ? 'Monthly' : type,
        left: Math.max(0, Math.min(100, Math.floor(q.remainingPercentage))),
        reset: Date.parse(q.resetDate) || 0,
      },
    ]
  })
}

function spawnGithub(cliPath, env, cwd, options = {}) {
  const args = ['--headless', '--no-auto-update', '--stdio']
  if (options?.runtime === 'wsl') {
    const wsl = loadWslBridge()
    if (!wsl) throw Error('WSL bridge is unavailable.')
    return wsl.spawnInWsl({
      distro: options.wslDistro,
      command: cliPath || 'copilot',
      args,
      cwd,
      env: sanitizeWslEnv(env),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  }
  if (!cliPath) throw Error('GitHub Copilot CLI is not installed.')
  return spawn(cliPath, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

function findHeaderEnd(buffer) {
  const crlf = buffer.indexOf('\r\n\r\n')
  const lf = buffer.indexOf('\n\n')
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return { index: crlf, length: 4 }
  if (lf >= 0) return { index: lf, length: 2 }
  return null
}

function inspect(cliPath, env, cwd, includeModels = false, options = {}) {
  return new Promise((resolve, reject) => {
    let cli
    try {
      cli = spawnGithub(cliPath, env, cwd, options)
    } catch (err) {
      return reject(err)
    }
    const timeout = setTimeout(() => finish(null, Error('GitHub Copilot status timed out.')), 18000)
    let input = Buffer.alloc(0)
    let stderr = ''
    let account = null
    let done = false

    function finish(result, error) {
      if (done) return
      done = true
      clearTimeout(timeout)
      try {
        cli.stdin?.end()
      } catch {}
      stopProcessTree(cli)
      try {
        cli.stdout?.destroy()
      } catch {}
      try {
        cli.stderr?.destroy()
      } catch {}
      if (error && account && !includeModels) resolve(account)
      else if (error) reject(error)
      else resolve(result)
    }

    function send(id, method) {
      const body = JSON.stringify({ jsonrpc: '2.0', method, id, params: {} })
      const frame = 'Content-Length: ' + Buffer.byteLength(body, 'utf8') + '\r\n\r\n' + body
      try {
        if (!cli.stdin || !cli.stdin.writable || cli.stdin.destroyed) {
          finish(null, Error('GitHub Copilot stdin is unavailable.'))
          return
        }
        cli.stdin.write(frame, 'utf8')
      } catch (err) {
        finish(null, Error(formatError(err)))
      }
    }

    cli.on('error', (err) => finish(null, Error(formatError(err))))
    cli.on('close', () => {
      if (done) return
      const msg = stderr.trim() ? formatError(stderr.trim()) : 'GitHub Copilot exited during status check.'
      finish(null, Error(msg))
    })
    cli.stdin?.on('error', (err) => finish(null, Error(formatError(err))))
    cli.stdout?.on('error', (err) => finish(null, Error(formatError(err))))
    cli.stderr?.on('error', () => {})
    cli.stderr?.setEncoding('utf8').on('data', (chunk) => {
      stderr =
        chunk.length >= MAX_STDERR_CHARS
          ? chunk.slice(-MAX_STDERR_CHARS)
          : (stderr + chunk).slice(-MAX_STDERR_CHARS)
    })
    cli.stdout?.on('data', (chunk) => {
      if (done) return
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      input = input.length ? Buffer.concat([input, piece]) : piece
      while (!done) {
        const headerInfo = findHeaderEnd(input)
        if (!headerInfo) {
          if (input.length > MAX_HEADER_BYTES) {
            finish(null, Error('GitHub Copilot response header exceeded size limit.'))
          }
          return
        }
        const bodyStart = headerInfo.index + headerInfo.length
        if (headerInfo.index > MAX_HEADER_BYTES) {
          input = input.subarray(bodyStart)
          if (!input.length) input = Buffer.alloc(0)
          continue
        }
        const headerText = input.subarray(0, headerInfo.index).toString('utf8')
        const size = parseContentLength(headerText)
        if (!size) {
          input = input.subarray(bodyStart)
          if (!input.length) input = Buffer.alloc(0)
          continue
        }
        if (input.length < bodyStart + size) {
          if (input.length > MAX_INPUT_BYTES) {
            finish(null, Error('GitHub Copilot response exceeded size limit.'))
          }
          return
        }
        const rawBody = input.subarray(bodyStart, bodyStart + size).toString('utf8')
        input = input.subarray(bodyStart + size)
        if (!input.length) input = Buffer.alloc(0)
        let message
        try {
          message = JSON.parse(rawBody)
        } catch {
          continue
        }
        if (!message || typeof message !== 'object') continue
        if (message.id === 1 && !account) {
          if (message.error) {
            const errMsg =
              typeof message.error === 'string'
                ? message.error
                : message.error.message || 'Unable to check GitHub login.'
            return finish(null, Error(formatError(errMsg)))
          }
          if (!message.result?.isAuthenticated) return finish(null)
          account = { identity: message.result.login || 'GitHub Copilot', windows: [] }
          send(2, includeModels ? 'models.list' : 'account.getQuota')
        } else if (message.id === 2 && account) {
          if (message.error) {
            return finish(includeModels ? [] : { ...account, windows: [] })
          }
          finish(
            includeModels
              ? Array.isArray(message.result?.models)
                ? message.result.models
                : []
              : { ...account, windows: windows(message.result) },
          )
        }
      }
    })
    send(1, 'auth.getStatus')
  })
}

module.exports = { inspect, windows }
