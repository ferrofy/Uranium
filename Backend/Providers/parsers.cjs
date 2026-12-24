const { stripVTControlCharacters: clean } = require('node:util')

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const ALL_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const EFFORT_LABELS = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
}

const NETWORK_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

const QUOTA_PATTERN =
  /quota[_\s-]*(?:exceeded|exhausted|depleted|limit[_\s-]+(?:reached|exceeded|hit))|out\s+of\s+(?:quota|credits|premium\s+requests)|insufficient[_\s-]+(?:quota|credits)|exceeded\s+your\s+current\s+quota|(?:hit|reached|exceeded)(?:\s+(?:your|the|a))?\s+(?:usage|rate|billing|credit|token|plan|weekly|daily|monthly|5-?hour|five[- ]hour|quota)\s+limit|(?:usage|rate|billing|credit|token|plan|weekly|daily|monthly|5-?hour|five[- ]hour)\s+limit\s+(?:has\s+been\s+)?(?:reached|exceeded|hit|exhausted)|rate[_\s-]+limit(?:ed|[_\s-]+(?:exceeded|reached|hit|error))|too\s+many\s+requests|resource[_\s-]+exhausted|credits?\s+exhausted|no\s+(?:credits|quota|requests)\s+remaining|premium\s+requests?\s+exhausted|allowance\s+exhausted|\b(?:http(?:\/[\d.]+)?|status(?:[_\s]*code)?|error|code)[:\s=]*429\b|\b429\s+too\s+many\s+requests\b/i

const AUTH_PATTERN =
  /not\s+(?:logged|signed)\s+in|unauthenticated|unauthorized|login\s+required|please\s+(?:log|sign)\s+in|authentication\s+(?:failed|required|expired)|invalid[_\s]+(?:token|api[_\s]*key|credentials)|(?:token|session|credentials?)\s+expired|expired\s+(?:token|session|credentials)|\b(?:http(?:\/[\d.]+)?|status(?:[_\s]*code)?|error|code)[:\s=]*401\b/i

const NETWORK_PATTERN =
  /network\s*(?:error|is\s+unreachable|unavailable|down|disconnected|timeout|changed)|no\s+internet|internet\s+(?:disconnected|connection\s+(?:lost|failed|dropped|refused|reset|unavailable|timed\s*out))|connection\s*(?:reset|refused|closed|lost|dropped|aborted|timed\s*out)|connect\s+timeout|failed\s+to\s+fetch|fetch\s+failed|getaddrinfo|dns\s+(?:lookup|resolution|failed)|could\s+not\s+resolve\s+host|unable\s+to\s+(?:resolve|connect)|temporary\s+failure\s+in\s+name\s+resolution|socket\s*(?:hang\s*up|timeout|error|disconnected)|tls\s+handshake\s+timeout|stream\s+disconnected|transport\s+error|broken\s+pipe|\b(?:econnreset|econnrefused|econnaborted|etimedout|enotfound|eai_again|enetunreach|enetdown|ehostunreach|ehostdown|epipe|und_err_connect_timeout|und_err_socket|und_err_headers_timeout|und_err_body_timeout|err_internet_disconnected|err_network_changed|err_name_not_resolved|err_connection_(?:reset|refused|closed|aborted|timed_out))\b|bad\s+gateway|service\s+unavailable|gateway\s+timeout|\b(?:http(?:\/[\d.]+)?|status(?:[_\s]*code)?|error|code)[:\s=]*(?:502|503|504)\b|\b(?:502|503|504)\s+(?:bad\s+gateway|service\s+unavailable|gateway\s+timeout)\b|(?:currently|is|appears|device\s+is|network\s+is|you\s+are)\s+offline/i

const CANCELED_PATTERN = /^(?:stopped|canceled|cancelled|aborted)$/i
const TIMEOUT_PATTERN = /timed\s+out|timeout\s+exceeded/i

const UNAVAILABLE_LABEL_PATTERN =
  /🔒|(?:^|[\s[(])(?:locked|unavailable|disabled|deprecated|gated|retired|not\s+available|coming\s+soon|upgrade\s+required|pro\s+only|enterprise\s+only)(?=\s|[\])]|$)/i
