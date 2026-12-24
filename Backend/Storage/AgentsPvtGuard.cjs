const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { sha256, readTextSafe, writeTextAtomic } = require('./fsAtomic.cjs')
const { safeSegment, assertInside } = require('./paths.cjs')
const { redactSecrets } = require('./InterAgentLog.cjs')

function keyId(value) {
  const str = String(value ?? '')
  return process.platform === 'win32' ? str.toLowerCase() : str
}

function dirId(chatDir) {
  const resolved = path.resolve(String(chatDir || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function writeBufferAtomic(filePath, buffer) {
  const existing = fs.lstatSync(filePath, { throwIfNoEntry: false })
  if (existing && (!existing.isFile() || existing.nlink > 1)) {
    throw Error('Unsafe private note path.')
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tempPath = filePath + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(tempPath, buffer, { flag: 'wx', mode: 0o600 })
  try {
    if (existing && existing.isFile()) {
      try {
        fs.chmodSync(filePath, 0o600)
      } catch {}
    }
    fs.renameSync(tempPath, filePath)
  } catch (error) {
    try {
      fs.unlinkSync(tempPath)
    } catch {}
    throw error
  }
}

function pvtDirPath(chatDir) {
  return assertInside(chatDir, 'Agents_Pvt')
}

function agentFilePath(chatDir, agentKey) {
  if (typeof agentKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(agentKey)) {
    throw Error('Invalid agent key.')
  }
  return assertInside(pvtDirPath(chatDir), safeSegment(agentKey) + '.md')
}

function createAgentsPvtGuard({ protectFile } = {}) {
  const activeByDir = new Map()

  const getDirState = (chatDir) => {
    const id = dirId(chatDir)
    let state = activeByDir.get(id)
    if (!state) {
      state = { owners: new Map(), snapshots: new Set() }
      activeByDir.set(id, state)
    }
    return { id, state }
  }

  const isOwnedByOther = (chatDir, fileName, excludeFileKey = '') => {
    const state = activeByDir.get(dirId(chatDir))
    if (!state) return false
    const fk = keyId(fileName)
    if (fk === excludeFileKey) return false
    return (state.owners.get(fk) || 0) > 0
  }

  const isGuardedByOther = (chatDir, fileName, excludeSnapshot) => {
    const state = activeByDir.get(dirId(chatDir))
    if (!state) return false
    const fk = keyId(fileName)
    for (const snap of state.snapshots) {
      if (snap === excludeSnapshot) continue
      for (const name of snap.files.keys()) {
        if (keyId(name) === fk) return true
      }
    }
    return false
  }

  const applyLock = async (filePath, locked) => {
    const current = fs.lstatSync(filePath, { throwIfNoEntry: false })
    if (!current?.isFile() || current.nlink > 1) return
    if (typeof protectFile === 'function') {
      try {
        if (await protectFile(filePath, locked) !== false) return
      } catch {}
    }
    try {
      const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
      if (stat?.isFile() && stat.nlink === 1) fs.chmodSync(filePath, locked ? 0o400 : 0o600)
    } catch {}
  }

  function ensureDir(chatDir) {
    const dir = assertInside(chatDir, 'Agents_Pvt')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  }

  function listDiskFiles(chatDir) {
    const dir = ensureDir(chatDir)
    const files = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      try {
        const filePath = assertInside(dir, entry.name)
        const stat = fs.lstatSync(filePath)
        if (stat.nlink > 1) continue
        files.push({
          agentKey: entry.name.slice(0, -3),
          fileName: entry.name,
          size: stat.size,
          updatedAt: stat.mtime.toISOString(),
        })
      } catch {}
    }
    return files.sort((a, b) => a.agentKey.localeCompare(b.agentKey))
  }

  function listAllAgents(chatDir, registeredAgents = []) {
    const dir = ensureDir(chatDir)
    const diskFiles = listDiskFiles(chatDir)
    const diskMap = new Map(diskFiles.map((item) => [keyId(item.agentKey), item]))
    const seen = new Set()
    const entries = []
    for (const raw of Array.isArray(registeredAgents) ? registeredAgents : []) {
      const meta = typeof raw === 'string' ? { agentKey: raw } : raw
      if (!meta || typeof meta.agentKey !== 'string' || !meta.agentKey.trim()) continue
      const safeKey = safeSegment(meta.agentKey, 'agent')
      const normKey = keyId(safeKey)
      if (seen.has(normKey)) continue
      seen.add(normKey)
      const disk = diskMap.get(normKey) || diskMap.get(keyId(meta.agentKey)) || null
      if (disk) seen.add(keyId(disk.agentKey))
      const content = disk ? readTextSafe(assertInside(dir, disk.fileName), '') : ''
      const empty = !content.trim()
      entries.push({
        agentKey: meta.agentKey,
        name: meta.label || meta.name || meta.agentKey,
        provider: meta.provider || '',
        color: meta.color || '',
        runtime: meta.runtime || 'windows',
        fileName: disk ? disk.fileName : safeKey + '.md',
        size: disk ? disk.size : 0,
        updatedAt: disk ? disk.updatedAt : null,
        content,
        empty,
      })
    }
    for (const disk of diskFiles) {
      if (seen.has(keyId(disk.agentKey))) continue
      seen.add(keyId(disk.agentKey))
      const content = readTextSafe(assertInside(dir, disk.fileName), '')
      entries.push({
        agentKey: disk.agentKey,
        name: disk.agentKey,
        provider: '',
        color: '',
        runtime: 'windows',
        fileName: disk.fileName,
        size: disk.size,
        updatedAt: disk.updatedAt,
        content,
        empty: !content.trim(),
      })
    }
    return entries
  }

  function listFiles(chatDir, registeredAgents) {
    if (Array.isArray(registeredAgents)) {
      return listAllAgents(chatDir, registeredAgents)
    }
    return listDiskFiles(chatDir)
  }

  function readFile(chatDir, targetAgentKey) {
    const filePath = agentFilePath(chatDir, targetAgentKey)
    return readTextSafe(filePath, '')
  }

  async function writeFile(chatDir, ownerAgentKey, actorAgentKey, content, isAlive = () => true) {
    if (
      typeof ownerAgentKey !== 'string' ||
      typeof actorAgentKey !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(ownerAgentKey) ||
      ownerAgentKey !== actorAgentKey
    ) {
      throw Error(
        'Access denied: ' +
          String(actorAgentKey || 'unknown') +
          ' cannot edit Agents_Pvt/' +
          String(ownerAgentKey || 'unknown') +
          '.md',
      )
    }
    if (!isAlive()) throw Error('Chat not found.')
    ensureDir(chatDir)
    const filePath = agentFilePath(chatDir, ownerAgentKey)
    const text = redactSecrets(String(content ?? ''))
    const buffer = Buffer.from(text, 'utf8')
    const hash = sha256(buffer)
    await applyLock(filePath, false)
    if (!isAlive()) throw Error('Chat not found.')
    writeTextAtomic(agentFilePath(chatDir, ownerAgentKey), text)
    const state = activeByDir.get(dirId(chatDir))
    if (state) {
      const fileName = path.basename(filePath)
      const fk = keyId(fileName)
      for (const snap of state.snapshots) {
        const snapOwnerKey = keyId(safeSegment(snap.actorAgentKey, 'agent') + '.md')
        if (snapOwnerKey === fk) continue
        snap.files.set(fileName, {
          filePath,
          hash,
          content: buffer,
        })
      }
    }
    return {
      agentKey: ownerAgentKey,
      path: filePath,
      hash,
    }
  }

  function captureSnapshot(chatDir, actorAgentKey) {
    const dir = ensureDir(chatDir)
    const ownerKey = keyId(safeSegment(actorAgentKey, 'agent') + '.md')
    const files = new Map()
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue
      if (keyId(entry.name) === ownerKey) continue
      const filePath = assertInside(dir, entry.name)
      if (fs.lstatSync(filePath).nlink > 1) throw Error('Hard links are not allowed in private notes.')
      const content = fs.readFileSync(filePath)
      files.set(entry.name, {
        filePath,
        hash: sha256(content),
        content,
      })
    }
    return { chatDir, dir, actorAgentKey, files }
  }

  async function lockForeignFiles(snapshot, isAlive = () => true) {
    for (const fileName of snapshot.files.keys()) {
      if (!isAlive()) return
      if (isOwnedByOther(snapshot.chatDir, fileName)) continue
      await applyLock(assertInside(pvtDirPath(snapshot.chatDir), fileName), true)
    }
  }

  async function unlockForeignFiles(snapshot, isAlive = () => true) {
    for (const fileName of snapshot.files.keys()) {
      if (!isAlive()) return
      if (isGuardedByOther(snapshot.chatDir, fileName, snapshot)) continue
      await applyLock(assertInside(pvtDirPath(snapshot.chatDir), fileName), false)
    }
  }

  async function verifyAndRestore(snapshot, isAlive = () => true) {
    const violations = []
    if (!isAlive()) return violations
    const actorKeys = snapshot.actorAgentKeys || [snapshot.actorAgentKey]
    const owners = new Set(actorKeys.map((key) => keyId(safeSegment(key) + '.md')))
    for (const [fileName, record] of snapshot.files.entries()) {
      if (!isAlive()) return violations
      if (fileName !== path.basename(fileName) || !fileName.endsWith('.md')) throw Error('Invalid private note path.')
      const verifiedDir = pvtDirPath(snapshot.chatDir)
      const targetPath = path.join(verifiedDir, fileName)
      const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false })
      if (!stat) {
        writeBufferAtomic(targetPath, record.content)
        violations.push({ fileName, reason: 'deleted_restored', actor: snapshot.actorAgentKey })
        continue
      }
      if (!stat.isFile() || stat.nlink > 1) {
        if (stat.isDirectory()) {
          fs.renameSync(targetPath, assertInside(verifiedDir, '.blocked-' + randomUUID()))
        } else {
          fs.unlinkSync(targetPath)
        }
        writeBufferAtomic(targetPath, record.content)
        violations.push({ fileName, reason: 'modified_restored', actor: snapshot.actorAgentKey })
        continue
      }
      if (owners.has(keyId(fileName))) continue
      const current = fs.readFileSync(targetPath)
      if (sha256(current) !== record.hash) {
        await applyLock(targetPath, false)
        if (!isAlive()) return violations
        writeBufferAtomic(assertInside(pvtDirPath(snapshot.chatDir), fileName), record.content)
        violations.push({ fileName, reason: 'modified_restored', actor: snapshot.actorAgentKey })
      }
    }
    const verifiedDir = pvtDirPath(snapshot.chatDir)
    if (fs.existsSync(verifiedDir)) {
      for (const entry of fs.readdirSync(verifiedDir, { withFileTypes: true })) {
        if (!isAlive()) return violations
        if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.endsWith('.md')) continue
        if (snapshot.files.has(entry.name)) continue
        if (owners.has(keyId(entry.name)) && entry.isFile()) continue
        if (isOwnedByOther(snapshot.chatDir, entry.name)) continue
        const extraPath = path.join(pvtDirPath(snapshot.chatDir), entry.name)
        await applyLock(extraPath, false)
        if (!isAlive()) return violations
        try {
          fs.unlinkSync(path.join(pvtDirPath(snapshot.chatDir), entry.name))
          violations.push({ fileName: entry.name, reason: 'foreign_created_removed', actor: snapshot.actorAgentKey })
        } catch {}
      }
    }
    return violations
  }

  async function runGuarded(chatDir, actorAgentKey, taskFn) {
    const ownerFile = safeSegment(actorAgentKey, 'agent') + '.md'
    const ownerKey = keyId(ownerFile)
    const { id, state } = getDirState(chatDir)
    const snapshot = captureSnapshot(chatDir, actorAgentKey)
    state.owners.set(ownerKey, (state.owners.get(ownerKey) || 0) + 1)
    state.snapshots.add(snapshot)
    const ownFilePath = agentFilePath(chatDir, actorAgentKey)
    if (fs.existsSync(ownFilePath)) {
      await applyLock(ownFilePath, false)
    }
    await lockForeignFiles(snapshot)
    let verified = false
    try {
      const result = await taskFn()
      const violations = await verifyAndRestore(snapshot)
      verified = true
      return { result, violations }
    } catch (error) {
      if (!verified) {
        try {
          await verifyAndRestore(snapshot)
        } catch {}
      }
      throw error
    } finally {
      state.snapshots.delete(snapshot)
      const nextCount = (state.owners.get(ownerKey) || 1) - 1
      if (nextCount <= 0) state.owners.delete(ownerKey)
      else state.owners.set(ownerKey, nextCount)
      await unlockForeignFiles(snapshot)
      if (!state.owners.size && !state.snapshots.size) activeByDir.delete(id)
    }
  }

  return {
    pvtDirPath,
    agentFilePath,
    listFiles,
    listAllAgents,
    readFile,
    writeFile,
    captureSnapshot,
    lockForeignFiles,
    unlockForeignFiles,
    verifyAndRestore,
    runGuarded,
  }
}

module.exports = { createAgentsPvtGuard, pvtDirPath, agentFilePath }
