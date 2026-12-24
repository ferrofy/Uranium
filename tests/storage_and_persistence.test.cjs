const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { resolvePaths } = require('../Backend/Storage/paths.cjs')
const { createAgentEngine } = require('../Backend/Engine/AgentEngine.cjs')
const { createAgentsRegistryStore } = require('../Backend/Storage/AgentsRegistryStore.cjs')
const {
  createUserSettingsStore,
  DEFAULT_WORKSPACE_SETTINGS,
  DEFAULT_WSL_DISTRO,
} = require('../Backend/Storage/UserSettingsStore.cjs')
const {
  PROVIDERS,
  AGENT_COLORS,
  DEFAULT_ROLES,
  isValidHexColor,
} = require('../Backend/Providers/catalog.cjs')
const { createIpcHandler } = require('../Backend/Bridge/ipcHandlers.cjs')
const { isAllowedLoginUrl } = require('../Backend/Bridge/loginUrls.cjs')
const wslBridge = require('../WSL/wslBridge.cjs')

function makeTempEngine(t, apiOverrides = {}, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-persist-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const paths = resolvePaths({ rootDir: dir, appRoot: path.resolve(__dirname, '..'), resourcesRoot: path.resolve(__dirname, '..') })
  const api = {
    scanSystem: () =>
      PROVIDERS.map((p) => ({
        provider: p.provider,
        name: p.name,
        color: p.color,
        authMethod: p.authMethod,
        installed: true,
        cliInstalled: true,
        path: 'stub-' + p.provider,
        desktop: false,
        downloadUrl: p.downloadUrl,
      })),
    probeStatus: async (agent) => ({ identity: agent.provider + '@example.org' }),
    fetchQuota: async () => [{ label: 'Credits', left: 88, reset: 0 }],
    runAgentTask: async () => ({ response: 'OK', tokens: 10 }),
    ...apiOverrides,
  }
  const create = () => createAgentEngine({ paths, api, enableRefreshTimer: false, ...opts })
  return { dir, paths, api, create }
}

test('fresh user starts non-onboarded v1.0.0 with 4 Agent_1 providers and onboarding persists', (t) => {
  const { create, paths } = makeTempEngine(t)
  const e1 = create()
  t.after(() => e1.dispose())
  const view = e1.getView()
  assert.equal(view.profile.onboarded, false)
  assert.equal(view.profile.version, '1.0.0')
  assert.equal(view.executionMode, 'one_go')
  assert.equal(view.quotaThreshold, 10)
  assert.deepEqual(view.projects.map((p) => p.id), ['no-project'])
  assert.ok(fs.existsSync(paths.userProfileFile))
  const agents = e1.getAgents()
  assert.deepEqual(agents.map(a => a.provider), ['agy','codex','github','kiro'])
  assert.equal(agents.length, 4)
  assert.equal(agents.some((a) => a.provider === 'cursor'), false)
  for (const p of PROVIDERS) {
    const providerAgents = agents.filter((a) => a.provider === p.provider)
    assert.deepEqual(providerAgents.map((a) => a.agentFolder), ['Agent_1'])
    assert.equal(isAllowedLoginUrl(p.provider, providerAgents[0].defaultLoginUrl), true)
  }
  assert.ok(agents.some((a) => a.agentKey === 'CodeX_Agent_1'))
  e1.completeOnboarding()
  const e2 = create()
  t.after(() => e2.dispose())
  assert.equal(e2.getView().profile.onboarded, true)
})

test('persistent sign-in survives restart, reload, and transient probe failures', async (t) => {
  const { create, paths, api } = makeTempEngine(t)
  const e1 = create()
  t.after(() => e1.dispose())
  await e1.signIn('Kiro_Agent_1')
  await e1.signIn('Antigravity_Agent_1')
  await e1.signIn('GitHub_Copilot_Agent_1')

  const central = JSON.parse(fs.readFileSync(paths.agentsStateFile, 'utf8'))
  assert.equal(central.Kiro_Agent_1.connected, true)
  assert.equal(central.Kiro_Agent_1.explicitLoggedOut, false)
  const kiroAuthFile = path.join(paths.dataDir, 'Kiro', 'Agent_1', 'auth.json')
  assert.ok(fs.existsSync(kiroAuthFile))
  assert.equal(JSON.parse(fs.readFileSync(kiroAuthFile, 'utf8')).connected, true)

  api.probeStatus = async () => {
    throw Error('transient timeout')
  }
  const e2 = create()
  t.after(() => e2.dispose())
  await e2.refreshAll()
  const kiroAfterError = e2.getAgents().find((a) => a.agentKey === 'Kiro_Agent_1')
  assert.equal(kiroAfterError.connected, true)
  assert.equal(kiroAfterError.explicitLoggedOut, false)
  assert.equal(kiroAfterError.identity, 'kiro@example.org')

  api.probeStatus = async () => null
  await e2.refreshAll()
  const agyAfterNull = e2.getAgents().find((a) => a.agentKey === 'Antigravity_Agent_1')
  assert.equal(agyAfterNull.connected, true)

  api.probeStatus = async () => ({ identity: 'Kiro CLI' })
  await e2.refreshAll()
  const kiroAfterGeneric = e2.getAgents().find((a) => a.agentKey === 'Kiro_Agent_1')
  assert.equal(kiroAfterGeneric.connected, true)
  assert.equal(kiroAfterGeneric.identity, 'kiro@example.org')

  e2.logout('Kiro_Agent_1')
  const e3 = create()
  t.after(() => e3.dispose())
  const kiroLoggedOut = e3.getAgents().find((a) => a.agentKey === 'Kiro_Agent_1')
  assert.equal(kiroLoggedOut.connected, false)
  assert.equal(kiroLoggedOut.explicitLoggedOut, true)
  const agyStillOn = e3.getAgents().find((a) => a.agentKey === 'Antigravity_Agent_1')
  assert.equal(agyStillOn.connected, true)
})

