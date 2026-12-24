const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFile } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')
const { stripVTControlCharacters } = require('node:util')

const DEFAULT_WSL_DISTRO = 'UraniumAgents'
const DISTRO_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const WSL_USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/
const CLI_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const CTRL_RE = /[\x00-\x1f\x7f]/
const MAX_STDOUT_CHARS = 4000000
const MAX_STDERR_CHARS = 1000000
const SAFE_WSL_ENV_KEYS = new Set(['NO_COLOR', 'NO_OPEN_BROWSER', 'COPILOT_NO_AUTO_UPDATE'])

const SECRET_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[A-Za-z0-9_-]{20,}\b/g,
  /\bya29\.[A-Za-z0-9._-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /([?&](?:token|code|key|secret|api_key|access_token)=)[^&\s"'<>]+/gi,
  /((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)\s*[:=]\s*["']?)[^\s"',;}\]]{6,}/gi,
]

const PROVIDER_LOGIN_COMMANDS = {
  agy: { command: 'agy', args: ['login', '--no-browser'] },
  antigravity: { command: 'agy', args: ['login', '--no-browser'] },
  codex: { command: 'codex', args: ['login', '--device-auth'] },
  kiro: { command: 'kiro-cli', args: ['login', '--use-device-flow'] },
  github: { command: 'copilot', args: ['login', '--device-code'] },
  github_copilot: { command: 'copilot', args: ['login', '--device-code'] },
}

function redactSecrets(text) {
  let out = String(text ?? '')
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0
    out = out.replace(re, (match, prefix) => (prefix ? prefix + '[REDACTED]' : '[REDACTED]'))
  }
  return out
}

function resolveSystem32Exe(exeName) {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exeName)
}

function resolveWslExe() {
  const sys32 = resolveSystem32Exe('wsl.exe')
  if (fs.existsSync(sys32)) return sys32
  const pf = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WSL', 'wsl.exe')
  if (fs.existsSync(pf)) return pf
  return sys32
}

const managedDistros = new Map()
let alreadyRunning = new Set()
let paused = false
let stopping = null

async function observeWslStartup() {
  const result = await runProbe(resolveWslExe(), ['--list', '--running', '--quiet'], {
    timeout: 5000, windowsHide: true, env: buildWslHostEnv(),
  })
  alreadyRunning = result.status === 0
    ? new Set(decodeWslOutput(result.stdout).split(/\r?\n/).map(name => name.trim().toLowerCase()).filter(Boolean))
    : null
}

function trackDistro(distro) {
  if (paused) throw Error('WSL is stopped. Choose Start WSL to reconnect.')
  if (!isValidDistroName(distro)) throw Error('Invalid WSL distro name.')
  const key = distro.toLowerCase()
  if (key === DEFAULT_WSL_DISTRO.toLowerCase() || (alreadyRunning && !alreadyRunning.has(key))) {
    managedDistros.set(key, distro)
  }
}

function stopWsl({ all = false } = {}) {
  if (stopping) return stopping
  paused = true
  const commands = all ? [['--shutdown']] : [...managedDistros.values()].map(name => ['--terminate', name])
  stopping = Promise.all(commands.map(async args => {
    const result = await runProbe(resolveWslExe(), args, {
      timeout: 12000, windowsHide: true, env: buildWslHostEnv(),
    })
    if (result.status !== 0) {
      throw Error(formatWslError(result.error || decodeWslOutput(result.stderr) || 'WSL could not stop.'))
    }
    if (all) {
      alreadyRunning = new Set()
      managedDistros.clear()
    } else managedDistros.delete(args[1].toLowerCase())
  })).finally(() => { stopping = null })
  return stopping
}

async function resumeWsl() {
  if (stopping) await stopping
  if (paused) await observeWslStartup()
  paused = false
}

function runProbe(exe, args, { timeout, env, windowsHide }) {
  if (args[0] === '-d') trackDistro(args[1])

  return new Promise((resolve) => {
    execFile(exe, args, { timeout, env, windowsHide, encoding: 'buffer' }, (error, stdout, stderr) => {
      const status = error ? (typeof error.code === 'number' ? error.code : -1) : 0
      resolve({ stdout, stderr, status, error: status === -1 ? error : null })
    })
  })
}

function resolvePowerShellExe() {
  return path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
}

function filterSafeWslEnv(env = {}) {
  const out = {}
  for (const [key, value] of Object.entries(env || {})) {
    if (!ENV_KEY_RE.test(key) || value === undefined || value === null) continue
    const strVal = String(value)
    if (CTRL_RE.test(strVal)) continue
    if (SAFE_WSL_ENV_KEYS.has(key)) {
      out[key] = strVal
    } else if (key === 'BROWSER' && strVal === 'none') {
      out[key] = strVal
    }
  }
  return out
}

function buildWslHostEnv(extraEnv = {}) {
  const safeExtra = filterSafeWslEnv(extraEnv)
  const hostEnv = { ...process.env }
  for (const key of Object.keys(hostEnv)) {
    if (/^(WSLENV|WSL_UTF8|ELECTRON_RUN_AS_NODE)$/i.test(key) || Object.hasOwn(safeExtra, key.toUpperCase())) {
      delete hostEnv[key]
    }
  }
  Object.assign(hostEnv, { WSL_UTF8: '1' }, safeExtra)
  const keys = Object.keys(safeExtra)
  if (keys.length) {
    hostEnv.WSLENV = keys.join(':')
  } else {
    delete hostEnv.WSLENV
  }
  return hostEnv
}

function isValidDistroName(name) {
  return typeof name === 'string' && DISTRO_RE.test(name)
}

function isValidWslUser(user) {
  return typeof user === 'string' && WSL_USER_RE.test(user) && user !== 'root'
}

function normalizeDistro(distro, fallback = DEFAULT_WSL_DISTRO) {
  const cleaned = String(distro ?? '').trim()
  if (isValidDistroName(cleaned)) return cleaned
  return isValidDistroName(fallback) ? fallback : DEFAULT_WSL_DISTRO
}

function isUtf16LeBuffer(raw) {
  if (raw.length < 2) return false
  if (raw[0] === 0xff && raw[1] === 0xfe) return true
  if (raw.length % 2 !== 0) return false
  const pairs = raw.length / 2
  let oddNulls = 0
  let evenNulls = 0
  let hasCrLf = false
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i] === 0) evenNulls += 1
    if (raw[i + 1] === 0) oddNulls += 1
    if (
      i + 3 < raw.length &&
      raw[i] === 0x0d &&
      raw[i + 1] === 0 &&
      raw[i + 2] === 0x0a &&
      raw[i + 3] === 0
    ) {
      hasCrLf = true
    }
  }
  if (oddNulls > 0 && oddNulls >= evenNulls * 2 && oddNulls >= Math.max(1, Math.floor(pairs / 2))) {
    return true
  }
  return hasCrLf && evenNulls === 0
}

