const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { PROVIDERS } = require('./catalog.cjs')

const isWin = process.platform === 'win32'
const localApp = () => process.env.LOCALAPPDATA || (isWin ? path.join(os.homedir(), 'AppData', 'Local') : os.homedir())
const appData = () => process.env.APPDATA || (isWin ? path.join(os.homedir(), 'AppData', 'Roaming') : os.homedir())
const programsDir = () => path.join(localApp(), 'Programs')

function loadWslBridge() {
  try {
    return require('../../WSL/wslBridge.cjs')
  } catch {
    return null
  }
}

function exeName(name) {
  return name + (isWin ? '.exe' : '')
}

function isBlockedShim(entry) {
  const low = String(entry || '').trim().replace(/^"+|"+$/g, '').replace(/\\/g, '/').toLowerCase()
  return low.includes('copilot-shim') || low.includes('.codex/plugins')
}

function hasDesktopApp(info) {
  if (!info?.desktopRelative) return false
  try {
    return fs.statSync(path.join(programsDir(), info.desktopRelative)).isFile()
  } catch {
    return false
  }
}

function candidateDirs(cmdName) {
  const home = os.homedir()
  const dirs = [
    path.join(home, '.local', 'bin'),
    path.join(localApp(), 'agy', 'bin'),
    path.join(localApp(), 'Microsoft', 'WinGet', 'Links'),
    path.join(programsDir(), 'Kiro CLI', 'bin'),
    path.join(localApp(), 'GitHubCopilotCLI'),
    path.join(localApp(), 'Kiro-Cli'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Kiro-Cli'),
    path.join(home, '.kiro', 'bin'),
    ...(process.env.PATH || process.env.Path || '')
      .split(path.delimiter)
      .map((entry) => entry.trim().replace(/^"+|"+$/g, ''))
      .filter((entry) => entry && path.isAbsolute(entry) && !isBlockedShim(entry)),
  ]
  if (isWin) {
    const wingetRoot = path.join(localApp(), 'Microsoft', 'WinGet', 'Packages')
    if (fs.existsSync(wingetRoot)) {
      const pkgId = PROVIDERS.find((item) => item.cmd === cmdName)?.pkg
      if (pkgId) {
        const prefix = pkgId.toLowerCase() + '_'
        try {
          for (const entry of fs.readdirSync(wingetRoot)) {
            if (entry.toLowerCase().startsWith(prefix)) dirs.push(path.join(wingetRoot, entry))
          }
        } catch {}
      }
    }
    if (cmdName === 'codex') {
      dirs.unshift(
        path.join(
          appData(),
          'npm',
          'node_modules',
          '@openai',
          'codex',
          'node_modules',
          '@openai',
          'codex-win32-x64',
          'vendor',
          'x86_64-pc-windows-msvc',
          'bin',
        ),
      )
    }
  }
  const seen = new Set()
  const unique = []
  for (const dir of dirs) {
    if (!dir) continue
    const normalized = path.normalize(dir)
    const key = isWin ? normalized.toLowerCase() : normalized
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(dir)
  }
  return unique
}

function findExecutable(cmdName) {
  if (!cmdName || typeof cmdName !== 'string') return null
  const cleanCmd = cmdName.trim()
  if (!cleanCmd || /[\\/]/.test(cleanCmd)) return null
  const dirs = candidateDirs(cleanCmd)
  for (const dir of dirs) {
    const resolved = path.resolve(path.join(dir, exeName(cleanCmd)))
    try {
      if (isBlockedShim(resolved) || !fs.statSync(resolved).isFile()) continue
      try {
        if (isBlockedShim(fs.realpathSync(resolved))) continue
      } catch {}
      if (!isWin) fs.accessSync(resolved, fs.constants.X_OK)
      return resolved
    } catch {}
  }
  return null
}

async function findWslExecutable(cmdName, distro, timeoutMs = 8000) {
  if (!cmdName || typeof cmdName !== 'string' || !cmdName.trim()) {
    return { installed: false, path: null, isWindowsInterop: false, nativeLinux: false, error: 'Missing command' }
  }
  const wsl = loadWslBridge()
  if (!wsl) {
    return { installed: false, path: null, isWindowsInterop: false, nativeLinux: false, error: 'WSL bridge unavailable' }
  }
  const targetDistro = wsl.normalizeDistro ? wsl.normalizeDistro(distro) : distro || 'UraniumAgents'
  try {
    const check = await wsl.checkCliInWsl(cmdName.trim(), targetDistro, timeoutMs)
    const foundPath = typeof check?.path === 'string' ? check.path.trim() : ''
    if (!check?.installed || !foundPath || check.isWindowsInterop || !check.nativeLinux) {
      return {
        installed: false,
        path: null,
        isWindowsInterop: Boolean(check?.isWindowsInterop),
        nativeLinux: false,
        error: check?.error || '',
      }
    }
    if (isBlockedShim(foundPath)) {
      return {
        installed: false,
        path: null,
        isWindowsInterop: false,
        nativeLinux: false,
        error: 'Blocked shim path ignored.',
      }
    }
    return {
      installed: true,
      path: foundPath,
      isWindowsInterop: Boolean(check.isWindowsInterop),
      nativeLinux: Boolean(check.nativeLinux),
      error: check.error || '',
    }
  } catch (err) {
    return {
      installed: false,
      path: null,
      isWindowsInterop: false,
      nativeLinux: false,
      error: err?.message || 'WSL check failed',
    }
  }
}

function scanSystem() {
  return PROVIDERS.map((info) => {
    const cliPath = findExecutable(info.cmd)
    const desktop = hasDesktopApp(info)
    return {
      provider: info.provider,
      name: info.name,
      color: info.color,
      authMethod: info.authMethod,
      runtime: 'windows',
      installed: Boolean(cliPath || desktop),
      cliInstalled: Boolean(cliPath),
      path: cliPath,
      desktop,
      downloadUrl: info.downloadUrl,
    }
  })
}

async function scanWsl(distro) {
  const wsl = loadWslBridge()
  const targetDistro = wsl?.normalizeDistro ? wsl.normalizeDistro(distro) : distro || 'UraniumAgents'
  if (wsl && typeof wsl.isDistroReady === 'function') {
    const ready = await wsl.isDistroReady(targetDistro, { timeoutMs: 5000 })
    if (!ready?.ready) {
      return PROVIDERS.map((info) => ({
        provider: info.provider,
        name: info.name,
        color: info.color,
        authMethod: info.authMethod,
        runtime: 'wsl',
        wslDistro: targetDistro,
        installed: false,
        cliInstalled: false,
        path: null,
        isWindowsInterop: false,
        nativeLinux: false,
        error: ready?.error || 'WSL distro unavailable.',
        desktop: false,
        downloadUrl: info.downloadUrl,
      }))
    }
  }
  const results = await Promise.all(
    PROVIDERS.map(async (info) => {
      const check = await findWslExecutable(info.cmd, targetDistro)
      return {
        provider: info.provider,
        name: info.name,
        color: info.color,
        authMethod: info.authMethod,
        runtime: 'wsl',
        wslDistro: targetDistro,
        installed: Boolean(check?.installed),
        cliInstalled: Boolean(check?.installed),
        path: check?.path || null,
        isWindowsInterop: Boolean(check?.isWindowsInterop),
        nativeLinux: Boolean(check?.nativeLinux),
        error: check?.error || '',
        desktop: false,
        downloadUrl: info.downloadUrl,
      }
    }),
  )
  return results
}

async function scanAgentRuntime(agent) {
  const info = PROVIDERS.find((item) => item.provider === agent?.provider)
  if (!info) return null
  if (agent?.runtime === 'wsl') {
    const wsl = loadWslBridge()
    const targetDistro = wsl?.normalizeDistro ? wsl.normalizeDistro(agent.wslDistro) : agent.wslDistro || 'UraniumAgents'
    const check = await findWslExecutable(info.cmd, targetDistro)
    return {
      provider: info.provider,
      runtime: 'wsl',
      wslDistro: targetDistro,
      installed: Boolean(check?.installed),
      cliInstalled: Boolean(check?.installed),
      path: check?.path || null,
      isWindowsInterop: Boolean(check?.isWindowsInterop),
      nativeLinux: Boolean(check?.nativeLinux),
      error: check?.error || '',
    }
  }
  const cliPath = findExecutable(info.cmd)
  const desktop = hasDesktopApp(info)
  return {
    provider: info.provider,
    runtime: 'windows',
    wslDistro: '',
    installed: Boolean(cliPath || desktop),
    cliInstalled: Boolean(cliPath),
    path: cliPath,
    desktop,
  }
}

module.exports = {
  findExecutable,
  findWslExecutable,
  candidateDirs,
  scanSystem,
  scanWsl,
  scanAgentRuntime,
}