test('legacy Cursor entries are stripped cleanly on load and Cursor creation is rejected', (t) => {
  const { dir, paths, create } = makeTempEngine(t)
  fs.mkdirSync(paths.userDataDir, { recursive: true })
  fs.writeFileSync(
    paths.agentsRegistryFile,
    JSON.stringify([
      { agentKey: 'Cursor_Agent_1', provider: 'cursor', agentFolder: 'Agent_1', pos: 1 },
      { agentKey: 'CodeX_Agent_1', provider: 'codex', agentFolder: 'Agent_1', pos: 2 },
    ]),
  )
  fs.writeFileSync(
    paths.agentsStateFile,
    JSON.stringify({
      Cursor_Agent_1: { connected: true, identity: 'old@cursor.com' },
      CodeX_Agent_1: { connected: true, identity: 'dev@openai.com' },
    }),
  )
  fs.writeFileSync(
    paths.projectsFile,
    JSON.stringify([
      { id: 'no-project', name: 'No Project', dirName: 'No_Project', path: '', isNoProject: true, selectedAgents: ['Cursor_Agent_1', 'CodeX_Agent_1'], chats: [] },
    ]),
  )
  const engine = create()
  t.after(() => engine.dispose())
  assert.equal(engine.getAgents().some((a) => a.provider === 'cursor'), false)
  assert.ok(engine.getAgents().some((a) => a.agentKey === 'CodeX_Agent_1'))
  const noProj = engine.getView().projects.find((p) => p.id === 'no-project')
  assert.deepEqual(noProj.selectedAgents, ['CodeX_Agent_1'])
  assert.throws(() => engine.createAgent({ provider: 'cursor', name: 'Bad' }), /removed/i)
  const savedRegistry = JSON.parse(fs.readFileSync(paths.agentsRegistryFile, 'utf8'))
  assert.equal(savedRegistry.some((a) => a.provider === 'cursor'), false)
  assert.ok(dir)
})

test('dynamic auth.json from common_auth.py schema hydrates signed-in state', (t) => {
  const { create, paths } = makeTempEngine(t)
  const e1 = create()
  t.after(() => e1.dispose())
  e1.createAgent({ provider: 'kiro', name: 'Kiro Backup', role: 'Verifier' })
  e1.createAgent({ provider: 'kiro', name: 'Kiro Test', role: 'Verifier', runtime: 'windows' })
  const authPath = path.join(paths.dataDir, 'Kiro', 'Agent_3', 'auth.json')
  fs.mkdirSync(path.dirname(authPath), { recursive: true })
  fs.writeFileSync(
    authPath,
    JSON.stringify({
      signedIn: true,
      account: 'dev@kiro.example',
      authMethod: 'system',
      explicitLoggedOut: false,
      lastVerifiedAt: new Date().toISOString(),
    }),
  )
  const agent = e1.getAgents().find((a) => a.agentKey === 'Kiro_Agent_3')
  assert.equal(agent.connected, true)
  assert.equal(agent.accountLabel, 'dev@kiro.example')
})