function isValidUtf8(raw) {
  if (typeof Buffer.isUtf8 === 'function') return Buffer.isUtf8(raw)
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(raw)
    return true
  } catch {
    return false
  }
}

function decodeAnsiFallback(raw) {
  try {
    return new TextDecoder('windows-1252').decode(raw)
  } catch {
    return raw.toString('latin1')
  }
}

function decodeWslOutput(buffer) {
  if (!buffer || !buffer.length) return ''
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  const text = isUtf16LeBuffer(raw)
    ? raw.toString('utf16le')
    : isValidUtf8(raw)
      ? raw.toString('utf8')
      : decodeAnsiFallback(raw)
  return text.replace(/^\uFEFF/, '').replace(/\u0000/g, '')
}

function createWslStreamDecoder() {
  let pending = Buffer.alloc(0)
  let decoder = null
  let strippedBom = false
  const cleanChunk = (text) => {
    let out = text.replace(/\u0000/g, '')
    if (!strippedBom && out.length) {
      out = out.replace(/^\uFEFF/, '')
      strippedBom = true
    }
    return out
  }
  return {
    write(chunk) {
      const raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (!raw.length) return ''
      if (!decoder) {
        pending = pending.length ? Buffer.concat([pending, raw]) : raw
        if (pending.length < 2) return ''
        decoder = new StringDecoder(isUtf16LeBuffer(pending) ? 'utf16le' : 'utf8')
        const buf = pending
        pending = Buffer.alloc(0)
        return cleanChunk(decoder.write(buf))
      }
      return cleanChunk(decoder.write(raw))
    },
    end() {
      if (!decoder) {
        if (!pending.length) return ''
        const out = cleanChunk(decodeWslOutput(pending))
        pending = Buffer.alloc(0)
        return out
      }
      return cleanChunk(decoder.end())
    },
  }
}

