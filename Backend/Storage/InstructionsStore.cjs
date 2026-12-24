const fs = require('node:fs')
const path = require('node:path')
const { PROVIDERS, getProviderByKeyOrDir, makeAgentKey } = require('../Providers/catalog.cjs')
const { readJsonSafe, writeJsonAtomic, readTextSafe, writeTextAtomic } = require('./fsAtomic.cjs')
const { assertInside } = require('./paths.cjs')

const MAX_BYTES = 64 * 1024
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

function stripMdExt(value) {
  return String(value ?? '').trim().replace(/\.md$/i, '')
}

function validateUtf8Buffer(buffer) {
  if (buffer.byteLength > MAX_BYTES) {
    throw Error('Instruction file exceeds 64 KB limit.')
  }
  if (buffer.includes(0)) {
    throw Error('Instruction file must be valid UTF-8 text.')
  }
  try {
    return utf8Decoder.decode(buffer).replace(/^\uFEFF/, '')
  } catch {
    throw Error('Instruction file must be valid UTF-8 text.')
  }
}

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key)
}

function isUncPath(value) {
  return /^(\\\\|\/\/)/.test(String(value ?? ''))
}

function readLocalMdFile(localPath) {
  const raw = String(localPath ?? '').trim()
  if (!raw || raw.includes('\0') || !path.isAbsolute(raw)) {
    throw Error('Select an absolute path to a .md file.')
  }
  if (isUncPath(raw)) {
    throw Error('Network paths are not supported for instruction files.')
  }
  const resolved = path.resolve(raw)
  if (isUncPath(resolved)) {
    throw Error('Network paths are not supported for instruction files.')
  }
  if (path.extname(resolved).toLowerCase() !== '.md') {
    throw Error('Only .md instruction files are supported.')
  }
  let lstat
  try {
    lstat = fs.lstatSync(resolved)
  } catch {
    throw Error('Instruction file was not found.')
  }
  if (lstat.isSymbolicLink()) {
    throw Error('Symbolic links are not allowed.')
  }
  if (!lstat.isFile()) {
    throw Error('Instruction path must be a regular file.')
  }
  let realPath
  try {
    realPath = fs.realpathSync(resolved)
  } catch {
    throw Error('Instruction file was not found.')
  }
  if (isUncPath(realPath)) {
    throw Error('Network paths are not supported for instruction files.')
  }
  if (path.extname(realPath).toLowerCase() !== '.md') {
    throw Error('Only .md instruction files are supported.')
  }
  let fd
  let stat
  let buffer
  try {
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
    fd = fs.openSync(realPath, flags)
    stat = fs.fstatSync(fd)
    if (!stat.isFile()) {
      throw Error('Instruction path must be a regular file.')
    }
    if (stat.size > MAX_BYTES) {
      throw Error('Instruction file exceeds 64 KB limit.')
    }
    const readBuf = Buffer.allocUnsafe(MAX_BYTES + 1)
    let total = 0
    while (total <= MAX_BYTES) {
      const readCount = fs.readSync(fd, readBuf, total, readBuf.length - total, null)
      if (readCount === 0) break
      total += readCount
    }
    if (total > MAX_BYTES) {
      throw Error('Instruction file exceeds 64 KB limit.')
    }
    buffer = readBuf.subarray(0, total)
  } catch (error) {
    if (
      error &&
      (error.message === 'Instruction path must be a regular file.' ||
        error.message === 'Instruction file exceeds 64 KB limit.')
    ) {
      throw error
    }
    throw Error('Instruction file was not found.')
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {}
    }
  }
  const content = validateUtf8Buffer(buffer)
  return {
    resolvedPath: realPath,
    content,
    size: buffer.byteLength,
    updatedAt: stat.mtime.toISOString(),
  }
}

function resolveProviderInfo(rawId) {
  const cleaned = stripMdExt(rawId).replace(/^All_/i, '').trim()
  if (!cleaned) return null
  return getProviderByKeyOrDir(cleaned)
}

