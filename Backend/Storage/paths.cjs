const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const { randomBytes } = require('node:crypto')

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

function cleanSegment(value) {
  const cleaned = String(value ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/\.+$/g, '')
    .slice(0, 64)
    .replace(/[\s.]+$/g, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return ''
  if (WINDOWS_RESERVED_RE.test(cleaned)) return ('_' + cleaned).slice(0, 64)
  return cleaned
}

function safeSegment(value, fallback = 'item') {
  return cleanSegment(value) || cleanSegment(fallback) || 'item'
}

function resolveRealBase(resolvedBase) {
  let probe = resolvedBase
  const suffix = []
  while (true) {
    try {
      const realAncestor = fs.realpathSync(probe)
      return suffix.length ? path.join(realAncestor, ...suffix.reverse()) : realAncestor
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err
      const parent = path.dirname(probe)
      if (parent === probe) return resolvedBase
      suffix.push(path.basename(probe))
      probe = parent
    }
  }
}

function assertInside(baseDir, relPath) {
  if (typeof baseDir !== 'string' || !baseDir || baseDir.includes('\0')) {
    throw Error('Path escapes allowed directory.')
  }
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0') ||
      path.isAbsolute(relPath) || relPath.split(/[\\/]/).includes('..')) {
    throw Error('Path escapes allowed directory.')
  }
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(resolvedBase, relPath)
  const rel = path.relative(resolvedBase, resolvedTarget)
  if (!rel || path.isAbsolute(rel)) {
    throw Error('Path escapes allowed directory.')
  }
  const parts = rel.split(path.sep)
  for (const part of parts) {
    if (!part || part === '..' || /^[. ]+$/.test(part)) {
      throw Error('Path escapes allowed directory.')
    }
    if (process.platform === 'win32' && (part.includes(':') || /[. ]$/.test(part) || WINDOWS_RESERVED_RE.test(part))) {
      throw Error('Path escapes allowed directory.')
    }
  }
  if (fs.lstatSync(resolvedBase, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw Error('Symbolic links are not allowed.')
  }
  const realBase = resolveRealBase(resolvedBase)
  let current = realBase
  let deepestExisting = ''
  for (const part of parts) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (stat.isSymbolicLink()) throw Error('Symbolic links are not allowed.')
    deepestExisting = current
  }
  if (deepestExisting) {
    const realCurrent = fs.realpathSync(deepestExisting)
    const cmpBase = process.platform === 'win32' ? realBase.toLowerCase() : realBase
    const cmpCurrent = process.platform === 'win32' ? realCurrent.toLowerCase() : realCurrent
    const realRel = path.relative(cmpBase, cmpCurrent)
    if (!realRel || path.isAbsolute(realRel) || realRel.split(path.sep).includes('..')) {
      throw Error('Path escapes allowed directory.')
    }
  }
  return path.join(realBase, ...parts)
}

