const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_DELAYS_MS = [10, 20, 40, 80, 120]
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4))

function sha256(content) {
  return createHash('sha256').update(content).digest('hex')
}

function sleepSync(ms) {
  try {
    Atomics.wait(SLEEP_BUFFER, 0, 0, ms)
  } catch {}
}

function assertNotSymlink(filePath) {
  const parent = fs.lstatSync(path.dirname(filePath), { throwIfNoEntry: false })
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
  if (parent?.isSymbolicLink() || stat?.isSymbolicLink()) {
    throw Error('Symbolic links are not allowed.')
  }
  if (stat && (!stat.isFile() || stat.nlink > 1)) throw Error('Expected an unlinked regular file.')
  return stat
}

function renameWithRetry(tempPath, filePath) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      assertNotSymlink(filePath)
      fs.renameSync(tempPath, filePath)
      return
    } catch (err) {
      if (!RETRYABLE_RENAME_CODES.has(err?.code) || attempt >= RENAME_DELAYS_MS.length) {
        throw err
      }
      if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
        try {
          const stat = assertNotSymlink(filePath)
          if (stat?.isFile()) {
            fs.chmodSync(filePath, (stat.mode & 0o600) | 0o200)
          }
        } catch {}
      }
      sleepSync(RENAME_DELAYS_MS[attempt])
    }
  }
}

function writeTextAtomic(filePath, text) {
  assertNotSymlink(filePath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = filePath + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    fs.writeFileSync(tempPath, String(text ?? ''), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    renameWithRetry(tempPath, filePath)
  } catch (err) {
    try {
      fs.unlinkSync(tempPath)
    } catch {}
    throw err
  }
}

function writeJsonAtomic(filePath, value) {
  const json = JSON.stringify(value, null, 2)
  if (json === undefined) throw TypeError('Cannot serialize undefined as JSON.')
  writeTextAtomic(filePath, json)
}

function readTextSafe(filePath, fallback = '') {
  try {
    if (!assertNotSymlink(filePath)) return fallback
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return fallback
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = readTextSafe(filePath, null)
    if (raw === null) return fallback
    const cleaned = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    return JSON.parse(cleaned)
  } catch {
    return fallback
  }
}

module.exports = {
  sha256,
  writeTextAtomic,
  writeJsonAtomic,
  readTextSafe,
  readJsonSafe,
}
