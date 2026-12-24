const MAX_DIRECTIVE_BODY = 4000
const MAX_PVT_CHARS = 16000
const MAX_WAITS = 10
const MAX_ASKS = 10
const MAX_HANDOFFS = 10
const TARGET_RE = /^[A-Za-z0-9_-]{1,64}$/
const RESERVED_TARGETS = new Set(['__proto__', 'constructor', 'prototype'])

function blankPreservingNewlines(slice) {
  return slice.replace(/[^\r\n]/g, ' ')
}

function maskCodeSpans(source) {
  const len = source.length
  const out = []
  let i = 0
  let lineStart = true
  let fenceChar = ''
  let fenceLen = 0

  while (i < len) {
    if (lineStart) {
      let j = i
      while (j < len && j - i < 3 && source[j] === ' ') j += 1
      const ch = source[j]
      if (ch === '`' || ch === '~') {
        let k = j
        while (k < len && source[k] === ch) k += 1
        const run = k - j
        if (run >= 3) {
          let lineEnd = source.indexOf('\n', k)
          if (lineEnd === -1) lineEnd = len
          else lineEnd += 1
          if (!fenceChar) {
            const info = source.slice(k, lineEnd)
            if (ch !== '`' || !info.includes('`')) {
              fenceChar = ch
              fenceLen = run
              out.push(blankPreservingNewlines(source.slice(i, lineEnd)))
              i = lineEnd
              lineStart = true
              continue
            }
          } else if (ch === fenceChar && run >= fenceLen && /^[\t ]*\r?\n?$/.test(source.slice(k, lineEnd))) {
            fenceChar = ''
            fenceLen = 0
            out.push(blankPreservingNewlines(source.slice(i, lineEnd)))
            i = lineEnd
            lineStart = true
            continue
          }
        }
      }
      if (fenceChar) {
        let lineEnd = source.indexOf('\n', i)
        if (lineEnd === -1) lineEnd = len
        else lineEnd += 1
        out.push(blankPreservingNewlines(source.slice(i, lineEnd)))
        i = lineEnd
        lineStart = true
        continue
      }
      if (ch === '>') {
        let lineEnd = source.indexOf('\n', i)
        if (lineEnd === -1) lineEnd = len
        else lineEnd += 1
        out.push(blankPreservingNewlines(source.slice(i, lineEnd)))
        i = lineEnd
        lineStart = true
        continue
      }
      let col = 0
      let p = i
      while (p < len && (source[p] === ' ' || source[p] === '\t')) {
        col += source[p] === '\t' ? 4 - (col % 4) : 1
        p += 1
      }
      if (col >= 4 && p < len && source[p] !== '\r' && source[p] !== '\n') {
        let lineEnd = source.indexOf('\n', i)
        if (lineEnd === -1) lineEnd = len
        else lineEnd += 1
        out.push(blankPreservingNewlines(source.slice(i, lineEnd)))
        i = lineEnd
        lineStart = true
        continue
      }
    }

    const ch = source[i]
    if (ch === '`') {
      let k = i
      while (k < len && source[k] === '`') k += 1
      const run = k - i
      let search = k
      let found = -1
      while (search < len) {
        if (source[search] === '\n') {
          let nl = search + 1
          while (nl < len && (source[nl] === ' ' || source[nl] === '\t')) nl += 1
          if (nl < len && (source[nl] === '\n' || source[nl] === '\r')) break
        }
        if (source[search] === '`') {
          let end = search
          while (end < len && source[end] === '`') end += 1
          if (end - search === run) {
            found = end
            break
          }
          search = end
          continue
        }
        search += 1
      }
      if (found !== -1) {
        out.push(blankPreservingNewlines(source.slice(i, found)))
        i = found
        lineStart = false
        continue
      }
      out.push(source.slice(i, k))
      i = k
      lineStart = false
      continue
    }

    out.push(ch)
    lineStart = ch === '\n'
    i += 1
  }

  return out.join('')
}