function normalizeDriveSegments(rawRest) {
  const parts = []
  for (const seg of rawRest.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length) parts.pop()
      continue
    }
    parts.push(seg)
  }
  return parts
}

function toWslPath(winPath) {
  const raw = String(winPath ?? '').trim()
  if (!raw) return ''
  if (raw.includes('\0')) {
    throw Error('Invalid path containing NUL byte.')
  }
  if (/^\\\\\?\\UNC\\/i.test(raw) || /^\/\/\?\/UNC\//i.test(raw)) {
    throw Error('UNC paths are not supported for WSL translation.')
  }
  const extDrive = raw.match(/^\\\\\?\\([a-zA-Z]:[\\/].*)$/)
  const target = extDrive ? extDrive[1] : raw
  if (/^\\\\/.test(target) || /^\/\//.test(target)) {
    throw Error('UNC paths are not supported for WSL translation.')
  }
  if (/^\/(?!\/)/.test(target)) {
    const norm = path.posix.normalize(target.replace(/\/+/g, '/'))
    return norm === '/' ? '/' : norm.replace(/\/+$/, '')
  }
  if (/^[a-zA-Z]:[^\\/]/.test(target)) {
    throw Error('Drive-relative paths are not supported for WSL translation.')
  }
  const driveMatch = target.match(/^([a-zA-Z]):(?:[\\/](.*))?$/)
  if (driveMatch) {
    const drive = driveMatch[1].toLowerCase()
    const parts = normalizeDriveSegments((driveMatch[2] || '').replace(/\\/g, '/'))
    return parts.length ? '/mnt/' + drive + '/' + parts.join('/') : '/mnt/' + drive
  }
  const norm = path.posix.normalize(target.replace(/\\/g, '/').replace(/\/+/g, '/'))
  return norm === '/' ? '/' : norm.replace(/\/+$/, '')
}

function toWindowsPath(wslPath) {
  const raw = String(wslPath ?? '').trim()
  if (!raw) return ''
  if (raw.includes('\0')) {
    throw Error('Invalid path containing NUL byte.')
  }
  const driveMatch = raw.match(/^([a-zA-Z]):(?:([\\/])(.*))?$/)
  if (driveMatch) {
    const drive = driveMatch[1].toUpperCase()
    if (!driveMatch[2]) return drive + ':'
    const parts = normalizeDriveSegments((driveMatch[3] || '').replace(/\\/g, '/'))
    return parts.length ? drive + ':\\' + parts.join('\\') : drive + ':\\'
  }
  if (/^\/(?!\/)/.test(raw)) {
    const normalized = path.posix.normalize(raw.replace(/\/+/g, '/'))
    const match = normalized.match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/)
    if (match) {
      const drive = match[1].toUpperCase()
      const rest = (match[2] || '').replace(/\//g, '\\').replace(/\\+$/, '')
      return rest ? drive + ':\\' + rest : drive + ':\\'
    }
    return normalized
  }
  return raw
}

function formatWslError(err, distro = DEFAULT_WSL_DISTRO) {
  const target = normalizeDistro(distro)
  const code = String(err?.code || '')
  const msg = redactSecrets(String(err?.message || err || '')).trim()
  if (process.platform !== 'win32') return 'WSL is only available on Windows.'
  if (code === 'ENOENT' || /ENOENT/i.test(msg)) return 'WSL is not installed.'
  if (code === 'ETIMEDOUT' || /ETIMEDOUT|timeout|timed out/i.test(msg)) {
    return 'WSL distro ' + target + ' timed out.'
  }
  if (/not found|no distribution|does not exist/i.test(msg)) {
    return 'WSL distro ' + target + ' not found.'
  }
  if (/0x80370102|virtualization/i.test(msg)) {
    return 'Enable virtualization to run WSL distro ' + target + '.'
  }
  return msg.slice(0, 400) || 'WSL distro ' + target + ' is unavailable.'
}