const BLOCKED_STATES = new Set([
  'disabled',
  'locked',
  'unavailable',
  'gated',
  'deprecated',
  'restricted',
  'blocked',
  'hidden',
  'retired',
  'upgrade_required',
  'requires_upgrade',
  'not_available',
  'not_entitled',
  'denied',
  'disallowed',
  'unapproved',
  'coming_soon',
])

function stripZeroWidth(value) {
  return String(value ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
}

function getEffortLabel(effort) {
  const key = String(effort ?? '').toLowerCase()
  return EFFORT_LABELS[key] || effort || ''
}

const MAX_ERROR_TEXT_LEN = 8000

function redactSecrets(value) {
  return String(value ?? '')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, '$1[REDACTED]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[REDACTED]')
    .replace(/\bya29\.[0-9A-Za-z._-]{20,}\b/g, '[REDACTED]')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED]')
    .replace(/\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g, '[REDACTED]')
    .replace(
      /([?&](?:token|access_token|refresh_token|id_token|code|key|api_key|apikey|client_secret|secret|password|sig|signature)=)[^&\s"'<>)\]]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /((?:one-time|user|device|verification)\s+code[:\s-]+)[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/gi,
      '$1[REDACTED]',
    )
    .replace(
      /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
      '$1[REDACTED]',
    )
}

function capErrorText(text) {
  const cleaned = clean(String(text ?? '')).trim()
  if (cleaned.length <= MAX_ERROR_TEXT_LEN) return cleaned
  return cleaned.slice(0, 4000) + ' ' + cleaned.slice(-4000)
}

function extractEmail(text) {
  return (
    String(text ?? '')
      .slice(0, 16384)
      .match(/[\w.+-]{1,64}@[\w.-]{1,253}\.[A-Za-z]{2,24}/)?.[0]
      ?.toLowerCase() || ''
  )
}

function extractErrorText(errOrText) {
  if (!errOrText) return ''
  if (typeof errOrText === 'string') return capErrorText(errOrText)
  if (errOrText instanceof Error) {
    const parts = [
      errOrText.code,
      errOrText.error?.code,
      errOrText.cause?.code,
      errOrText.status,
      errOrText.statusCode,
      errOrText.cause?.status,
      errOrText.message,
      errOrText.cause?.message,
      errOrText.stderr,
    ]
    return capErrorText(parts.filter((part) => typeof part === 'string' || typeof part === 'number').join(' '))
  }
  if (typeof errOrText === 'object') {
    const parts = [
      errOrText.code,
      errOrText.error?.code,
      errOrText.cause?.code,
      errOrText.status,
      errOrText.statusCode,
      errOrText.error?.status,
      errOrText.error?.statusCode,
      errOrText.response?.status,
      errOrText.error?.message,
      errOrText.error,
      errOrText.message,
      errOrText.stderr,
    ]
    return capErrorText(parts.filter((part) => typeof part === 'string' || typeof part === 'number').join(' '))
  }
  return capErrorText(String(errOrText))
}

function getErrorCode(errOrText) {
  if (!errOrText || typeof errOrText !== 'object') return ''
  return String(errOrText.code || errOrText.error?.code || errOrText.cause?.code || '').toUpperCase()
}

function getErrorStatus(errOrText) {
  if (!errOrText || typeof errOrText !== 'object') return 0
  const status = Number(
    errOrText.status ??
      errOrText.statusCode ??
      errOrText.cause?.status ??
      errOrText.cause?.statusCode ??
      errOrText.error?.status ??
      errOrText.error?.statusCode ??
      errOrText.response?.status ??
      0,
  )
  return Number.isFinite(status) ? status : 0
}

function isQuotaError(errOrText) {
  const code = getErrorCode(errOrText)
  const status = getErrorStatus(errOrText)
  if (code === 'RESOURCE_EXHAUSTED' || status === 429) return true
  const text = extractErrorText(errOrText)
  return QUOTA_PATTERN.test(text)
}

function isAuthError(errOrText) {
  const status = getErrorStatus(errOrText)
  if (status === 401) return true
  const text = extractErrorText(errOrText)
  return AUTH_PATTERN.test(text)
}

function isNetworkError(errOrText) {
  if (isQuotaError(errOrText) || isAuthError(errOrText)) return false
  const text = extractErrorText(errOrText)
  if (!text || CANCELED_PATTERN.test(text)) return false
  const code = getErrorCode(errOrText)
  const status = getErrorStatus(errOrText)
  if (NETWORK_ERROR_CODES.has(code)) return true
  if (status === 502 || status === 503 || status === 504) return true
  return NETWORK_PATTERN.test(text)
}