function isValidTarget(target) {
  return TARGET_RE.test(target) && !RESERVED_TARGETS.has(target)
}

function scanDirectives(source) {
  const matches = []
  if (!source.includes('[[') || !source.includes(']]')) return matches
  const masked = maskCodeSpans(source)
  if (!masked.includes('[[') || !masked.includes(']]')) return matches

  let cursor = 0
  let closeIdx = -1
  let nextOpen = masked.indexOf('[[', 0)
  while (nextOpen !== -1) {
    const openIdx = nextOpen
    if (openIdx < cursor) {
      nextOpen = masked.indexOf('[[', cursor)
      continue
    }
    if (closeIdx < openIdx + 2) {
      closeIdx = masked.indexOf(']]', openIdx + 2)
      if (closeIdx === -1) break
    }
    nextOpen = masked.indexOf('[[', openIdx + 2)
    if (nextOpen !== -1 && nextOpen < closeIdx) {
      continue
    }
    const colonIdx = masked.indexOf(':', openIdx + 2)
    if (colonIdx === -1 || colonIdx >= closeIdx) {
      cursor = openIdx + 2
      continue
    }
    const kind = masked.slice(openIdx + 2, colonIdx)
    const restStart = colonIdx + 1
    if (kind === 'WAIT') {
      const target = source.slice(restStart, closeIdx)
      if (isValidTarget(target)) {
        matches.push({ kind: 'WAIT', start: openIdx, end: closeIdx + 2, target, body: '' })
        cursor = closeIdx + 2
        continue
      }
    } else if (kind === 'ASK' || kind === 'HANDOFF') {
      const rawRest = source.slice(restStart, closeIdx)
      const sepIdx = rawRest.indexOf(':')
      if (sepIdx !== -1) {
        const target = rawRest.slice(0, sepIdx)
        if (isValidTarget(target)) {
          const body = rawRest.slice(sepIdx + 1)
          matches.push({ kind, start: openIdx, end: closeIdx + 2, target, body })
          cursor = closeIdx + 2
          continue
        }
      }
    } else if (kind === 'PVT_WRITE') {
      const body = source.slice(restStart, closeIdx)
      matches.push({ kind: 'PVT_WRITE', start: openIdx, end: closeIdx + 2, target: '', body })
      cursor = closeIdx + 2
      continue
    }
    cursor = openIdx + 2
  }

  return matches
}

function parseDirectives(text) {
  const source = String(text ?? '')
  const waits = []
  const asks = []
  const handoffs = []
  let pvtWrite = null

  for (const item of scanDirectives(source)) {
    if (item.kind === 'WAIT') {
      if (waits.length < MAX_WAITS && !waits.includes(item.target)) waits.push(item.target)
    } else if (item.kind === 'ASK') {
      const question = item.body.trim().slice(0, MAX_DIRECTIVE_BODY)
      if (question && asks.length < MAX_ASKS) asks.push({ target: item.target, question })
    } else if (item.kind === 'HANDOFF') {
      const note = item.body.trim().slice(0, MAX_DIRECTIVE_BODY)
      if (note && handoffs.length < MAX_HANDOFFS) handoffs.push({ target: item.target, note })
    } else if (item.kind === 'PVT_WRITE' && pvtWrite === null) {
      const note = item.body.trim().slice(0, MAX_PVT_CHARS)
      if (note) pvtWrite = note
    }
  }

  return {
    waits,
    asks,
    handoffs,
    pvtWrite,
  }
}

function stripDirectives(text) {
  const source = String(text ?? '')
  const matches = scanDirectives(source)
  if (!matches.length) return source.trim()
  let result = source
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    result = result.slice(0, matches[i].start) + result.slice(matches[i].end)
  }
  return result.trim()
}

module.exports = {
  parseDirectives,
  stripDirectives,
}
