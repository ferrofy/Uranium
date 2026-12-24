const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

function isRegularFile(filePath) {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false })
  return Boolean(stat && stat.isFile() && !stat.isSymbolicLink())
}

function readVersion(rootDir, override) {
  let raw = override
  if (!raw) {
    try {
      const text = fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')
      raw = JSON.parse(text)?.version
    } catch {}
  }
  return String(raw || '').replace(/[\r\n\x00-\x1f]/g, '').trim() || '1.0.0'
}

function createShortcuts(options = {}) {
  if (process.platform !== 'win32') return []
  const rootDir = path.resolve(options.rootDir || path.join(__dirname, '..', '..'))
  const exePath = path.resolve(options.exePath || path.join(rootDir, 'release', 'Uranium-win32-x64', 'Uranium.exe'))
  const workDir = path.resolve(options.workDir || path.dirname(exePath))
  const iconPath = path.resolve(options.iconPath || path.join(rootDir, 'Images', 'Logo', 'uranium.ico'))
  const version = readVersion(rootDir, options.version)
  if (!isRegularFile(exePath)) {
    throw Error('Executable not found: ' + exePath)
  }
  const effectiveWorkDir = fs.existsSync(workDir) ? workDir : path.dirname(exePath)
  const script = [
    '$ws = New-Object -ComObject WScript.Shell',
    "$desktop = [Environment]::GetFolderPath('Desktop')",
    '$targets = @()',
    'if ($desktop -and (Test-Path -LiteralPath $desktop)) { $targets += (Join-Path $desktop "Uranium.lnk") }',
    'if ($env:URANIUM_ROOT -and (Test-Path -LiteralPath $env:URANIUM_ROOT)) { $targets += (Join-Path $env:URANIUM_ROOT "Uranium.lnk") }',
    'foreach ($dest in $targets) {',
    '  $sc = $ws.CreateShortcut($dest)',
    '  $sc.TargetPath = $env:URANIUM_APP_PATH',
    '  $sc.WorkingDirectory = $env:URANIUM_WORK_DIR',
    '  $sc.Description = "Uranium v" + $env:URANIUM_VERSION',
    '  $sc.IconLocation = $env:URANIUM_ICON_PATH + ",0"',
    '  $sc.WindowStyle = 1',
    '  $sc.Save()',
    '  Write-Output $dest',
    '}',
  ].join('\n')
  const output = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        URANIUM_ROOT: rootDir,
        URANIUM_APP_PATH: exePath,
        URANIUM_WORK_DIR: effectiveWorkDir,
        URANIUM_ICON_PATH: isRegularFile(iconPath) ? iconPath : exePath,
        URANIUM_VERSION: version,
      },
    },
  )
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

if (require.main === module) {
  const created = createShortcuts({
    exePath: process.argv[2],
    iconPath: process.argv[3],
  })
  for (const item of created) console.log('Shortcut:', item)
}

module.exports = { createShortcuts }