function classifyError(errOrText) {
  const message = formatError(errOrText)
  const raw = extractErrorText(errOrText)
  if (CANCELED_PATTERN.test(raw)) {
    return { kind: 'canceled', retryable: false, isNetwork: false, isQuota: false, message }
  }
  if (isQuotaError(errOrText)) {
    return { kind: 'quota', retryable: false, isNetwork: false, isQuota: true, message }
  }
  if (isAuthError(errOrText)) {
    return { kind: 'auth', retryable: false, isNetwork: false, isQuota: false, message }
  }
  if (isNetworkError(errOrText)) {
    return { kind: 'network', retryable: true, isNetwork: true, isQuota: false, message }
  }
  if (TIMEOUT_PATTERN.test(raw)) {
    return { kind: 'timeout', retryable: true, isNetwork: false, isQuota: false, message }
  }
  if (/unknown\s+(?:option|flag|argument)|unexpected\s+argument|enoent|CLI executable not found/i.test(raw)) {
    return { kind: 'cli', retryable: false, isNetwork: false, isQuota: false, message }
  }
  return { kind: 'unknown', retryable: false, isNetwork: false, isQuota: false, message }
}

function extractCompactMessage(text) {
  const trimmed = stripZeroWidth(clean(String(text ?? '')))
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed)
    const inner = parsed?.error?.message || parsed?.message || parsed?.result
    if (typeof inner === 'string' && inner.trim()) return redactSecrets(inner.trim()).slice(0, 400)
  } catch {}
  const redacted = redactSecrets(trimmed.slice(-8000))
  const lines = redacted
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const errLine = lines.findLast((line) => /^error\b/i.test(line))
  if (errLine && errLine.length <= 400) return errLine
  return lines.slice(-6).join('\n').slice(-400)
}

function formatError(raw) {
  const text = extractErrorText(raw)
  if (!text) return 'Provider exited with an error.'
  if (/ENOENT/i.test(text)) return 'CLI executable not found. Rescan in Agent Health.'
  if (CANCELED_PATTERN.test(text)) return 'Stopped'
  if (isQuotaError(raw)) return 'Quota or rate limit reached.'
  if (isAuthError(raw)) return 'Authentication required. Sign in again.'
  if (isNetworkError(raw)) return 'Network disconnected. Retrying in 60s.'
  return extractCompactMessage(text) || 'Provider exited with an error.'
}

function kiroWindows(out) {
  const lines = String(out ?? '').split('\n')
  for (const line of lines) {
    if (line.length > 500) continue
    if (/overage|bonus|trial|promotional/i.test(line)) continue
    const fraction = line
      .replaceAll(',', '')
      .match(/(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)\s*(?:credits?)?/i)
    if (fraction && /credit|usage|used|remaining/i.test(line) && Number(fraction[2]) > 0) {
      const pct = (Number(fraction[1]) * 100) / Number(fraction[2])
      return [
        {
          label: 'Credits',
          left: Math.min(100, Math.max(0, Math.floor(/remaining|left/i.test(line) ? pct : 100 - pct))),
          reset: 0,
        },
      ]
    }
    const percent = line.match(/(\d+(?:\.\d+)?)%\s*(used|remaining|left)/i)
    if (percent && /credit|plan|monthly/i.test(line)) {
      const rawPct = /used/i.test(percent[2]) ? 100 - Number(percent[1]) : Number(percent[1])
      return [
        {
          label: 'Credits',
          left: Math.min(100, Math.max(0, Math.floor(rawPct))),
          reset: 0,
        },
      ]
    }
  }
  return []
}