function resolveAgentSpec(rawId) {
  const cleaned = stripMdExt(rawId).replace(/\s+/g, '_').trim()
  if (!cleaned) return null
  const match = cleaned.match(/^(.+?)_(?:Agent_)?(\d+)$/i)
  if (!match) return null
  const info = getProviderByKeyOrDir(match[1])
  if (!info) return null
  const num = Number(match[2])
  if (!Number.isSafeInteger(num) || num < 1) return null
  const agentFolder = 'Agent_' + num
  return {
    info,
    num,
    agentFolder,
    agentKey: makeAgentKey(info, agentFolder),
  }
}

function createInstructionsStore(paths) {
  const instructionsDir = path.join(paths.agentsDataDir, 'Instructions')
  const linksFile = path.join(paths.userDataDir, 'instruction_links.json')

  function ensureDir() {
    fs.mkdirSync(instructionsDir, { recursive: true })
  }

  function loadLinks() {
    const raw = readJsonSafe(linksFile, {})
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  }

  function saveLinks(links) {
    writeJsonAtomic(linksFile, links)
    return links
  }

  function getLinkPath(links, linkKey) {
    if (!hasOwn(links, linkKey)) return ''
    const entry = links[linkKey]
    if (typeof entry === 'string') return entry.trim()
    if (entry && typeof entry === 'object' && typeof entry.linkedPath === 'string') {
      return entry.linkedPath.trim()
    }
    return ''
  }

  function resolveTarget(scope, id, agentMeta) {
    const normalizedScope = String(scope ?? '').trim().toLowerCase()
    if (normalizedScope === 'common') {
      const fileName = 'Common.md'
      return {
        scope: 'common',
        id: 'common',
        fileName,
        label: 'Common (All Agents)',
        filePath: assertInside(instructionsDir, fileName),
        linkKey: 'common',
      }
    }
    if (normalizedScope === 'provider') {
      const info = resolveProviderInfo(id)
      if (!info) throw Error('Unknown provider for instruction scope.')
      const fileName = 'All_' + info.dataDir + '.md'
      return {
        scope: 'provider',
        id: info.provider,
        fileName,
        label: info.name + ' (All Agents)',
        filePath: assertInside(instructionsDir, fileName),
        linkKey: 'provider:' + info.provider,
      }
    }
    if (normalizedScope === 'agent') {
      const spec = resolveAgentSpec(id || agentMeta?.agentKey)
      if (!spec) throw Error('Unknown agent for instruction scope.')
      const fileName = spec.agentKey + '.md'
      return {
        scope: 'agent',
        id: spec.agentKey,
        fileName,
        label: String(agentMeta?.label || spec.info.name + ' Agent ' + spec.num).trim(),
        filePath: assertInside(instructionsDir, fileName),
        linkKey: 'agent:' + spec.agentKey,
      }
    }
    throw Error('Invalid instruction scope.')
  }

  function readManagedStat(filePath) {
    try {
      const stat = fs.lstatSync(filePath)
      if (stat.isSymbolicLink() || !stat.isFile()) return null
      return stat
    } catch {
      return null
    }
  }

  function readEffectiveContent(target, links) {
    const linkedPath = getLinkPath(links, target.linkKey)
    let content = ''
    let updatedAt = null
    let linkMissing = false
    if (linkedPath) {
      try {
        const live = readLocalMdFile(linkedPath)
        content = live.content
        updatedAt = live.updatedAt
        return {
          linkedPath,
          linkMissing: false,
          content,
          size: live.size,
          updatedAt,
        }
      } catch {
        linkMissing = true
      }
    }
    const managedStat = readManagedStat(target.filePath)
    if (managedStat) {
      content = readTextSafe(target.filePath, '').replace(/^\uFEFF/, '')
      updatedAt = managedStat.mtime.toISOString()
    }
    return {
      linkedPath: linkedPath || null,
      linkMissing,
      content,
      size: Buffer.byteLength(content, 'utf8'),
      updatedAt,
    }
  }

  function buildRecord(target, links) {
    const effective = readEffectiveContent(target, links)
    return {
      scope: target.scope,
      id: target.id,
      fileName: target.fileName,
      label: target.label,
      filePath: target.filePath,
      linkedPath: effective.linkedPath,
      linkMissing: effective.linkMissing,
      size: effective.size,
      updatedAt: effective.updatedAt,
      content: effective.content,
    }
  }

  function listScopes(agents = []) {
    ensureDir()
    const links = loadLinks()
    const common = buildRecord(resolveTarget('common'), links)
    const providers = PROVIDERS.map((info) =>
      buildRecord(resolveTarget('provider', info.provider), links),
    )
    const agentRecords = []
    for (const agent of Array.isArray(agents) ? agents : []) {
      if (!agent || typeof agent !== 'object' || !resolveAgentSpec(agent.agentKey)) continue
      const target = resolveTarget('agent', agent.agentKey, agent)
      agentRecords.push(buildRecord(target, links))
    }
    return {
      common,
      providers,
      agents: agentRecords,
    }
  }

  function readInstruction(scope, id) {
    const target = resolveTarget(scope, id)
    const links = loadLinks()
    const effective = readEffectiveContent(target, links)
    return {
      scope: target.scope,
      id: target.id,
      fileName: target.fileName,
      filePath: target.filePath,
      linkedPath: effective.linkedPath,
      linkMissing: effective.linkMissing,
      content: effective.content,
      updatedAt: effective.updatedAt,
    }
  }

  function saveInstruction(scope, id, content, options = {}) {
    const target = resolveTarget(scope, id)
    if (content !== null && content !== undefined && typeof content !== 'string') {
      throw Error('Instruction content must be text.')
    }
    const text = String(content ?? '')
    if (text.includes('\0')) {
      throw Error('Instruction file must be valid UTF-8 text.')
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
      throw Error('Instruction content exceeds 64 KB limit.')
    }
    ensureDir()
    writeTextAtomic(target.filePath, text)
    if (options?.unlink !== false) {
      const links = loadLinks()
      if (hasOwn(links, target.linkKey)) {
        delete links[target.linkKey]
        saveLinks(links)
      }
    }
    return readInstruction(target.scope, target.id)
  }

  function linkLocalFile(scope, id, localPath, mode = 'link') {
    const target = resolveTarget(scope, id)
    const normalizedMode = String(mode || 'link').trim().toLowerCase()
    if (normalizedMode !== 'link' && normalizedMode !== 'copy') {
      throw Error('Mode must be link or copy.')
    }
    const file = readLocalMdFile(localPath)
    ensureDir()
    if (normalizedMode === 'copy') {
      writeTextAtomic(target.filePath, file.content)
      const links = loadLinks()
      if (hasOwn(links, target.linkKey)) {
        delete links[target.linkKey]
        saveLinks(links)
      }
      return readInstruction(target.scope, target.id)
    }
    const links = loadLinks()
    links[target.linkKey] = {
      linkedPath: file.resolvedPath,
      updatedAt: new Date().toISOString(),
    }
    saveLinks(links)
    return readInstruction(target.scope, target.id)
  }

  function unlinkLocalFile(scope, id) {
    const target = resolveTarget(scope, id)
    const links = loadLinks()
    if (hasOwn(links, target.linkKey)) {
      delete links[target.linkKey]
      saveLinks(links)
    }
    return readInstruction(target.scope, target.id)
  }

  function resolveForAgent(agent) {
    const links = loadLinks()
    const layers = [{ tier: 'common', target: resolveTarget('common') }]
    let providerHint = agent?.provider || agent?.dataDir || agent?.agentDataDir || ''
    let agentSpec = null
    if (agent?.agentKey) {
      agentSpec = resolveAgentSpec(agent.agentKey)
      if (!providerHint && agentSpec) providerHint = agentSpec.info.provider
    }
    const providerInfo = resolveProviderInfo(providerHint)
    if (providerInfo) {
      layers.push({ tier: 'provider', target: resolveTarget('provider', providerInfo.provider) })
    }
    if (agentSpec) {
      layers.push({ tier: 'agent', target: resolveTarget('agent', agentSpec.agentKey, agent) })
    }
    const out = []
    for (const layer of layers) {
      const effective = readEffectiveContent(layer.target, links)
      const trimmed = effective.content.trim()
      if (!trimmed) continue
      out.push({
        tier: layer.tier,
        fileName: layer.target.fileName,
        content: trimmed,
      })
    }
    return out
  }

  return {
    instructionsDir,
    linksFile,
    listScopes,
    readInstruction,
    saveInstruction,
    linkLocalFile,
    unlinkLocalFile,
    resolveForAgent,
  }
}

module.exports = { createInstructionsStore }