function parseDistroList(text) {
  const lines = stripVTControlCharacters(String(text ?? ''))
    .split(/\r?\n/)
    .map((line) => line.replace(/\r/g, ''))
    .filter((line) => line.trim())
  const distros = []
  for (const line of lines) {
    if (/^\*?\s*NAME\s+STATE\s+VERSION\s*$/i.test(line.trim())) continue
    const match = line.match(/^\s*(\*)?\s*(.+?)\s{2,}(.+?)\s+(\d+)\s*$/i)
    if (!match) continue
    distros.push({
      name: match[2].trim(),
      state: match[3].trim(),
      version: Number(match[4]),
      isDefault: Boolean(match[1]),
    })
  }
  return distros
}

async function listDistros(timeoutMs = 8000) {
  if (process.platform !== 'win32') {
    return { ok: false, distros: [], error: 'WSL is only available on Windows.' }
  }
  try {
    const res = await runProbe(resolveWslExe(), ['-l', '-v'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      env: buildWslHostEnv(),
    })
    if (res.error) {
      return { ok: false, distros: [], error: formatWslError(res.error) }
    }
    const stdout = decodeWslOutput(res.stdout)
    const stderr = decodeWslOutput(res.stderr)
    if (res.status !== 0) {
      return {
        ok: false,
        distros: [],
        error: formatWslError(stderr || stdout || 'Failed to list WSL distros.'),
      }
    }
    return { ok: true, distros: parseDistroList(stdout), error: '' }
  } catch (err) {
    return { ok: false, distros: [], error: formatWslError(err) }
  }
}

async function isWslAvailable(timeoutMs = 8000) {
  return (await listDistros(timeoutMs)).ok
}

async function isDistroReady(distro = DEFAULT_WSL_DISTRO, options = {}) {
  const target = normalizeDistro(distro)
  const listed = await listDistros(options.timeoutMs || 8000)
  if (!listed.ok) {
    return {
      available: false,
      distro: target,
      distroExists: false,
      ready: false,
      state: '',
      version: 0,
      error: listed.error,
    }
  }
  const found = listed.distros.find((item) => item.name.toLowerCase() === target.toLowerCase())
  if (!found) {
    return {
      available: true,
      distro: target,
      distroExists: false,
      ready: false,
      state: '',
      version: 0,
      error: 'WSL distro ' + target + ' not found.',
    }
  }
  if (!isValidDistroName(found.name)) {
    return {
      available: true,
      distro: target,
      distroExists: true,
      ready: false,
      state: found.state,
      version: found.version,
      error: 'Invalid WSL distro name.',
    }
  }
  if (options.probe) {
    try {
      const probe = await runProbe(resolveWslExe(), ['-d', found.name, '--cd', '/', '--exec', '/bin/true'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: options.timeoutMs || 10000,
        env: buildWslHostEnv(),
      })
      if (probe.error || probe.status !== 0) {
        const stderr = decodeWslOutput(probe.stderr)
        return {
          available: true,
          distro: found.name,
          distroExists: true,
          ready: false,
          state: found.state,
          version: found.version,
          error: formatWslError(probe.error || stderr || 'Probe failed.', found.name),
        }
      }
    } catch (err) {
      return {
        available: true,
        distro: found.name,
        distroExists: true,
        ready: false,
        state: found.state,
        version: found.version,
        error: formatWslError(err, found.name),
      }
    }
  }
  return {
    available: true,
    distro: found.name,
    distroExists: true,
    ready: true,
    state: found.state,
    version: found.version,
    error: '',
  }
}

function isInteropPath(foundPath, realPath = '') {
  const f = String(foundPath || '')
  const r = String(realPath || f)
  return (
    /^\/mnt\/[a-zA-Z](?:\/|$)/i.test(f) ||
    /^\/mnt\/[a-zA-Z](?:\/|$)/i.test(r) ||
    /^[a-z]:[\\/]/i.test(f) ||
    /^[a-z]:[\\/]/i.test(r) ||
    /\.(?:exe|cmd|bat|ps1)$/i.test(f) ||
    /\.(?:exe|cmd|bat|ps1)$/i.test(r)
  )
}