function parseGithubOutput(text) {
  const cleaned = clean(String(text ?? '')).trim()
  if (!cleaned) throw Error('GitHub Copilot returned an empty response.')
  const lines = cleaned.split(/\r?\n/).filter(Boolean)
  const jsonRows = []
  for (const line of lines) {
    if (!line.trim().startsWith('{')) continue
    try {
      jsonRows.push(JSON.parse(line))
    } catch {}
  }
  const isErrorEvent = (item) => item.type === 'error' || item.type === 'session.error' ||
    item.is_error === true || item.status === 'ERROR' || item.subtype === 'error'
  const isEventStream = lines.every(line => /^(?:\{|warn(?:ing)?[: ]|notice[: ])/i.test(line.trim())) && jsonRows.some(item =>
    item.type === 'assistant.message' || item.type === 'session.error' || item.type === 'session.start',
  )
  if (isEventStream || (jsonRows.length === lines.length && jsonRows.some(item =>
    isErrorEvent(item) || (['result', 'message', 'response'].includes(item.type) &&
      (item.usage || item.data?.usage || item.subtype))))) {
    const errorRow = jsonRows.findLast(isErrorEvent)
    if (errorRow) {
      const errMsg = errorRow.data?.message || errorRow.data?.error?.message ||
        (typeof errorRow.error === 'string' ? errorRow.error : errorRow.error?.message) ||
        errorRow.message || errorRow.result || 'GitHub Copilot request failed.'
      throw Error(formatError(errMsg))
    }
    const assistantTexts = jsonRows
      .filter((item) =>
        item.type === 'assistant.message' ||
        item.type === 'message' ||
        item.type === 'result' ||
        item.type === 'response',
      )
      .map((item) => item.data?.content || item.content || item.result || item.response || item.text || '')
      .filter((val) => typeof val === 'string' && val.trim())
    const usageRow = jsonRows.findLast((item) => item.usage || item.data?.usage)
    const u = usageRow?.usage || usageRow?.data?.usage || {}
    const tokens =
      Number(u.total_tokens || u.totalTokens) ||
      (Number(u.input_tokens ?? u.inputTokens) || 0) + (Number(u.output_tokens ?? u.outputTokens) || 0)
    const response = assistantTexts.filter((val, i) => val !== assistantTexts[i - 1]).join('\n\n').trim()
    if (!response) throw Error('GitHub Copilot returned no response.')
    return { response, tokens }
  }
  if (/^(?:error|fatal):\s+(?:unexpected|unknown|invalid|unrecognized)/i.test(cleaned)) {
    throw Error(formatError(cleaned))
  }
  return { response: cleaned, tokens: 0 }
}

function parseOutput(provider, out) {
  const text = String(out ?? '')
  if (provider === 'agy' && text.includes('\n')) {
    for (const line of text.split('\n').reverse()) {
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (row?.result?.status) return parseOutput('agy', JSON.stringify(row.result))
      if (row?.status || row?.is_error || row?.event === 'error') return parseOutput('agy', line)
    }
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') {
        return parseOutput('agy', JSON.stringify(parsed))
      }
    } catch {}
    throw Error('Antigravity returned no final response.')
  }
  if (provider === 'codex') {
    const lines = text.split('\n').flatMap((line) => {
      try {
        const item = JSON.parse(line)
        return item && typeof item.type === 'string' ? [item] : []
      } catch {
        return []
      }
    })
    const last = lines.findLast((item) => item.type === 'turn.completed')
    const response = lines
      .filter((item) => item.type === 'item.completed' && item.item?.type === 'agent_message')
      .map((item) => item.item.text)
      .filter((val) => typeof val === 'string')
      .join('\n\n')
    if (!last || !response) {
      const errRow = lines.findLast((item) => item.type === 'error' || item.type === 'turn.failed')
      const errMsg =
        errRow?.message ||
        (typeof errRow?.error === 'string' ? errRow.error : errRow?.error?.message) ||
        'No completed Codex response.'
      throw Error(formatError(errMsg))
    }
    return { response, tokens: (last.usage?.input_tokens || 0) + (last.usage?.output_tokens || 0) }
  }
  if (provider === 'agy') {
    let data
    try {
      data = JSON.parse(text)
    } catch {
      const cleaned = clean(text).trim()
      throw Error(cleaned ? formatError(cleaned) : 'Antigravity returned an empty response.')
    }
    if (!data || typeof data !== 'object') throw Error('Antigravity returned no final response.')
    if (data.result?.status) return parseOutput('agy', JSON.stringify(data.result))
    const response = data.response || data.result
    if (data.status === 'ERROR' || data.is_error || data.event === 'error' ||
        typeof response !== 'string' || !response.trim()) {
      const errMsg =
        (typeof data.error === 'string' ? data.error : data.error?.message) ||
        data.message || (typeof response === 'string' && response) ||
        'No response from Antigravity.'
      throw Error(formatError(errMsg))
    }
    const u = data.usage || {}
    return {
      response,
      tokens:
        Number(u.total_tokens || u.totalTokens) ||
        (Number(u.input_tokens ?? u.inputTokens) || 0) + (Number(u.output_tokens ?? u.outputTokens) || 0),
    }
  }
  if (provider === 'github') {
    return parseGithubOutput(text)
  }
  const cleaned = clean(text).trim()
  if (!cleaned) throw Error('The provider returned an empty response.')
  return { response: cleaned, tokens: 0 }
}

