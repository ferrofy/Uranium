const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')
const { stripVTControlCharacters: clean } = require('node:util')
const { formatError } = require('./parsers.cjs')
const { sanitizeWslEnv } = require('./commands.cjs')

const isWin = process.platform === 'win32'
const MAX_STDOUT_CHARS = 4_000_000
const MAX_PENDING_CHARS = 1_000_000
const MAX_STDERR_CHARS = 12_000
const MAX_TIMEOUT_MS = 2_147_483_647

function isRegularFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function appendBounded(current, chunk, limit) {
  if (chunk.length >= limit) return chunk.slice(-limit)
  return (current + chunk).slice(-limit)
}

function loadWslBridge() {
  try {
    return require('../../WSL/wslBridge.cjs')
  } catch {
    return null
  }
}

function stopProcessTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const fallback = () => {
    try {
      child.kill()
    } catch {}
  }
  if (isWin) {
    let killer
    try {
      killer = spawn(
        path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true, stdio: 'ignore' },
      )
    } catch {
      fallback()
      return
    }
    killer.on('error', fallback)
    killer.on('close', (code) => {
      if (code !== 0 && child.exitCode === null && child.signalCode === null) fallback()
    })
  } else {
    fallback()
  }
}

function executeSilent(
  exePath,
  args,
  { env, cwd, input = '', timeout = 1200000, signal, onLine, runtime = 'windows', wslDistro, wslCommand, includeStderr = false } = {},
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('Stopped'))
    const targetCmd = runtime === 'wsl' ? wslCommand || exePath : exePath
    if (!targetCmd || typeof targetCmd !== 'string') {
      return reject(Error('CLI executable path is missing.'))
    }
    let proc
    try {
      if (runtime === 'wsl') {
        const wsl = loadWslBridge()
        if (!wsl) return reject(Error('WSL bridge is unavailable.'))
        proc = wsl.spawnInWsl({
          distro: wslDistro,
          command: targetCmd,
          args,
          cwd,
          env: sanitizeWslEnv(env),
          stdio: 'pipe',
        })
      } else {
        proc = spawn(targetCmd, args, {
          cwd,
          env,
          windowsHide: true,
          shell: false,
          stdio: 'pipe',
        })
      }
    } catch (err) {
      return reject(Error(formatError(err)))
    }
    let stdout = ''
    let stderr = ''
    let expired = false
    let settled = false
    let timer = null
    const cancel = () => stopProcessTree(proc)
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', cancel)
    }
    signal?.addEventListener('abort', cancel, { once: true })
    if (Number.isFinite(timeout) && timeout > 0) {
      timer = setTimeout(() => {
        expired = true
        cancel()
      }, Math.min(timeout, MAX_TIMEOUT_MS))
    }
    let pending = ''
    proc.stdout?.on('error', () => {})
    proc.stdout?.setEncoding('utf8').on('data', (chunk) => {
      stdout = appendBounded(stdout, chunk, MAX_STDOUT_CHARS)
      if (!onLine) return
      const parts = (pending + chunk).split('\n')
      pending = parts.pop().slice(-MAX_PENDING_CHARS)
      for (const line of parts) {
        try {
          onLine(line)
        } catch {}
      }
    })
    proc.stderr?.on('error', () => {})
    proc.stderr?.setEncoding('utf8').on('data', (chunk) => {
      stderr = appendBounded(stderr, chunk, MAX_STDERR_CHARS)
    })
    proc.stdin?.on('error', () => {})
    proc.on('error', (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err)
    })
    proc.on('close', (code) => {
      if (settled) return
      settled = true
      cleanup()
      if (signal?.aborted || expired) {
        return reject(Error(expired ? 'Provider timed out. Try again.' : 'Stopped'))
      }
      if (pending && onLine) {
        try {
          onLine(pending)
        } catch {}
      }
      if (code !== 0) {
        return reject(
          Error(
            formatError(stderr.trim() || stdout.trim() || 'Provider exited with code ' + (code ?? 'unknown')),
          ),
        )
      }
      resolve(clean((includeStderr ? stdout + '\n' + stderr : stdout).trim()))
    })
    try {
      if (input) proc.stdin?.end(input)
      else proc.stdin?.end()
    } catch {}
  })
}

function executeInWsl(command, args, options = {}) {
  return executeSilent(command, args, {
    ...options,
    runtime: 'wsl',
    wslCommand: command,
  })
}

function callNativeRunner(silentRunnerExe, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    if (!isWin || !isRegularFile(silentRunnerExe)) {
      return reject(Error('silent_runner.exe unavailable'))
    }
    if (!Array.isArray(args)) {
      return reject(Error('Invalid runner arguments'))
    }
    const safeTimeout = Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, MAX_TIMEOUT_MS) : 8000
    execFile(
      silentRunnerExe,
      args,
      { windowsHide: true, timeout: safeTimeout, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) return reject(err)
        try {
          resolve(JSON.parse(String(stdout || '').trim()))
        } catch (parseErr) {
          reject(parseErr)
        }
      },
    )
  })
}

async function protectFileWithNative(silentRunnerExe, filePath, locked) {
  if (!filePath || typeof filePath !== 'string') return false
  if (isWin && isRegularFile(silentRunnerExe)) {
    const action = locked ? 'lock' : 'unlock'
    try {
      const res = await callNativeRunner(silentRunnerExe, ['protect', action, filePath], 5000)
      if (res?.ok) return true
    } catch {}
  }
  try {
    if (!fs.lstatSync(filePath).isFile()) return false
    fs.chmodSync(filePath, locked ? 0o400 : 0o600)
    return true
  } catch {
    return false
  }
}

async function probeWithNative(silentRunnerExe, target, extraDirs = [], skips = []) {
  if (!target || typeof target !== 'string' || target.startsWith('-')) return null
  if (isWin && isRegularFile(silentRunnerExe)) {
    const args = ['probe', target]
    if (Array.isArray(extraDirs)) {
      for (const dir of extraDirs.filter((d) => typeof d === 'string' && d).slice(0, 64)) {
        args.push('--dir', dir)
      }
    }
    if (Array.isArray(skips)) {
      for (const skip of skips.filter((s) => typeof s === 'string' && s).slice(0, 32)) {
        args.push('--skip', skip)
      }
    }
    try {
      const res = await callNativeRunner(silentRunnerExe, args, 4000)
      if (res && typeof res.found === 'boolean') {
        return res.found && typeof res.path === 'string' && res.path ? res.path : null
      }
    } catch {}
  }
  return null
}

module.exports = {
  stopProcessTree,
  executeSilent,
  executeInWsl,
  callNativeRunner,
  protectFileWithNative,
  probeWithNative,
}