async function checkCliInWsl(cliName, distro = DEFAULT_WSL_DISTRO, timeoutMs = 10000) {
  const target = normalizeDistro(distro)
  const cleanCli = String(cliName ?? '').trim()
  if (!cleanCli || !CLI_NAME_RE.test(cleanCli)) {
    return {
      installed: false,
      path: '',
      isWindowsInterop: false,
      nativeLinux: false,
      error: 'Invalid CLI name.',
    }
  }
  if (process.platform !== 'win32') {
    return {
      installed: false,
      path: '',
      isWindowsInterop: false,
      nativeLinux: false,
      error: 'WSL is only available on Windows.',
    }
  }
  try {
    const script =
      'PATH="$HOME/.local/bin:$HOME/.agy/bin:$HOME/.kiro/bin:$HOME/.npm-global/bin:$HOME/bin:/usr/local/bin:/usr/bin:/bin:$PATH"; ' +
      'FOUND=$(command -v -- "$1" 2>/dev/null) || exit 1; ' +
      'case "$FOUND" in /*) ;; *) exit 1 ;; esac; ' +
      '[ -f "$FOUND" ] && [ -x "$FOUND" ] || exit 1; ' +
      'REAL=$(readlink -f -- "$FOUND") || exit 1; ' +
      'printf "%s\\n%s\\n" "$FOUND" "$REAL"'
    const res = await runProbe(
      resolveWslExe(),
      ['-d', target, '--cd', '/', '--exec', '/bin/sh', '-c', script, '--', cleanCli],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
        env: buildWslHostEnv(),
      },
    )
    if (res.error) {
      return {
        installed: false,
        path: '',
        isWindowsInterop: false,
        nativeLinux: false,
        error: formatWslError(res.error, target),
      }
    }
    const lines = stripVTControlCharacters(decodeWslOutput(res.stdout))
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const foundPath = lines[0] || ''
    const realPath = lines[1] || foundPath
    if (res.status !== 0 || lines.length !== 2 || !foundPath.startsWith('/') || !realPath.startsWith('/')) {
      return {
        installed: false,
        path: '',
        isWindowsInterop: false,
        nativeLinux: false,
        error: res.stderr?.length ? formatWslError(decodeWslOutput(res.stderr), target)
          : cleanCli + ' not found in WSL distro ' + target + '.',
      }
    }
    const isWindowsInterop = isInteropPath(foundPath, realPath)
    return {
      installed: !isWindowsInterop,
      path: foundPath,
      isWindowsInterop,
      nativeLinux: !isWindowsInterop,
      error: isWindowsInterop ? 'Install native Linux ' + cleanCli + ' in ' + target + '. Windows interop shares the Windows account.' : '',
    }
  } catch (err) {
    return {
      installed: false,
      path: '',
      isWindowsInterop: false,
      nativeLinux: false,
      error: formatWslError(err, target),
    }
  }
}