function isEntryAvailable(entry) {
  if (!entry) return false
  if (typeof entry === 'string') return true
  if (entry.hidden === true || entry.disabled === true || entry.isHidden === true || entry.isDisabled === true) return false
  if (entry.allowed === false || entry.isAllowed === false || entry.entitled === false ||
      entry.isEntitled === false || entry.selectable === false || entry.isSelectable === false ||
      entry.supported === false || entry.isSupported === false || entry.access === false ||
      entry.entitlement === false || entry.availability === false) return false
  if (entry.locked === true || entry.isLocked === true || entry.is_locked === true) return false
  if (
    entry.gated === true ||
    entry.isGated === true ||
    entry.is_gated === true ||
    entry.requiresUpgrade === true ||
    entry.requires_upgrade === true
  ) {
    return false
  }
  if (
    entry.deprecated === true ||
    entry.isDeprecated === true ||
    entry.is_deprecated === true ||
    entry.retired === true ||
    entry.sunset === true
  ) {
    return false
  }
  if (entry.available === false || entry.isAvailable === false || entry.is_available === false) return false
  if (entry.enabled === false || entry.isEnabled === false || entry.is_enabled === false) return false
  if (entry.unlocked === false || entry.isUnlocked === false || entry.is_unlocked === false) return false
  for (const restriction of [entry.policy, entry.access, entry.entitlement, entry.availability, entry.status, entry.state]) {
    if (restriction?.allowed === false || restriction?.enabled === false ||
        restriction?.available === false || restriction?.locked === true) return false
    const state = restriction?.state ?? restriction?.status ?? restriction
    if (typeof state === 'string' && BLOCKED_STATES.has(state.trim().toLowerCase().replace(/[-\s]+/g, '_'))) return false
  }
  return true
}

function isModelAvailable(row) {
  if (!isEntryAvailable(row)) return false
  if (typeof row === 'string') return true
  for (const label of [row.displayName, row.name, row.model_name, row.label]) {
    if (label && UNAVAILABLE_LABEL_PATTERN.test(stripZeroWidth(label))) return false
  }
  return true
}

function extractEffortEntries(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter((level) => isEntryAvailable(level))
    .map((level) =>
      String(typeof level === 'string' ? level : level.reasoningEffort || level.effort || level.id || '')
        .trim()
        .toLowerCase(),
    )
    .filter((level) => ALL_EFFORTS.includes(level))
}

function extractSupportedLevels(provider, row) {
  const id = row?.model || row?.id || row?.modelId || row?.model_id
  if (provider === 'github' && String(id).toLowerCase() === 'auto') return []
  if (Array.isArray(row?.supportedReasoningEfforts)) {
    return extractEffortEntries(row.supportedReasoningEfforts)
  }
  if (Array.isArray(row?.efforts)) {
    return extractEffortEntries(row.efforts)
  }
  if (Array.isArray(row?.levels)) return extractEffortEntries(row.levels)
  if (Array.isArray(row?.supported_reasoning_efforts)) return extractEffortEntries(row.supported_reasoning_efforts)
  if (provider === 'github') {
    const cap = row?.capabilities?.supports?.reasoningEffort
    if (Array.isArray(cap)) {
      return extractEffortEntries(cap)
    }
    const list = row?.capabilities?.reasoningEfforts
    if (Array.isArray(list)) {
      return extractEffortEntries(list)
    }
    return []
  }
  return []
}

function sortEfforts(levels) {
  const unique = new Set(levels)
  return ALL_EFFORTS.filter((level) => unique.has(level))
}

function clampEffortToModel(effort, model) {
  const wanted = String(effort ?? '').trim().toLowerCase()
  const levels = sortEfforts(
    (Array.isArray(model?.levels) ? model.levels : [])
      .map((level) => String(level ?? '').trim().toLowerCase())
      .filter((level) => ALL_EFFORTS.includes(level)),
  )
  if (!levels.length) return ''
  if (levels.includes(wanted)) return wanted
  const targetIdx = ALL_EFFORTS.indexOf(wanted)
  if (targetIdx < 0) return model.maxEffort || levels[levels.length - 1] || ''
  let best = ''
  for (const level of levels) {
    if (ALL_EFFORTS.indexOf(level) <= targetIdx) best = level
  }
  return best || levels[0]
}

