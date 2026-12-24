const fs = require('node:fs')
const path = require('node:path')
const { createShortcuts } = require('./create_shortcut.cjs')
const { assertInside, resolvePaths, migrateReleaseData } = require('../Storage/paths.cjs')

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const WSL_ALLOWED_FILES = new Set(['wslBridge.cjs', 'setup.sh', 'login.sh'])
const EXCLUDED_SEGMENT_RE = /(^|\/)(History|User_Data|Data|Agents|Agents_Pvt|__pycache__|\.[^/]+)(\/|$)/i
const EXCLUDED_SECRET_RE = /(^|\/)(\.env(\..+)?|auth\.json|credentials\.json|.*\.env|.*\.pem|.*\.key|.*\.pfx|.*\.p12|.*\.map|.*\.tmp|.*\.pyc|.*\.log)$/i

function isRegularFile(filePath) {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
  return Boolean(stat && stat.isFile() && !stat.isSymbolicLink())
}

function shouldInclude(rawFile) {
  if (!rawFile) return true
  const normalized = String(rawFile).replace(/\\/g, '/')
  if (normalized.split('/').includes('..')) return false
  if (EXCLUDED_SEGMENT_RE.test(normalized) || EXCLUDED_SECRET_RE.test(normalized)) return false
  if (normalized === '/package.json') return true
  if (/^\/Versions(\/(check\.cjs|source\.json))?$/.test(normalized)) return true
  if (/^\/dist(?:\/(?:index\.html|uranium\.png|GUI(?:\/App(?:\/splash\.html)?)?|assets(?:\/[\w.-]+\.(?:js|css|woff2|webm|svg|png))?))?$/.test(normalized)) return true
  if (/^\/Images(\/Logo(\/uranium\.ico)?)?$/.test(normalized)) return true
  if (/^\/WSL(\/(wslBridge\.cjs|setup\.sh|login\.sh))?$/.test(normalized)) return true
  if (/^\/Backend(\/(Main|Engine|Providers|Storage|Bridge)(\/[\w-]+\.cjs)?)?$/.test(normalized)) {
    return true
  }
  return false
}

function copyExternalResources(folder) {
  const resourcesDir = path.join(folder, 'resources')
  const nativeExe = path.join(REPO_ROOT, 'Backend', 'Native', 'silent_runner.exe')
  if (isRegularFile(nativeExe)) {
    const destNative = path.join(resourcesDir, 'Backend', 'Native')
    fs.mkdirSync(destNative, { recursive: true })
    fs.copyFileSync(nativeExe, path.join(destNative, 'silent_runner.exe'))
  }
  const { PROVIDERS } = require('../Providers/catalog.cjs')
  const seeds = ['common_auth.py', ...PROVIDERS.flatMap(({ agentDataDir }) =>
    ['Signin.py', 'Task.md'].map((file) => path.join(agentDataDir, 'Agent_1', file)),
  )]
  for (const seed of seeds) {
    const src = assertInside(REPO_ROOT, path.join('Agents', seed))
    if (!isRegularFile(src)) throw Error('Missing provider template: ' + seed)
    const dest = path.join(resourcesDir, 'Agents', seed)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
  }
  const wslSrcDir = path.join(REPO_ROOT, 'WSL')
  if (fs.existsSync(wslSrcDir)) {
    const destWsl = path.join(resourcesDir, 'WSL')
    fs.mkdirSync(destWsl, { recursive: true })
    for (const fileName of WSL_ALLOWED_FILES) {
      const src = path.join(wslSrcDir, fileName)
      if (!isRegularFile(src)) continue
      fs.copyFileSync(src, path.join(destWsl, fileName))
    }
  }
}

function verifyRuntime(folder) {
  const distDir = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist')
  const required = fs
    .readdirSync(distDir)
    .map((entry) => (entry === 'electron.exe' ? 'Uranium.exe' : entry))
  const missing = required.filter((entry) => !fs.existsSync(path.join(folder, entry)))
  if (!fs.existsSync(path.join(folder, 'resources', 'app.asar'))) missing.push('resources/app.asar')
  if (!fs.existsSync(path.join(folder, 'resources', 'Agents'))) missing.push('resources/Agents')
  if (!fs.existsSync(path.join(folder, 'resources', 'WSL', 'wslBridge.cjs'))) {
    missing.push('resources/WSL/wslBridge.cjs')
  }
  if (!fs.existsSync(path.join(folder, 'resources', 'Backend', 'Native', 'silent_runner.exe'))) {
    missing.push('resources/Backend/Native/silent_runner.exe')
  }
  if (missing.length) throw Error('Packaged runtime missing files: ' + missing.join(', '))
}

async function buildPackage() {
  const pkg = require(path.join(REPO_ROOT, 'package.json'))
  const { packager } = await import('@electron/packager')
  const paths = resolvePaths({ appRoot: REPO_ROOT })
  const backup = migrateReleaseData(paths)
  if (backup) console.log('Previous user files preserved in', backup)
  const previous = assertInside(REPO_ROOT, path.relative(REPO_ROOT, paths.releaseDir))
  if (fs.existsSync(previous)) {
    const runtime = new Set(fs.readdirSync(path.join(REPO_ROOT, 'node_modules', 'electron', 'dist')))
    runtime.add('Uranium.exe')
    const unknown = fs.readdirSync(previous, { withFileTypes: true })
      .filter(entry => entry.isSymbolicLink() || !runtime.has(entry.name))
    if (unknown.length) throw Error('Unrecognized files in release folder. Move them before packaging: ' +
      unknown.map(entry => entry.name).join(', '))
  }
  const [folder] = await packager({
    dir: REPO_ROOT,
    name: 'Uranium',
    executableName: 'Uranium',
    out: path.join(REPO_ROOT, 'release'),
    platform: 'win32',
    arch: 'x64',
    electronVersion: require(path.join(REPO_ROOT, 'node_modules', 'electron', 'package.json')).version,
    electronZipDir: process.env.URANIUM_ELECTRON_ZIP_DIR || undefined,
    icon: path.join(REPO_ROOT, 'Images', 'Logo', 'uranium.ico'),
    asar: true,
    overwrite: true,
    prune: false,
    ignore: (file) => !shouldInclude(file),
    win32metadata: {
      CompanyName: 'FerroFy',
      ProductName: 'Uranium',
      FileDescription: 'Uranium multi-agent workspace',
    },
  })
  copyExternalResources(folder)
  verifyRuntime(folder)
  console.log('Packaged:', folder)
  if (process.platform === 'win32' && process.env.URANIUM_SKIP_SHORTCUTS !== '1') {
    const shortcuts = createShortcuts({
      rootDir: REPO_ROOT,
      exePath: path.resolve(folder, 'Uranium.exe'),
      workDir: path.resolve(folder),
      iconPath: path.join(REPO_ROOT, 'Images', 'Logo', 'uranium.ico'),
      version: pkg.version,
    })
    for (const sc of shortcuts) console.log('Shortcut:', sc)
  }
  return folder
}

if (require.main === module) {
  buildPackage().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}

module.exports = { buildPackage, shouldInclude, copyExternalResources, verifyRuntime }
