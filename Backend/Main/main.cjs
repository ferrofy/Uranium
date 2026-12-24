const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, net, session } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const wsl = require('../../WSL/wslBridge.cjs')
const { checkVersion } = require('../../Versions/check.cjs')

const pkg = require('../../package.json')
const appVersion = String(pkg?.version || '').trim() || '1.0.0'
const indexHtmlPath = path.resolve(__dirname, '..', '..', 'dist', 'index.html')
const splashHtmlPath = path.resolve(__dirname, '..', '..', 'dist', 'GUI', 'App', 'splash.html')
const iconPath = path.resolve(__dirname, '..', '..', 'Images', 'Logo', 'uranium.ico')
const testDir =
  !app.isPackaged && process.env.URANIUM_TEST_DIR ? path.resolve(process.env.URANIUM_TEST_DIR) : ''

if (testDir) {
  fs.mkdirSync(testDir, { recursive: true })
  app.setPath('userData', testDir)
}

function normalizeFileHref(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'file:') return ''
    parsed.search = ''
    parsed.hash = ''
    return process.platform === 'win32' ? parsed.href.toLowerCase() : parsed.href
  } catch {
    return ''
  }
}

const expectedIndexHref = normalizeFileHref(pathToFileURL(indexHtmlPath).href)

let mainWindow = null
let splash = null
let engine = null
let isQuitting = false
let step = 'Preparing local storage…'
let versionCheck = { status: 'checking', id: 0 }
let versionRetry

function isAllowedSenderFrame(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  if (event.sender !== mainWindow.webContents) return false
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false
  return normalizeFileHref(event.senderFrame.url) === expectedIndexHref
}

function hardenWindowContents(win) {
  win.removeMenu()
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-redirect', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
}

function showProgress(nextStep = step) {
  step = nextStep
  if (splash && !splash.isDestroyed() && !splash.webContents.isLoadingMainFrame()) {
    splash.webContents.send('startup', { step, version: appVersion, status: versionCheck.status })
  }
}

async function refreshVersion() {
  if (isQuitting) return
  clearTimeout(versionRetry)
  const id = versionCheck.id + 1
  versionCheck = { status: 'checking', id }
  showProgress()
  notifyChanged()
  const result = await checkVersion(net)
  if (isQuitting || id !== versionCheck.id) return
  versionCheck = { ...result, id }
  if (result.status === 'server' || result.status === 'offline') {
    versionRetry = setTimeout(() => refreshVersion().catch(() => {}), 60_000)
    versionRetry.unref()
  }
  showProgress()
  notifyChanged()
}

function revealWorkspace() {
  if (!splash || !mainWindow || mainWindow.isDestroyed()) return
  if (!testDir) mainWindow.show()
  const previous = splash
  splash = null
  previous.destroy()
}

function notifyChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('changed')
  }
}

function notifyEvent(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('agent-event', payload)
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    frame: false,
    show: false,
    title: 'Uranium',
    backgroundColor: '#0c0e11',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, '..', 'Bridge', 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: !testDir,
    },
  })
  hardenWindowContents(mainWindow)
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  mainWindow.webContents.on('render-process-gone', () => {
    if (splash) startupFailed(Error('The workspace closed during startup.'))
  })
  return mainWindow.loadFile(indexHtmlPath)
}

function startupFailed(err) {
  if (isQuitting) return
  isQuitting = true
  dialog.showErrorBox('Uranium could not open', String(err?.message || err || 'Startup failed.'))
  app.quit()
}

async function launch() {
  splash = new BrowserWindow({
    width: 480,
    height: 326,
    frame: false,
    resizable: false,
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    title: 'Opening Uranium',
    backgroundColor: '#0c0e11',
    webPreferences: {
      preload: path.join(__dirname, 'splash.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })
  hardenWindowContents(splash)
  splash.webContents.on('render-process-gone', () => {
    if (splash && !isQuitting) startupFailed(Error('The startup screen closed unexpectedly.'))
  })
  splash.on('closed', () => {
    if (splash && !isQuitting) {
      isQuitting = true
      app.quit()
    }
  })
  const loading = splash.loadFile(splashHtmlPath)
  refreshVersion().catch(() => {})
  await loading
  if (!splash || splash.isDestroyed() || isQuitting) return
  if (!testDir) splash.show()
  showProgress()

  const { resolvePaths } = require('../Storage/paths.cjs')
  const { createAgentEngine } = require('../Engine/AgentEngine.cjs')
  const { createIpcHandler } = require('../Bridge/ipcHandlers.cjs')
  const { isAllowedExternalUrl } = require('../Bridge/loginUrls.cjs')
  if (!testDir && process.platform === 'win32') await wsl.observeWslStartup()
  if (isQuitting) return
  const paths = resolvePaths({
    isPackaged: app.isPackaged,
    appRoot: path.resolve(__dirname, '..', '..'),
    resourcesRoot: app.isPackaged ? process.resourcesPath : undefined,
    rootDir: testDir || '',
    userDataDir: app.getPath('userData'),
  })
  showProgress('Detecting installed tools and loading projects…')
  engine = createAgentEngine({
    paths,
    version: appVersion,
    onChanged: notifyChanged,
    onEvent: notifyEvent,
    onOpenUrl: (url) => {
      if (typeof url === 'string' && isAllowedExternalUrl(url)) {
        shell.openExternal(url).catch(() => {})
      }
    },
  })
  const handle = createIpcHandler({
    engine,
    getWindow: () => mainWindow,
    dialog,
    shell,
    clipboard,
    getVersionCheck: () => versionCheck,
    refreshVersion,
    onWorkspaceReady: revealWorkspace,
  })
  ipcMain.handle('uranium', (event, ...args) => {
    if (!isAllowedSenderFrame(event)) {
      throw Error('Only the workspace can call Uranium.')
    }
    return handle(event, ...args)
  })
  showProgress('Loading the workspace and agent settings…')
  const workspace = createMainWindow()
  engine.refreshAll({ rescan: false }).catch(() => {})
  await workspace
}

if (!testDir && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.setAppUserModelId('com.ferrofy.uranium')
  app.on('second-instance', () => {
    const active = splash || mainWindow
    if (!active || active.isDestroyed()) return
    if (!testDir && !active.isVisible()) active.show()
    if (active.isMinimized()) active.restore()
    active.focus()
    refreshVersion().catch(() => {})
  })

  app
    .whenReady()
    .then(() => {
      session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      return launch()
    })
    .catch(startupFailed)
  let cleanedUp = false
  let cleaningUp = false
  app.on('before-quit', (event) => {
    if (cleanedUp) return
    if (cleaningUp) {
      event.preventDefault()
      return
    }
    isQuitting = true
    clearTimeout(versionRetry)
    versionCheck.id += 1
    try {
      engine?.dispose?.()
    } catch {}
    if (testDir || !engine || process.platform !== 'win32') return
    event.preventDefault()
    cleaningUp = true
    wsl.stopWsl().catch(err => console.error('WSL cleanup failed', err.message)).finally(() => {
      cleanedUp = true
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