function normalizeModels(provider, rows) {
  const models = new Map()
  const list = Array.isArray(rows) ? rows : []
  for (const row of list) {
    if (!isModelAvailable(row)) continue
    const id = stripZeroWidth(
      typeof row === 'string' ? row : row.model || row.id || row.modelId || row.model_id,
    )
    if (!id || !/^[\w][\w.:/-]*$/.test(id)) continue
    const name = stripZeroWidth(
      typeof row === 'string' ? id : row.displayName || row.name || row.model_name || row.label || id,
    )
    const match =
      provider === 'agy' && id.match(/^(.+)-(none|minimal|low|medium|high|xhigh|max|ultra)$/i)
    const baseId = match ? match[1] : id
    const key = baseId.toLowerCase()
    const suffix = match ? match[2].toLowerCase() : ''
    const item = models.get(key) || {
      id,
      baseId,
      label: match ? name.replace(/\s+\((none|minimal|low|medium|high|xhigh|extra high|max|ultra)\)$/i, '') : name,
      levels: [],
      maxEffort: '',
      variants: {},
      default: Boolean(row?.isDefault),
      available: true,
    }
    if (row?.isDefault) item.default = true
    if (match) {
      item.variants[suffix] = id
      item.levels = sortEfforts(Object.keys(item.variants))
      item.maxEffort = item.levels.length ? item.levels[item.levels.length - 1] : ''
      if (!item.variants.high && item.variants[item.maxEffort]) {
        item.id = item.variants[item.maxEffort]
      } else if (item.variants.high) {
        item.id = item.variants.high
      }
    } else {
      const maximum = ALL_EFFORTS.indexOf(String(row?.maxEffort || row?.max_effort || '').toLowerCase())
      const extracted = extractSupportedLevels(provider, row).filter(level =>
        (maximum < 0 || ALL_EFFORTS.indexOf(level) <= maximum) && (provider !== 'github' || level !== 'ultra'))
      if (extracted.length || !item.levels.length) {
        item.levels = sortEfforts([...item.levels, ...extracted])
        item.maxEffort = item.levels.length ? item.levels[item.levels.length - 1] : ''
      }
    }
    models.set(key, item)
  }
  return [...models.values()]
}

function parseActivity(provider, line) {
  let e
  try {
    e = JSON.parse(line)
  } catch {
    return ''
  }
  if (!e || typeof e !== 'object') return ''
  if (provider === 'codex') {
    const verb = {
      command_execution: 'Command',
      file_change: 'File change',
      web_search: 'Web search',
      mcp_tool_call: 'Tool call',
      agent_message: 'Response',
    }[e.item?.type]
    if (verb && ['item.started', 'item.completed'].includes(e.type)) {
      return (
        verb +
        (e.type === 'item.started' ? ' started' : e.item.status === 'failed' ? ' failed' : ' completed')
      )
    }
  }
  if (provider === 'agy' && e.step_update) {
    const s = e.step_update
    if (!s.step_type || (s.text_delta && !s.duration_seconds)) return ''
    return (s.step_type + ' - ' + s.state)
      .replace(/CORTEX_STEP_(TYPE|STATUS)_/g, '')
      .replaceAll('_', ' ')
      .toLowerCase()
      .slice(0, 90)
  }
  if (provider === 'github' && e.type) {
    if (e.type === 'tool.execution_start') return 'Tool started'
    if (e.type === 'tool.execution_complete') return 'Tool completed'
    if (e.type === 'assistant.message') return 'Response ready'
  }
  return ''
}

module.exports = {
  EFFORTS,
  ALL_EFFORTS,
  EFFORT_LABELS,
  getEffortLabel,
  clampEffortToModel,
  stripZeroWidth,
  redactSecrets,
  extractEmail,
  extractErrorText,
  isQuotaError,
  isAuthError,
  isNetworkError,
  classifyError,
  formatError,
  kiroWindows,
  parseOutput,
  isModelAvailable,
  normalizeModels,
  parseActivity,
}
