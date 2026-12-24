function parseFiniteNonNegative(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null
  if (typeof raw === 'string' && !raw.trim()) return null
  const num = Number(raw)
  if (!Number.isFinite(num) || num < 0) return null
  return num
}

function nowMs() {
  return Date.now()
}

function elapsedMs(startedAt) {
  const start = parseFiniteNonNegative(startedAt)
  if (start === null || start === 0) return 0
  return Math.max(0, Date.now() - start)
}

function formatDuration(durationMs) {
  const ms = parseFiniteNonNegative(durationMs) ?? 0
  const roundedMs = Math.round(ms)
  if (roundedMs < 1000) return roundedMs + 'ms'
  const roundedTenths = Math.round(ms / 100)
  if (roundedTenths < 600) return (roundedTenths / 10).toFixed(1) + 's'
  const totalSecs = roundedTenths === 600 ? 60 : Math.floor(ms / 1000)
  const mins = Math.floor(totalSecs / 60)
  const rem = totalSecs % 60
  return mins + 'm ' + String(rem).padStart(2, '0') + 's'
}

module.exports = {
  nowMs,
  elapsedMs,
  formatDuration,
}