test('dynamic + agent creation builds Agents, Data, registry, and Task.md editing', (t) => {
  const { create, paths } = makeTempEngine(t)
  const e1 = create()
  t.after(() => e1.dispose())
  const created = e1.createAgent({
    provider: 'codex',
    name: 'CodeX Architect',
    role: 'Security Lead',
    taskMd: '# CodeX_Agent_2\nRole: Security Lead\nReview security paths.',
  })
  assert.equal(created.agent.agentKey, 'CodeX_Agent_2')
  assert.equal(created.agents.length, 5)
  const agentDir = path.join(paths.agentsDataDir, 'CodeX', 'Agent_2')
  const dataDir = path.join(paths.dataDir, 'CodeX', 'Agent_2')
  assert.ok(fs.existsSync(path.join(agentDir, 'Signin.py')))
  assert.ok(fs.existsSync(path.join(agentDir, 'Task.md')))
  assert.ok(fs.existsSync(dataDir))
  const signinSrc = fs.readFileSync(path.join(agentDir, 'Signin.py'), 'utf8')
  assert.match(signinSrc, /run_cli/)
  assert.equal(e1.getTaskMd('CodeX_Agent_2').includes('Security Lead'), true)
  e1.saveTaskMd('CodeX_Agent_2', '# CodeX_Agent_2\nRole: Release Lead\nShip safely.')
  const e2 = create()
  t.after(() => e2.dispose())
  const updated = e2.getAgents().find((a) => a.agentKey === 'CodeX_Agent_2')
  assert.equal(updated.role, 'Release Lead')
})

test('unlimited agent creation and deletion of any agent down to minimum 1 per provider', (t) => {
  const { create } = makeTempEngine(t)
  const e1 = create()
  t.after(() => e1.dispose())
  const a2 = e1.createAgent({ provider: 'codex', name: 'CodeX 2', role: 'Logic' })
  const a3 = e1.createAgent({ provider: 'codex', name: 'CodeX 3', role: 'UI' })
  const a4 = e1.createAgent({ provider: 'codex', name: 'CodeX 4', role: 'QA' })
  assert.equal(a2.agent.agentKey, 'CodeX_Agent_2')
  assert.equal(a3.agent.agentKey, 'CodeX_Agent_3')
  assert.equal(a4.agent.agentKey, 'CodeX_Agent_4')
  assert.equal(a4.agents.length, 7)

  e1.removeAgent('CodeX_Agent_1')
  assert.deepEqual(
    e1.getAgents().filter((a) => a.provider === 'codex').map((a) => a.agentKey),
    ['CodeX_Agent_2', 'CodeX_Agent_3', 'CodeX_Agent_4'],
  )
  e1.removeAgent('CodeX_Agent_2')
  e1.removeAgent('CodeX_Agent_3')
  assert.deepEqual(
    e1.getAgents().filter((a) => a.provider === 'codex').map((a) => a.agentKey),
    ['CodeX_Agent_4'],
  )
  assert.throws(() => e1.removeAgent('CodeX_Agent_4'), /Keep at least one Codex agent\./)
})

test('deleting a chat removes its entire History folder including Agents_Pvt and Communication', async (t) => {
  const { dir, paths, create } = makeTempEngine(t)
  const engine = create()
  t.after(() => engine.dispose())
  const project = engine.addProject(dir, 'Clipper')
  await engine.signIn('CodeX_Agent_1')
  const created = engine.createChat(project.id, 'Delete Me')
  const chatDir = engine.historyStore.chatDir(project, { chatId: created.chatId, dirName: created.dirName })
  await engine.writeAgentPvt(project.id, created.chatId, 'CodeX_Agent_1', 'CodeX_Agent_1', 'private plan')
  const run = await engine.sendPrompt({
    projectId: project.id,
    chatId: created.chatId,
    prompt: 'Hello chat',
    targetAgents: ['CodeX_Agent_1'],
  })
  await run.done

  assert.ok(fs.existsSync(path.join(chatDir, 'chat.json')))
  assert.ok(fs.existsSync(path.join(chatDir, 'Agents_Pvt', 'CodeX_Agent_1.md')))
  assert.ok(fs.existsSync(path.join(chatDir, 'Communication.json')))
  assert.ok(fs.existsSync(path.join(chatDir, 'Inter_Agent_Communication.md')))

  const handleIpc = createIpcHandler({ engine })
  await handleIpc(null, 'deleteChat', { projectId: project.id, chatId: created.chatId })
  assert.equal(fs.existsSync(chatDir), false)
  assert.equal(fs.existsSync(path.join(chatDir, 'Agents_Pvt')), false)
  assert.equal(fs.existsSync(path.join(chatDir, 'Communication.json')), false)
  assert.equal(engine.getView().projects.find((p) => p.id === project.id).chats.some((c) => c.chatId === created.chatId), false)
  assert.ok(paths.historyDir)
})