async function checkStatus({
  distro = DEFAULT_WSL_DISTRO,
  cliName = '',
  workspacePath = '',
  probe = false,
  timeoutMs = 10000,
} = {}) {
  const target = normalizeDistro(distro)
  const base = await isDistroReady(target, { probe, timeoutMs })
  let wslWorkspacePath = ''
  if (workspacePath) {
    try {
      wslWorkspacePath = toWslPath(workspacePath)
    } catch {
      wslWorkspacePath = ''
    }
  }
  const scripts = getScriptPaths()
  if (!base.ready) {
    return {
      ...base,
      workspaceAccessible: false,
      wslWorkspacePath,
      hasWslConfMetadata: false,
      wslUser: '',
      isRoot: false,
      cli: cliName
        ? { installed: false, path: '', isWindowsInterop: false, nativeLinux: false, error: base.error }
        : null,
      setupHint: 'Run WSL/setup.sh inside ' + target + '.',
      scripts,
    }
  }
  let workspaceAccessible = false
  let hasWslConfMetadata = false
  let wslUser = ''
  let isRoot = false
  if (probe && isValidDistroName(base.distro)) {
    const checkScript =
      'if [ -f /etc/wsl.conf ]; then ' +
      'M=$(awk \'BEGIN{s=0;m=0} /^[[:space:]]*#/{next} /^[[:space:]]*\\[/{s=(tolower($0) ~ /^[[:space:]]*\\[automount\\][[:space:]]*$/);next} s && tolower($0) ~ /^[[:space:]]*options[[:space:]]*=.*(^|[^a-z0-9_])metadata([^a-z0-9_]|$)/{m=1} END{print m}\' /etc/wsl.conf 2>/dev/null || echo 0); ' +
      'echo "META=$M"; else echo "META=0"; fi; ' +
      'if [ -n "$1" ] && [ -d "$1" ] && [ -x "$1" ] && [ -r "$1" ]; then echo "WS=1"; else echo "WS=0"; fi; ' +
      'echo "UID=$(id -u 2>/dev/null || echo "")"; ' +
      'echo "USR=$(id -un 2>/dev/null || echo "")"'
    try {
      const wsRes = await runProbe(
        resolveWslExe(),
        ['-d', base.distro, '--cd', '/', '--exec', '/bin/sh', '-c', checkScript, '--', wslWorkspacePath],
        {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: timeoutMs,
          env: buildWslHostEnv(),
        },
      )
      if (!wsRes.error && wsRes.status === 0) {
        const out = stripVTControlCharacters(decodeWslOutput(wsRes.stdout))
        hasWslConfMetadata = /^META=1$/m.test(out)
        workspaceAccessible = wslWorkspacePath ? /^WS=1$/m.test(out) : false
        isRoot = /^UID=0$/m.test(out)
        const userMatch = out.match(/^USR=(.*)$/m)
        wslUser = userMatch ? userMatch[1].trim() : ''
      }
    } catch { }
  }
  const cli = cliName && probe && isValidDistroName(base.distro)
    ? await checkCliInWsl(cliName, base.distro, timeoutMs)
    : null
  const hints = []
  if (probe && workspacePath && !workspaceAccessible) hints.push('Check drive automount and permissions with WSL/setup.sh.')
  if (isRoot) hints.push('Configure a non-root [user] default in /etc/wsl.conf.')
  return {
    ...base,
    workspaceAccessible,
    wslWorkspacePath,
    hasWslConfMetadata,
    wslUser,
    isRoot,
    cli,
    setupHint: hints.join(' '),
    scripts,
  }
}

function buildEnvArgs(env = {}) {
  const safe = filterSafeWslEnv(env)
  const pairs = Object.entries(safe).map(([key, value]) => key + '=' + value)
  return pairs.length ? ['env', ...pairs] : []
}

const ENTER_WORKSPACE =
  'cd -- "$1" 2>/dev/null || { printf "WSL cannot access %s. Check drive automount and permissions with WSL/setup.sh.\\n" "$1" >&2; exit 72; }; ' +
  'shift; exec "$@"'

function buildWslArgs({
  distro = DEFAULT_WSL_DISTRO,
  user = '',
  cwd = '',
  command,
  args = [],
  env = {},
}) {
  if (!command || typeof command !== 'string' || CTRL_RE.test(command) || command.startsWith('-')) {
    throw Error('Invalid command for WSL execution.')
  }
  if (isInteropPath(command)) {
    throw Error('Install the native Linux CLI in WSL. Windows interop shares the Windows account.')
  }
  if (distro && !isValidDistroName(distro)) throw Error('Invalid WSL distro name.')
  const target = normalizeDistro(distro)
  const wslArgs = ['-d', target]
  if (user) {
    if (!isValidWslUser(user)) {
      throw Error('Invalid or root WSL user.')
    }
    wslArgs.push('-u', user)
  }
  const prefix = []
  if (cwd) {
    const wslCwd = toWslPath(cwd)
    if (!wslCwd.startsWith('/') || CTRL_RE.test(wslCwd)) {
      throw Error('Invalid cwd for WSL execution.')
    }
    wslArgs.push('--cd', '/')
    prefix.push('/bin/sh', '-c', ENTER_WORKSPACE, '--', wslCwd)
  } else {
    wslArgs.push('--cd', '~')
  }
  const safeArgs = Array.isArray(args)
    ? args.map((arg) => {
      const str = String(arg)
      if (str.includes('\0')) throw Error('Invalid argument containing NUL byte.')
      return str
    })
    : []
  wslArgs.push('--exec', ...prefix, ...buildEnvArgs(env), command, ...safeArgs)
  return { distro: target, wslArgs }
}

