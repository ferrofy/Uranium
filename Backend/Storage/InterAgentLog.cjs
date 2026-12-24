const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { readTextSafe, readJsonSafe, writeJsonAtomic } = require('./fsAtomic.cjs')
const { assertInside } = require('./paths.cjs')

const SEPARATOR = '----hr-----------------------'
const MAX_MESSAGE_LEN = 16 * 1024
const MAX_ENTRIES = 500
const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
  [/("(?:[A-Za-z0-9_-]*(?:token|secret|api[_-]?key|password|passwd|private_key|access_key))"[ \t]*:[ \t]*")(?!\[REDACTED\])((?:[^"\\]|\\.)+)"/gi, '$1[REDACTED]"'],
  [/\b(Bearer\s+)(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]'],
  [/\bsk-(?:proj-|ant-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]'],
  [/\b(?:AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z._-]{20,})\b/g, '[REDACTED]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/([?&](?:token|access_token|refresh_token|api_key|apikey|key|code|secret|password|client_secret)=)(?!\[REDACTED\])([^&\s#'"`]+)/gi, '$1[REDACTED]'],
  [/\b((?:[A-Za-z0-9_]*(?:TOKEN|SECRET|API_KEY|APIKEY|PASSWORD|PASSWD|PRIVATE_KEY|CLIENT_SECRET|ACCESS_KEY))[ \t]*[:=][ \t]*["']?)(?!\[REDACTED\])([^\s"'&,;]{8,})/gi, '$1[REDACTED]'],
]

function redactSecrets(value) {
  let out = String(value ?? '')
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement)
  }
  return out
}
const VALID_TYPES = new Set([
  'Request',
  'Order',
  'Ask',
  'Call',
  'Reply',
  'Status',
  'Wait',
  'Done',
  'Handoff',
  'Error',
])
const VALID_STATUSES = new Set(['Queued', 'Running', 'Waiting', 'Completed', 'Blocked', 'Failed'])
const VALID_PRIORITIES = new Set(['Normal', 'High', 'Blocking'])

function formatDuration(durationMs) {
  const ms = Math.max(0, Number(durationMs) || 0)
  if (ms < 1000) return Math.round(ms) + 'ms'
  const totalSec = ms / 1000
  if (totalSec < 60) return totalSec.toFixed(1) + 's'
  const mins = Math.floor(totalSec / 60)
  const secs = Math.floor(totalSec % 60)
  return mins + 'm ' + String(secs).padStart(2, '0') + 's'
}

function logFilePath(chatDir) {
  return assertInside(chatDir, 'Inter_Agent_Communication.md')
}

function communicationJsonPath(chatDir) {
  return assertInside(chatDir, 'Communication.json')
}

function isSymlinkPath(filePath) {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
  return Boolean(stat && stat.isSymbolicLink())
}

function appendFileNoFollow(filePath, content) {
  const existing = fs.lstatSync(filePath, { throwIfNoEntry: false })
  if (existing && (!existing.isFile() || existing.nlink > 1)) throw Error('Unsafe communication log path.')
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_APPEND |
    fs.constants.O_CREAT |
    (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(filePath, flags, 0o600)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink > 1) throw Error('Log target must be a regular file.')
    fs.writeFileSync(fd, content, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

function oneLine(value, fallback = 'None') {
  const cleaned = redactSecrets(String(value ?? ''))
    .replace(/[\r\n\x00]+/g, ' ')
    .trim()
  return cleaned || fallback
}

function sanitizeMessage(value) {
  const normalized = redactSecrets(String(value ?? ''))
    .replace(/\x00/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^[ \t]*----hr-----------------------[ \t]*$/gm, '----hr----------------------')
    .trim()
  if (!normalized) return 'No details.'
  return normalized.length > MAX_MESSAGE_LEN ? normalized.slice(0, MAX_MESSAGE_LEN) : normalized
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function normalizeStructuredEntry(entry = {}, options = {}) {
  const src = asPlainObject(entry)
  const rawFrom = src.from || src.agentKey || 'System'
  const from = oneLine(String(rawFrom).replace(/\s*\([^)]*\)\s*$/, ''), 'System')
  const to = oneLine(src.to || src.toAgent, 'All')
  const order = oneLine(src.order || src.subject || src.type, 'Update')
  const result = oneLine(src.result || src.status, 'Running')
  const message = sanitizeMessage(src.message ?? src.summary ?? '')
  const fallbackTs = Object.prototype.hasOwnProperty.call(options, 'fallbackTimestamp')
    ? options.fallbackTimestamp
    : new Date().toISOString()
  const rawTs = src.timestamp || src.time
  const timestamp = rawTs ? oneLine(rawTs, fallbackTs) : fallbackTs
  const id = oneLine(src.id || src.messageId, randomBytes(4).toString('hex'))
  return {
    id,
    from,
    to,
    order,
    result,
    message,
    timestamp,
  }
}

function formatEntry(entry) {
  const src = asPlainObject(entry)
  const rawFrom = src.from || src.agentKey || 'System'
  const agentKey = oneLine(String(rawFrom).replace(/\s*\([^)]*\)\s*$/, ''), 'System')
  const subject = oneLine(src.order || src.subject || src.type, 'Update')
  const time = oneLine(src.timestamp || src.time, new Date().toISOString())
  const toAgent = oneLine(src.to || src.toAgent, 'All')
  const type = VALID_TYPES.has(src.type) ? src.type : 'Status'
  const provider = oneLine(src.provider, 'System')
  const role = oneLine(src.role, 'Coordinator')
  const rawStatus = src.status || src.result
  const status = VALID_STATUSES.has(rawStatus) ? rawStatus : oneLine(rawStatus, 'Running')
  const dependsOn = oneLine(src.dependsOn, 'None')
  const duration =
    typeof src.duration === 'string' && src.duration.trim()
      ? oneLine(src.duration, '0ms')
      : formatDuration(src.durationMs || 0)
  const priority = VALID_PRIORITIES.has(src.priority) ? src.priority : 'Normal'
  const messageId = oneLine(src.id || src.messageId, randomBytes(4).toString('hex'))
  const filesTouched = Array.isArray(src.filesTouched)
    ? src.filesTouched.map((item) => oneLine(item, '')).filter(Boolean).join(', ') || 'None'
    : oneLine(src.filesTouched, 'None')
  const summary = oneLine(src.summary || src.message, subject).slice(0, 140)
  const message = sanitizeMessage(src.message ?? src.summary ?? '')
  return [
    agentKey + ' - ' + subject,
    'Time: ' + time,
    'To Agent: ' + toAgent,
    'Type: ' + type,
    'From: ' + agentKey + ' (' + provider + ')',
    'Role: ' + role,
    'Status: ' + status,
    'Depends On: ' + dependsOn,
    'Duration: ' + duration,
    'Priority: ' + priority,
    'Message ID: ' + messageId,
    'Files Touched: ' + filesTouched,
    'Summary: ' + summary,
    'Message:',
    message,
    SEPARATOR,
    '',
  ].join('\n')
}

function readEntries(chatDir) {
  const jsonPath = communicationJsonPath(chatDir)
  if (!isSymlinkPath(jsonPath)) {
    const saved = readJsonSafe(jsonPath, null)
    if (Array.isArray(saved)) {
      return saved
        .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
        .map((item) => normalizeStructuredEntry(item, { fallbackTimestamp: '' }))
        .slice(-MAX_ENTRIES)
    }
  }
  const legacy = parseEntries(readLog(chatDir))
  return legacy
    .map((item) => {
      const rawFrom = String(item.agentKey || item.from || 'System').replace(/\s*\([^)]*\)\s*$/, '').trim()
      const safeFrom = rawFrom.toLowerCase() === 'user' ? 'Unverified' : rawFrom
      return normalizeStructuredEntry(
        {
          id: item.messageId,
          from: safeFrom,
          to: item.toAgent || 'All',
          order: item.subject || item.type || 'Update',
          result: item.status || 'Completed',
          message: item.message || item.summary,
          timestamp: item.time,
        },
        { fallbackTimestamp: '' },
      )
    })
    .slice(-MAX_ENTRIES)
}

function writeEntryPair(chatDir, entry) {
  fs.mkdirSync(chatDir, { recursive: true })
  const src = asPlainObject(entry)
  const id = oneLine(src.id || src.messageId, randomBytes(4).toString('hex'))
  const timestamp = oneLine(src.timestamp || src.time, new Date().toISOString())
  const enriched = { ...src, id, messageId: id, time: timestamp, timestamp }
  const normalized = normalizeStructuredEntry(enriched)
  const current = readEntries(chatDir)
  const jsonPath = communicationJsonPath(chatDir)
  const mdPath = logFilePath(chatDir)
  if (isSymlinkPath(jsonPath) || isSymlinkPath(mdPath)) {
    throw Error('Symbolic links are not allowed.')
  }
  const mdText = formatEntry(enriched)
  const next = [...current, normalized].slice(-MAX_ENTRIES)
  writeJsonAtomic(jsonPath, next)
  try {
    appendFileNoFollow(mdPath, mdText + '\n')
  } catch (error) {
    try {
      writeJsonAtomic(jsonPath, current)
    } catch {}
    throw error
  }
  return { normalized, text: mdText }
}

function appendStructuredEntry(chatDir, entry) {
  return writeEntryPair(chatDir, entry).normalized
}

function appendEntry(chatDir, entry) {
  return writeEntryPair(chatDir, entry).text
}

function readLog(chatDir) {
  const mdPath = logFilePath(chatDir)
  if (isSymlinkPath(mdPath)) return ''
  return readTextSafe(mdPath, '')
}

function parseEntries(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!text) return []
  return text
    .split(/^[ \t]*----hr-----------------------[ \t]*$/m)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n')
      const firstLine = lines[0] || ''
      const looksLikeMeta = /^(Time|To Agent|To|Type|From|Role|Status|Depends On|Duration|Priority|Message ID|Files Touched|Summary|Message):/.test(firstLine)
      const header = looksLikeMeta ? '' : firstLine
      const sepIndex = header.indexOf(' - ')
      const msgIndex = lines.findIndex((line) => line === 'Message:')
      const metaStart = looksLikeMeta ? 0 : 1
      const metaLines = msgIndex >= 0 ? lines.slice(metaStart, msgIndex) : lines.slice(metaStart)
      const meta = {}
      for (const line of metaLines) {
        const colon = line.indexOf(':')
        if (colon < 0) continue
        const key = line.slice(0, colon).trim()
        const value = line.slice(colon + 1).trim()
        meta[key] = value
      }
      const message = msgIndex >= 0 ? lines.slice(msgIndex + 1).join('\n').trim() : ''
      const agentKey = sepIndex >= 0 ? header.slice(0, sepIndex).trim() : header.trim()
      const toAgent = meta['To Agent'] || meta.To || 'All'
      return {
        id: meta['Message ID'] || '',
        agentKey: agentKey || (meta.From ? meta.From.replace(/\s*\([^)]*\)\s*$/, '').trim() : ''),
        subject: sepIndex >= 0 ? header.slice(sepIndex + 3).trim() : '',
        order: sepIndex >= 0 ? header.slice(sepIndex + 3).trim() : meta.Type || 'Update',
        time: meta.Time || '',
        timestamp: meta.Time || '',
        toAgent,
        to: toAgent,
        type: meta.Type || 'Status',
        from: meta.From || agentKey,
        role: meta.Role || '',
        status: meta.Status || 'Completed',
        result: meta.Status || 'Completed',
        dependsOn: meta['Depends On'] || 'None',
        duration: meta.Duration || '0ms',
        priority: meta.Priority || 'Normal',
        messageId: meta['Message ID'] || '',
        filesTouched: meta['Files Touched'] || 'None',
        summary: meta.Summary || '',
        message,
      }
    })
    .filter((entry) => entry.agentKey || entry.subject || entry.message || entry.time)
}

module.exports = {
  SEPARATOR,
  VALID_TYPES,
  VALID_STATUSES,
  VALID_PRIORITIES,
  redactSecrets,
  formatDuration,
  logFilePath,
  communicationJsonPath,
  normalizeStructuredEntry,
  formatEntry,
  appendEntry,
  appendStructuredEntry,
  readEntries,
  readLog,
  parseEntries,
}