test('User_Data per-AI settings and workspace prefs validate hex colors and persist across restarts', (t) => {
  const { paths, create } = makeTempEngine(t)
  const settings = createUserSettingsStore(paths)
  assert.deepEqual(settings.getWorkspaceSettings().executionMode, DEFAULT_WORKSPACE_SETTINGS.executionMode)
  assert.equal(settings.getWorkspaceSettings().quotaThreshold, 10)
  assert.equal(settings.getWorkspaceSettings().defaultWslDistro, DEFAULT_WSL_DISTRO)

  assert.throws(() => settings.saveWorkspaceSettings({ executionMode: 'invalid' }), /one_go or parallel/)
  assert.throws(() => settings.saveWorkspaceSettings({ defaultWslDistro: 'bad distro!' }), /Invalid WSL distro/)
  const savedWs = settings.saveWorkspaceSettings({ executionMode: 'parallel', quotaThreshold: 120, defaultWslDistro: 'Ubuntu' })
  assert.equal(savedWs.executionMode, 'parallel')
  assert.equal(savedWs.quotaThreshold, 95)
  assert.equal(savedWs.defaultWslDistro, 'Ubuntu')

  assert.throws(() => settings.saveAgentSettings('CodeX_Agent_1', { color: 'red' }), /#RRGGBB/)
  assert.throws(() => settings.saveAgentSettings('CodeX_Agent_1', { color: '#fff' }), /#RRGGBB/)
  assert.throws(() => settings.saveAgentSettings('CodeX_Agent_1', { color: '#12345z' }), /#RRGGBB/)
  assert.throws(() => settings.saveAgentSettings('CodeX_Agent_1', { runtime: 'mac' }), /windows or wsl/)

  const savedAgent = settings.saveAgentSettings('Antigravity_Agent_1', {
    color: '#14b8a6',
    runtime: 'wsl',
    wslDistro: 'UraniumAgents',
    model: 'gemini-hydrogen-xhigh',
    effort: 'xhigh',
  })
  assert.equal(savedAgent.color, '#14b8a6')
  assert.equal(savedAgent.runtime, 'wsl')
  assert.equal(savedAgent.accountSlot, 2)
  assert.ok(fs.existsSync(path.join(paths.userSettingsDir, 'Antigravity_Agent_1.json')))

  const reloaded = create()
  t.after(() => reloaded.dispose())
  const agy = reloaded.getAgents().find((a) => a.agentKey === 'Antigravity_Agent_1')
  assert.equal(agy.color, '#14b8a6')
  assert.equal(agy.runtime, 'wsl')
  assert.equal(agy.wslDistro, 'UraniumAgents')
  assert.equal(agy.model, 'gemini-hydrogen-xhigh')
  assert.equal(agy.effort, 'xhigh')

  assert.equal(settings.deleteAgentSettings('Antigravity_Agent_1'), true)
  assert.equal(fs.existsSync(path.join(paths.userSettingsDir, 'Antigravity_Agent_1.json')), false)
})

test('WSL bridge translates paths, builds --exec args, and handles missing distro gracefully', async () => {
  assert.equal(wslBridge.toWslPath('A:\\FerroFy\\Uranium'), '/mnt/a/FerroFy/Uranium')
  assert.equal(wslBridge.toWslPath('C:\\Users\\Dev\\file.txt'), '/mnt/c/Users/Dev/file.txt')
  assert.equal(wslBridge.toWslPath('D:\\'), '/mnt/d')
  assert.equal(wslBridge.toWslPath('/already/linux/'), '/already/linux')
  assert.throws(() => wslBridge.toWslPath('\\\\server\\share\\file'), /UNC/)
  assert.equal(wslBridge.toWindowsPath('/mnt/a/FerroFy/Uranium'), 'A:\\FerroFy\\Uranium')
  assert.equal(wslBridge.toWindowsPath('/mnt/c'), 'C:\\')
  assert.equal(wslBridge.isValidDistroName('UraniumAgents'), true)
  assert.equal(wslBridge.isValidDistroName('bad distro;rm'), false)
  assert.equal(wslBridge.normalizeDistro('invalid name'), 'UraniumAgents')

  const built = wslBridge.buildWslArgs({
    distro: 'UraniumAgents',
    cwd: 'A:\\FerroFy\\Uranium',
    command: 'agy',
    args: ['login'],
    env: { NO_COLOR: '1' },
  })
  assert.equal(built.distro, 'UraniumAgents')
  assert.deepEqual(built.wslArgs.slice(0, 7), ['-d', 'UraniumAgents', '--cd', '/', '--exec', '/bin/sh', '-c'])
  assert.match(built.wslArgs[7], /cd -- "\$1".*exit 72.*exec "\$@"/)
  assert.deepEqual(built.wslArgs.slice(8), ['--', '/mnt/a/FerroFy/Uranium', 'env', 'NO_COLOR=1', 'agy', 'login'])

  const badCli = await wslBridge.checkCliInWsl('bad;cmd', 'UraniumAgents')
  assert.equal(badCli.installed, false)
  assert.match(badCli.error, /Invalid CLI name/)

  const scripts = wslBridge.getScriptPaths()
  assert.ok(fs.existsSync(scripts.setupScript))
  assert.ok(fs.existsSync(scripts.loginScript))

  assert.match(wslBridge.formatWslError('ENOENT', 'UraniumAgents'), /not installed|only available/i)
  assert.match(wslBridge.formatWslError('distribution not found', 'MissingDistro'), /not found|only available/i)
  assert.match(wslBridge.formatWslError('timed out', 'UraniumAgents'), /timed out|only available/i)
  assert.match(wslBridge.formatWslError('0x80370102', 'UraniumAgents'), /virtualization|only available/i)

  if (process.platform === 'win32') {
    const missing = await wslBridge.isDistroReady('NoSuchDistro_Test_XYZ')
    assert.equal(missing.ready, false)
    assert.equal(missing.distroExists, false)
    assert.match(missing.error, /not found|not installed/i)
    const status = await wslBridge.checkStatus({ distro: 'NoSuchDistro_Test_XYZ', cliName: 'agy', probe: true })
    assert.equal(status.ready, false)
    assert.equal(status.cli.installed, false)
    const runRes = await wslBridge.runInWsl({ distro: 'NoSuchDistro_Test_XYZ', command: 'echo', args: ['hi'], timeoutMs: 8000 })
    assert.notEqual(runRes.code, 0)
  }
})

test('IPC getLoginUrl, copyLoginUrl, and copyText work cleanly across all 4 providers', async (t) => {
  const openedUrls = []
  let capturedMethod = ''
  let releaseLogin = null
  const { create } = makeTempEngine(
    t,
    {
      startInteractiveLogin: (agent, _cli, _cwd, method, hooks) => {
        capturedMethod = method
        const liveUrl = 'https://auth.openai.com/authorize?agent=' + agent.agentKey
        const state = { url: '', code: 'ABCD-1234', awaitingCode: false, canceled: false, proc: null }
        const done = new Promise((resolve) => {
          releaseLogin = resolve
        })
        setTimeout(() => {
          state.url = liveUrl
          hooks.onOpenUrl(liveUrl)
          hooks.onUpdate(state)
        }, 15)
        return { state, done }
      },
    },
    { onOpenUrl: (url) => openedUrls.push(url) },
  )
  const engine = create()
  t.after(() => engine.dispose())
  const clipboardWrites = []
  const handleIpc = createIpcHandler({
    engine,
    getWindow: () => null,
    dialog: {},
    shell: { openExternal: (url) => openedUrls.push(url) },
    clipboard: { writeText: (text) => clipboardWrites.push(text) },
  })

  for (const agent of engine.getAgents()) {
    const info = await handleIpc(null, 'getLoginUrl', { agentKey: agent.agentKey })
    assert.equal(info.url, agent.defaultLoginUrl)
    assert.equal(info.defaultUrl, agent.defaultLoginUrl)
    assert.equal(info.live, false)
    assert.equal(isAllowedLoginUrl(agent.provider, info.url), true)

    const fallbackCopied = await handleIpc(null, 'copyLoginUrl', { agentKey: agent.agentKey, start: false })
    assert.equal(fallbackCopied.ok, true)
    assert.equal(fallbackCopied.url, agent.defaultLoginUrl)
    assert.equal(fallbackCopied.live, false)
    assert.equal(fallbackCopied.copied, true)
    assert.equal(clipboardWrites.at(-1), agent.defaultLoginUrl)
  }

  const liveCopied = await handleIpc(null, 'copyLoginUrl', { agentKey: 'CodeX_Agent_1', timeoutMs: 1000 })
  assert.equal(capturedMethod, 'copy')
  assert.equal(liveCopied.ok, true)
  assert.equal(liveCopied.live, true)
  assert.equal(liveCopied.code, 'ABCD-1234')
  assert.equal(liveCopied.copied, true)
  assert.match(liveCopied.url, /^https:\/\/auth\.openai\.com\/authorize\?agent=CodeX_Agent_1$/)
  assert.equal(clipboardWrites.at(-1), liveCopied.url)
  assert.equal(openedUrls.length, 0)

  const liveInfo = await handleIpc(null, 'getLoginUrl', { agentKey: 'CodeX_Agent_1' })
  assert.equal(liveInfo.live, true)
  assert.equal(liveInfo.url, liveCopied.url)
  assert.equal(liveInfo.code, 'ABCD-1234')

  assert.equal(await handleIpc(null, 'copyText', { text: 'ABCD-1234' }), true)
  assert.equal(clipboardWrites.at(-1), 'ABCD-1234')
  assert.equal(await handleIpc(null, 'copyText', { text: '' }), false)

  engine.cancelLogin('CodeX_Agent_1')
  if (releaseLogin) releaseLogin()
})

test('resolvePaths resolves packaged build inside release/ back to repo root', (t) => {
  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-res-'))
  t.after(() => fs.rmSync(fakeRepo, { recursive: true, force: true }))
  fs.writeFileSync(path.join(fakeRepo, 'package.json'), JSON.stringify({ name: 'uranium' }))
  const releaseDir = path.join(fakeRepo, 'release', 'Uranium-win32-x64')
  const fakeRes = path.join(releaseDir, 'resources')
  fs.mkdirSync(fakeRes, { recursive: true })
  const resolved = resolvePaths({
    isPackaged: true,
    appRoot: path.join(fakeRes, 'app.asar'),
    resourcesRoot: fakeRes,
    execPath: path.join(releaseDir, 'Uranium.exe'),
  })
  assert.equal(resolved.historyDir, path.join(fakeRepo, 'History'))
  assert.equal(resolved.userDataDir, path.join(fakeRepo, 'User_Data'))
  assert.equal(resolved.userSettingsDir, path.join(fakeRepo, 'User_Data', 'user_settings'))
})

function makeTempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-store-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const paths = resolvePaths({ rootDir: dir, appRoot: path.resolve(__dirname, '..'), resourcesRoot: path.resolve(__dirname, '..') })
  const createStore = () => createAgentsRegistryStore(paths, { userSettingsStore: createUserSettingsStore(paths) })
  return { dir, paths, createStore }
}

test('catalog exports 20 distinct valid AGENT_COLORS, DEFAULT_ROLES, and isValidHexColor', () => {
  assert.equal(AGENT_COLORS.length, 20)
  assert.equal(new Set(AGENT_COLORS.map((c) => c.toLowerCase())).size, 20)
  for (const hex of AGENT_COLORS) {
    assert.equal(isValidHexColor(hex), true)
  }
  for (const p of PROVIDERS) {
    assert.ok(AGENT_COLORS.includes(p.color))
  }
  assert.equal(isValidHexColor('#fff'), false)
  assert.equal(isValidHexColor('red'), false)
  assert.equal(isValidHexColor('#12345g'), false)
  assert.equal(isValidHexColor('123456'), false)
  assert.equal(isValidHexColor(null), false)
  assert.deepEqual(DEFAULT_ROLES, [
    'Frontend',
    'Backend',
    'Documentations',
    'Other',
    'API Reviewer',
    'Testing',
    'Debugging',
    'Architecture',
  ])
})

test('seed agents have expected default order, roles, colors, runtime, and 10% thresholdPct', (t) => {
  const { createStore } = makeTempStore(t)
  const store = createStore()
  const agents = store.load()
  assert.deepEqual(
    agents.map((a) => ({ agentKey: a.agentKey, pos: a.pos, roles: a.roles, role: a.role, thresholdPct: a.thresholdPct, runtime: a.runtime })),
    [
      { agentKey: 'Antigravity_Agent_1', pos: 1, roles: ['Backend'], role: 'Backend', thresholdPct: 10, runtime: 'windows' },
      { agentKey: 'CodeX_Agent_1', pos: 2, roles: ['Frontend'], role: 'Frontend', thresholdPct: 10, runtime: 'windows' },
      { agentKey: 'GitHub_Copilot_Agent_1', pos: 3, roles: ['Other'], role: 'Other', thresholdPct: 10, runtime: 'windows' },
      { agentKey: 'Kiro_Agent_1', pos: 4, roles: ['Documentations'], role: 'Documentations', thresholdPct: 10, runtime: 'windows' },
    ],
  )
  for (const a of agents) {
    assert.equal(isValidHexColor(a.color), true)
    assert.deepEqual(store.readRolesFromTask(a), a.roles)
  }
})

test('nextFolderNumber reuses lowest empty positive Agent_N slot', (t) => {
  const { createStore } = makeTempStore(t)
  const store = createStore()
  const a2 = store.createAgent({ provider: 'agy', name: 'AGY 2', role: 'Testing' }).agent
  const a3 = store.createAgent({ provider: 'agy', name: 'AGY 3', role: 'Architecture' }).agent
  assert.equal(a2.agentKey, 'Antigravity_Agent_2')
  assert.equal(a3.agentKey, 'Antigravity_Agent_3')

  store.saveTaskMd('Antigravity_Agent_2', '# Antigravity_Agent_2\n\nRole: Testing\n\nSTALE_INSTRUCTIONS_OLD_AGENT')
  store.removeAgent('Antigravity_Agent_2')
  const reused2 = store.createAgent({ provider: 'agy', name: 'AGY Reused 2', roles: ['Debugging', 'Testing'] }).agent
  assert.equal(reused2.agentKey, 'Antigravity_Agent_2')
  assert.deepEqual(store.readRolesFromTask(reused2), ['Debugging', 'Testing'])
  const reused2Task = store.readTaskMd('Antigravity_Agent_2')
  assert.equal(reused2Task.includes('STALE_INSTRUCTIONS_OLD_AGENT'), false)
  assert.equal(reused2Task.includes('Role: Debugging, Testing'), true)
  assert.equal(reused2Task.includes(reused2.instructions), true)

  store.removeAgent('Antigravity_Agent_1')
  const reused1 = store.createAgent({ provider: 'agy', name: 'AGY Reused 1', role: 'Backend' }).agent
  assert.equal(reused1.agentKey, 'Antigravity_Agent_1')
  assert.deepEqual(store.readRolesFromTask(reused1), ['Backend'])

  const a4 = store.createAgent({ provider: 'agy', name: 'AGY 4', role: 'Other' }).agent
  assert.equal(a4.agentKey, 'Antigravity_Agent_4')
})

test('per-agent custom hex colors persist independently in registry and User_Data and reject invalid values', (t) => {
  const { createStore, paths } = makeTempStore(t)
  const store = createStore()
  const created = store.createAgent({ provider: 'agy', name: 'AGY Alt', role: 'Testing', color: '#ec4899' }).agent
  assert.equal(created.color, '#ec4899')
  const agy1 = store.load().find((a) => a.agentKey === 'Antigravity_Agent_1')
  assert.equal(agy1.color, '#38bdf8')

  store.updateAgent({ agentKey: 'Antigravity_Agent_2', color: '#14b8a6' })
  assert.equal(createStore().load().find((a) => a.agentKey === 'Antigravity_Agent_2').color, '#14b8a6')
  assert.equal(createStore().load().find((a) => a.agentKey === 'Antigravity_Agent_1').color, '#38bdf8')
  const settingsJson = JSON.parse(fs.readFileSync(path.join(paths.userSettingsDir, 'Antigravity_Agent_2.json'), 'utf8'))
  assert.equal(settingsJson.color, '#14b8a6')

  assert.throws(() => store.createAgent({ provider: 'agy', color: 'bad' }), /hex color/i)
  assert.throws(() => store.updateAgent({ agentKey: 'Antigravity_Agent_2', color: '#12345z' }), /hex color/i)

  store.updateAgent({ agentKey: 'Antigravity_Agent_2', color: '' })
  assert.equal(createStore().load().find((a) => a.agentKey === 'Antigravity_Agent_2').color, '#38bdf8')

  const raw = JSON.parse(fs.readFileSync(paths.agentsRegistryFile, 'utf8'))
  raw.find((a) => a.agentKey === 'Antigravity_Agent_2').color = 'nope'
  fs.writeFileSync(paths.agentsRegistryFile, JSON.stringify(raw))
  assert.equal(createStore().load().find((a) => a.agentKey === 'Antigravity_Agent_2').color, '#38bdf8')
})

test('multi-role normalization and global roles CRUD sync across agents and Task.md', (t) => {
  const { createStore, paths } = makeTempStore(t)
  const store = createStore()
  const initialRoles = store.listRoles()
  assert.deepEqual(initialRoles, DEFAULT_ROLES)
  assert.ok(fs.existsSync(path.join(paths.userDataDir, 'roles.json')))

  assert.deepEqual(store.addRole('Security').includes('Security'), true)
  const afterDup = store.addRole('security')
  assert.equal(afterDup.filter((r) => r.toLowerCase() === 'security').length, 1)

  const longRoles = Array.from({ length: 15 }, (_, idx) => 'Role_' + idx + '_' + 'x'.repeat(50))
  const capped = store.createAgent({ provider: 'codex', name: 'Capped', roles: longRoles }).agent
  assert.equal(capped.roles.length, 12)
  assert.ok(capped.roles.every((r) => r.length <= 40))

  const multi = store.createAgent({
    provider: 'agy',
    name: 'AGY Multi',
    roles: ['Backend', 'Testing', 'testing', '  Security  '],
  }).agent
  assert.deepEqual(multi.roles, ['Backend', 'Testing', 'Security'])
  assert.equal(multi.role, 'Backend, Testing, Security')
  assert.deepEqual(store.readRolesFromTask(multi), ['Backend', 'Testing', 'Security'])

  const edited = store.editRole('Security', 'AppSec')
  assert.ok(edited.roles.includes('AppSec'))
  assert.ok(!edited.roles.includes('Security'))
  const multiAfterEdit = edited.agents.find((a) => a.agentKey === multi.agentKey)
  assert.deepEqual(multiAfterEdit.roles, ['Backend', 'Testing', 'AppSec'])
  assert.equal(store.readRoleFromTask(multiAfterEdit), 'Backend, Testing, AppSec')

  const afterDelMulti = store.deleteRole('AppSec')
  assert.ok(!afterDelMulti.roles.includes('AppSec'))
  const multiAfterDel = afterDelMulti.agents.find((a) => a.agentKey === multi.agentKey)
  assert.deepEqual(multiAfterDel.roles, ['Backend', 'Testing'])
  assert.deepEqual(store.readRolesFromTask(multiAfterDel), ['Backend', 'Testing'])

  const afterDelDocs = store.deleteRole('Documentations')
  const kiro = afterDelDocs.agents.find((a) => a.agentKey === 'Kiro_Agent_1')
  assert.deepEqual(kiro.roles, ['Other'])
  assert.equal(kiro.role, 'Other')
  assert.deepEqual(store.readRolesFromTask(kiro), ['Other'])

  store.updateAgent({ agentKey: multi.agentKey, roles: ['Architecture', 'API Reviewer'] })
  const reloadedMulti = createStore().load().find((a) => a.agentKey === multi.agentKey)
  assert.deepEqual(reloadedMulti.roles, ['Architecture', 'API Reviewer'])
  assert.equal(store.readRoleFromTask(reloadedMulti), 'Architecture, API Reviewer')

  store.updateAgent({ agentKey: multi.agentKey, role: 'Debugging, Testing' })
  const reloadedRoleStr = createStore().load().find((a) => a.agentKey === multi.agentKey)
  assert.deepEqual(reloadedRoleStr.roles, ['Debugging', 'Testing'])
  assert.equal(store.readRoleFromTask(reloadedRoleStr), 'Debugging, Testing')
})

test('thresholdPct defaults to 10, persists, and clamps to 0..95', (t) => {
  const { createStore } = makeTempStore(t)
  const store = createStore()
  const a2 = store.createAgent({ provider: 'codex', thresholdPct: 35 }).agent
  const low = store.createAgent({ provider: 'codex', thresholdPct: -10 }).agent
  const high = store.createAgent({ provider: 'codex', thresholdPct: 120 }).agent
  const def = store.createAgent({ provider: 'codex' }).agent
  assert.equal(a2.thresholdPct, 35)
  assert.equal(low.thresholdPct, 0)
  assert.equal(high.thresholdPct, 95)
  assert.equal(def.thresholdPct, 10)

  store.updateAgent({ agentKey: a2.agentKey, thresholdPct: 99 })
  assert.equal(createStore().load().find((a) => a.agentKey === a2.agentKey).thresholdPct, 95)
  store.updateAgent({ agentKey: a2.agentKey, thresholdPct: -5 })
  assert.equal(createStore().load().find((a) => a.agentKey === a2.agentKey).thresholdPct, 0)
  store.updateAgent({ agentKey: a2.agentKey, thresholdPct: 14.6 })
  assert.equal(createStore().load().find((a) => a.agentKey === a2.agentKey).thresholdPct, 15)
})

test('reorderAgents and updateAgent pos persist unique 1..N ordering', (t) => {
  const { createStore, paths } = makeTempStore(t)
  const store = createStore()
  const reordered = store.reorderAgents(['GitHub_Copilot_Agent_1', 'Kiro_Agent_1', 'Antigravity_Agent_1'])
  assert.deepEqual(
    reordered.map((a) => [a.agentKey, a.pos]),
    [
      ['GitHub_Copilot_Agent_1', 1],
      ['Kiro_Agent_1', 2],
      ['Antigravity_Agent_1', 3],
      ['CodeX_Agent_1', 4],
    ],
  )
  assert.deepEqual(
    createStore().load().map((a) => a.agentKey),
    ['GitHub_Copilot_Agent_1', 'Kiro_Agent_1', 'Antigravity_Agent_1', 'CodeX_Agent_1'],
  )

  const moved = store.updateAgent({ agentKey: 'CodeX_Agent_1', pos: 2 })
  assert.deepEqual(
    moved.list.map((a) => [a.agentKey, a.pos]),
    [
      ['GitHub_Copilot_Agent_1', 1],
      ['CodeX_Agent_1', 2],
      ['Kiro_Agent_1', 3],
      ['Antigravity_Agent_1', 4],
    ],
  )

  const raw = JSON.parse(fs.readFileSync(paths.agentsRegistryFile, 'utf8'))
  for (const item of raw) item.pos = 1
  fs.writeFileSync(paths.agentsRegistryFile, JSON.stringify(raw))
  const normalized = createStore().load()
  assert.deepEqual(normalized.map((a) => a.pos), [1, 2, 3, 4])
  assert.deepEqual(
    normalized.map((a) => a.agentKey),
    ['Antigravity_Agent_1', 'CodeX_Agent_1', 'GitHub_Copilot_Agent_1', 'Kiro_Agent_1'],
  )
})