function spawnInWsl({
  distro = DEFAULT_WSL_DISTRO,
  user = '',
  cwd = '',
  command,
  args = [],
  env = {},
  stdio = 'pipe',
  windowsHide = true,
} = {}) {
  if (process.platform !== 'win32') {
    throw Error('WSL is only available on Windows.')
  }
  const built = buildWslArgs({ distro, user, cwd, command, args, env: {} })
  trackDistro(built.distro)
  return spawn(resolveWslExe(), built.wslArgs, {
    stdio,
    windowsHide,
    env: buildWslHostEnv(env),
  })
}

function killProcessTree(child) {
  if (!child?.pid || child.exitCode !== null) return
  const fallback = () => {
    try {
      child.kill()
    } catch { }
  }
  if (process.platform === 'win32') {
    const killer = spawn(
      resolveSystem32Exe('taskkill.exe'),
      ['/pid', String(child.pid), '/t', '/f'],
      { windowsHide: true, stdio: 'ignore' },
    )
    killer.on('error', fallback)
    killer.on('close', (code) => {
      if (code !== 0 && child.exitCode === null) fallback()
    })
    killer.unref?.()
  } else {
    fallback()
  }
}

function runInWsl({
  distro = DEFAULT_WSL_DISTRO,
  user = '',
  cwd = '',
  command,
  args = [],
  env = {},
  input = '',
  timeoutMs = 60000,
  onStdout,
  onStderr,
  signal,
} = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: true,
        error: process.platform === 'win32' ? 'WSL command canceled.' : 'WSL is only available on Windows.',
      })
      return
    }
    let child
    try {
      child = spawnInWsl({ distro, user, cwd, command, args, env, stdio: 'pipe', windowsHide: true })
    } catch (err) {
      resolve({
        code: -1,
        stdout: '',
        stderr: '',
        timedOut: false,
        aborted: false,
        error: formatWslError(err, distro),
      })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let aborted = false
    let settled = false
    let timer = null
    let settleTimer = null
    const stdoutDecoder = createWslStreamDecoder()
    const stderrDecoder = createWslStreamDecoder()

    const finish = (code, error = '') => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (settleTimer) clearTimeout(settleTimer)
      if (signal && onAbort) signal.removeEventListener('abort', onAbort)
      resolve({
        code: typeof code === 'number' ? code : -1,
        stdout,
        stderr,
        timedOut,
        aborted,
        error: error ? formatWslError(error, distro) : '',
      })
    }

    const terminate = (errMsg) => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      killProcessTree(child)
      try {
        child.stdin?.destroy()
      } catch { }
      settleTimer = setTimeout(() => {
        try {
          child.stdout?.destroy()
          child.stderr?.destroy()
        } catch { }
        finish(-1, errMsg)
      }, 1500)
      settleTimer.unref?.()
    }

    const onAbort = () => {
      if (aborted || timedOut || settled) return
      aborted = true
      terminate('WSL command canceled.')
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (aborted || timedOut || settled) return
        timedOut = true
        terminate('WSL distro ' + normalizeDistro(distro) + ' timed out.')
      }, timeoutMs)
      timer.unref?.()
    }

    const appendOut = (text) => {
      if (!text) return
      stdout = (stdout + text).slice(-MAX_STDOUT_CHARS)
      if (typeof onStdout === 'function') onStdout(text)
    }

    const appendErr = (text) => {
      if (!text) return
      stderr = (stderr + text).slice(-MAX_STDERR_CHARS)
      if (typeof onStderr === 'function') onStderr(text)
    }

    child.stdout?.on('data', (chunk) => appendOut(stdoutDecoder.write(chunk)))
    child.stderr?.on('data', (chunk) => appendErr(stderrDecoder.write(chunk)))
    child.stdin?.on('error', () => { })

    child.on('error', (err) => finish(-1, err))
    child.on('close', (code) => {
      appendOut(stdoutDecoder.end())
      appendErr(stderrDecoder.end())
      const combined = redactSecrets(stderr + '\n' + stdout).trim().slice(0, 400)
      const isWslInfraError =
        code !== 0 && /no distribution|Wsl\/Service|0x80370102|virtualization/i.test(combined)
      const errMsg = timedOut
        ? 'WSL distro ' + normalizeDistro(distro) + ' timed out.'
        : aborted
          ? 'WSL command canceled.'
          : isWslInfraError
            ? combined
            : ''
      finish(code, errMsg)
    })

    if (input !== undefined && input !== null && input !== '') {
      try {
        child.stdin?.write(String(input), 'utf8')
      } catch { }
    }
    try {
      child.stdin?.end()
    } catch { }
  })
}