function isDirWritable(dir) {
  let probe = ''
  let created = false
  try {
    fs.mkdirSync(dir, { recursive: true })
    probe = path.join(dir, '.write-probe-' + process.pid + '-' + randomBytes(6).toString('hex'))
    fs.writeFileSync(probe, 'ok', { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    created = true
    return true
  } catch {
    return false
  } finally {
    if (created) {
      try {
        fs.unlinkSync(probe)
      } catch {}
    }
  }
}

function copyMissingTree(srcDir, destDir, include = () => true) {
  if (!fs.existsSync(srcDir)) return
  if (!fs.lstatSync(srcDir).isDirectory() || fs.lstatSync(destDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw Error('Expected regular storage directories without symbolic links.')
  }
  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue
    if (entry.isSymbolicLink() || !include(entry)) continue
    const srcPath = assertInside(srcDir, entry.name)
    const destPath = assertInside(destDir, entry.name)
    if (entry.isDirectory()) {
      copyMissingTree(srcPath, destPath, include)
    } else if (entry.isFile() && !fs.existsSync(destPath)) {
      if (fs.lstatSync(srcPath).nlink > 1) continue
      fs.copyFileSync(srcPath, destPath, fs.constants.COPYFILE_EXCL)
    }
  }
}

function findPortableRoot(exeDir) {
  const resolvedExeDir = path.resolve(exeDir)
  const parent = path.dirname(resolvedExeDir)
  if (path.basename(parent).toLowerCase() === 'release') {
    const repoRoot = path.dirname(parent)
    const pkgPath = path.join(repoRoot, 'package.json')
    let hasUraniumPkg = false
    try {
      const raw = fs.readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, '')
      const pkg = JSON.parse(raw)
      hasUraniumPkg = typeof pkg?.name === 'string' && pkg.name.toLowerCase() === 'uranium'
    } catch {}
    const hasMarkers =
      hasUraniumPkg ||
      fs.existsSync(path.join(repoRoot, 'History')) ||
      fs.existsSync(path.join(repoRoot, 'User_Data'))
    if (hasMarkers) return repoRoot
  }
  return resolvedExeDir
}

function resolvePaths(options = {}) {
  const isPackaged = Boolean(options.isPackaged)
  const appRoot = path.resolve(options.appRoot || path.join(__dirname, '..', '..'))
  const resourcesRoot = path.resolve(
    options.resourcesRoot || (isPackaged && process.resourcesPath ? process.resourcesPath : appRoot),
  )
  const overrideRoot = options.rootDir ? path.resolve(options.rootDir) : ''
  let writableRoot = overrideRoot
  let releaseDir = ''
  if (!writableRoot) {
    if (!isPackaged) {
      writableRoot = appRoot
      releaseDir = path.join(appRoot, 'release', 'Uranium-win32-x64')
    } else {
      const exeDir = path.dirname(path.resolve(options.execPath || process.execPath))
      const portableRoot = findPortableRoot(exeDir)
      const fallbackUserData = path.resolve(
        options.userDataDir || path.join(process.env.APPDATA || os.homedir(), 'Uranium'),
      )
      writableRoot = isDirWritable(portableRoot) ? portableRoot : fallbackUserData
      if (portableRoot !== exeDir && writableRoot === portableRoot) releaseDir = exeDir
    }
  }
  const agentsDataDir = releaseDir
    ? path.join(writableRoot, '.uranium', 'Agents')
    : path.join(writableRoot, 'Agents')
  const dataDir = path.join(writableRoot, 'Data')
  const historyDir = path.join(writableRoot, 'History')
  const userDataDir = path.join(writableRoot, 'User_Data')
  const userSettingsDir = path.join(userDataDir, 'user_settings')
  const seedAgentsDataDir = path.join(resourcesRoot, 'Agents')
  const wslCandidates = [
    path.join(resourcesRoot, 'WSL'),
    path.join(appRoot, 'WSL'),
  ]
  const wslDir = wslCandidates.find((item) => fs.existsSync(item)) || wslCandidates[0]
  const nativeCandidates = [
    path.join(resourcesRoot, 'Backend', 'Native', 'silent_runner.exe'),
    path.join(appRoot, 'Backend', 'Native', 'silent_runner.exe'),
  ]
  const silentRunnerExe = nativeCandidates.find((item) => fs.existsSync(item)) || nativeCandidates[0]
  return {
    isPackaged,
    appRoot,
    resourcesRoot,
    releaseDir,
    writableRoot,
    seedAgentsDataDir,
    agentsDataDir,
    dataDir,
    historyDir,
    userDataDir,
    userSettingsDir,
    wslDir,
    silentRunnerExe,
    agentsRegistryFile: path.join(userDataDir, 'agents_registry.json'),
    agentsStateFile: path.join(userDataDir, 'agents_state.json'),
    userProfileFile: path.join(userDataDir, 'user_profile.json'),
    workspaceSettingsFile: path.join(userDataDir, 'workspace_settings.json'),
    projectsFile: path.join(userDataDir, 'projects.json'),
  }
}

function migrateReleaseData(paths) {
  if (!paths.releaseDir) return null
  const { importLegacyRelease } = require('./releaseMigration.cjs')
  return importLegacyRelease(paths)
}

function ensureBaseDirs(paths) {
  for (const dir of [
    paths.agentsDataDir,
    paths.dataDir,
    paths.historyDir,
    paths.userDataDir,
    paths.userSettingsDir || path.join(paths.userDataDir, 'user_settings'),
  ]) {
    const target = assertInside(paths.writableRoot, path.relative(paths.writableRoot, dir))
    fs.mkdirSync(target, { recursive: true, mode: 0o700 })
  }
  migrateReleaseData(paths)
  if (
    paths.seedAgentsDataDir !== paths.agentsDataDir &&
    fs.existsSync(paths.seedAgentsDataDir)
  ) {
    copyMissingTree(paths.seedAgentsDataDir, paths.agentsDataDir)
  }
}

module.exports = {
  safeSegment,
  assertInside,
  isDirWritable,
  copyMissingTree,
  findPortableRoot,
  resolvePaths,
  migrateReleaseData,
  ensureBaseDirs,
}