async function launchLoginInWsl({
  distro = DEFAULT_WSL_DISTRO,
  user = '',
  provider = '',
  cwd = '',
  interactive = false,
  env = {},
  stdio = 'pipe',
} = {}) {
  if (process.platform !== 'win32') {
    throw Error('WSL is only available on Windows.')
  }
  const key = String(provider || '').trim().toLowerCase()
  const preset = Object.hasOwn(PROVIDER_LOGIN_COMMANDS, key) ? PROVIDER_LOGIN_COMMANDS[key] : null
  if (!preset) throw Error('Specify a supported provider for WSL login.')
  if (!isValidDistroName(distro)) throw Error('Invalid WSL distro name.')
  const cliCheck = await checkCliInWsl(preset.command, distro)
  if (!cliCheck.installed || !cliCheck.nativeLinux) throw Error(cliCheck.error || 'Native Linux CLI missing.')
  const finalCommand = cliCheck.path
  const finalArgs = preset.args
  const built = buildWslArgs({ distro, user, cwd, command: finalCommand, args: finalArgs })
  const wslExe = resolveWslExe()
  const hostEnv = buildWslHostEnv(env)
  trackDistro(built.distro)
  if (interactive) {
    const psScript =
      "$exe = $env:URANIUM_WSL_EXE; " +
      "$a = ConvertFrom-Json -InputObject $env:URANIUM_WSL_ARGS; " +
      "Remove-Item Env:URANIUM_WSL_EXE,Env:URANIUM_WSL_ARGS -ErrorAction SilentlyContinue; " +
      "$q = @($a | ForEach-Object { '\"' + (([string]$_) -replace '(\\\\*)\"', '$1$1\\\"' -replace '(\\\\+)$', '$1$1') + '\"' }); " +
      "Start-Process -FilePath $exe -ArgumentList $q -ErrorAction Stop"
    const launch = await runProbe(
      resolvePowerShellExe(),
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
      {
        windowsHide: true,
        timeout: 10000,
        env: {
          ...hostEnv,
          URANIUM_WSL_EXE: wslExe,
          URANIUM_WSL_ARGS: JSON.stringify(built.wslArgs),
        },
      },
    )
    if (launch.status !== 0) throw Error('Could not open the WSL sign-in terminal.')
    return {
      launched: true,
      distro: built.distro,
      command: finalCommand,
      args: finalArgs,
    }
  }
  const child = spawn(wslExe, built.wslArgs, {
    stdio,
    windowsHide: true,
    env: hostEnv,
  })
  return {
    child,
    launched: true,
    distro: built.distro,
    command: finalCommand,
    args: finalArgs,
  }
}

function getScriptPaths() {
  const scriptDir = process.resourcesPath && /[\\/]app\.asar[\\/]/i.test(__dirname)
    ? path.join(process.resourcesPath, 'WSL')
    : __dirname
  return {
    setupScript: path.join(scriptDir, 'setup.sh'),
    loginScript: path.join(scriptDir, 'login.sh'),
  }
}

module.exports = {
  DEFAULT_WSL_DISTRO,
  observeWslStartup,
  stopWsl,
  resumeWsl,
  isValidDistroName,
  isValidWslUser,
  normalizeDistro,
  decodeWslOutput,
  redactSecrets,
  toWslPath,
  toWindowsPath,
  isWslAvailable,
  listDistros,
  isDistroReady,
  checkCliInWsl,
  checkStatus,
  buildWslArgs,
  spawnInWsl,
  runInWsl,
  launchLoginInWsl,
  formatWslError,
  getScriptPaths,
}
