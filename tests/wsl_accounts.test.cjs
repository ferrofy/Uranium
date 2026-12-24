const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const wsl = require('../WSL/wslBridge.cjs')
const { buildLoginCommand, buildEnvironment } = require('../Backend/Providers/commands.cjs')
const { findWslExecutable } = require('../Backend/Providers/detector.cjs')
const { executeSilent } = require('../Backend/Providers/silentExec.cjs')
const { createAgentEngine } = require('../Backend/Engine/AgentEngine.cjs')
const { resolvePaths } = require('../Backend/Storage/paths.cjs')

test('WSL workspace and prompt stay separate from the fixed directory check', () => {
  const cwd = 'A:\\Project $ (draft)\\new folder'
  const payload = 'line 1\n"quoted" $HOME & literal ;\nline 2'
  const { wslArgs } = wsl.buildWslArgs({
    cwd, command: '/home/user/.local/bin/agy', args: ['--print', payload],
    env: { NO_COLOR: '1', GH_TOKEN: 'do-not-forward', WSLENV: 'GH_TOKEN' },
  })
  assert.deepEqual(wslArgs.slice(-7), [
    '--', '/mnt/a/Project $ (draft)/new folder', 'env', 'NO_COLOR=1', '/home/user/.local/bin/agy', '--print', payload,
  ])
  assert.ok(!wslArgs.join(' ').includes('do-not-forward'))
  assert.throws(() => wsl.buildWslArgs({ command: '/mnt/c/bin/agy.exe' }), /native Linux/)
  assert.throws(() => wsl.buildWslArgs({ command: '/usr/bin/agy', distro: '../not-valid' }), /Invalid WSL distro/)
  assert.throws(() => wsl.buildWslArgs({ command: '/usr/bin/agy', cwd: 'relative' }), /Invalid cwd/)
})

test('WSL uses native Linux CLI and a browser-independent sign-in flow', async (t) => {
  const agent = { runtime: 'wsl', provider: 'agy' }
  assert.deepEqual(buildLoginCommand(agent, '/usr/bin/agy', 'browser')[1], ['login', '--no-browser'])
  assert.deepEqual(buildEnvironment(agent), { NO_COLOR: '1' })
  t.mock.method(wsl, 'checkCliInWsl', async () => ({
    path: '/mnt/c/bin/agy', installed: true, isWindowsInterop: true, nativeLinux: false,
  }))
  const result = await findWslExecutable('agy', 'TestDistro')
  assert.equal(result.installed, false)
  assert.equal(result.path, null)
  assert.equal(result.isWindowsInterop, true)
})

test('status probes can read stderr without polluting normal JSON task output', async () => {
  const args = ['-e', 'process.stdout.write("{}");process.stderr.write("Signed in as demo")']
  assert.equal(await executeSilent(process.execPath, args), '{}')
  assert.match(await executeSilent(process.execPath, args, { includeStderr: true }), /Signed in as demo/)
})

function isolatedEngine(t, overrides = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-wsl-test-'))
  const appRoot = path.resolve(__dirname, '..')
  const paths = resolvePaths({ rootDir, appRoot, resourcesRoot: appRoot })
  const linux = { provider: 'agy', runtime: 'wsl', installed: true, path: '/usr/bin/agy', nativeLinux: true }
  const engine = createAgentEngine({
    paths, enableRefreshTimer: false,
    api: {
      scanSystem: () => [{ provider: 'agy', runtime: 'windows', path: 'agy.exe', installed: true }],
      scanWsl: async () => [linux],
      scanAgentRuntime: async () => linux,
      probeStatus: async (agent) => ({ identity: agent.runtime + '@example.com' }),
      fetchQuota: async () => [],
      fetchModels: async (agent) => [{ id: agent.runtime, baseId: agent.runtime, available: true }],
      wslBridge: {
        checkStatus: async () => ({ ready: true }),
        launchLoginInWsl: async () => ({ launched: true, child: { unref() {} } }),
      },
      ...overrides,
    },
  })
  t.after(() => {
    engine.dispose()
    fs.rmSync(rootDir, { recursive: true, force: true })
  })
  return engine
}

test('Windows account stays signed in when WSL Account 2 signs in externally and rescans', async (t) => {
  const engine = isolatedEngine(t)
  const primary = 'Antigravity_Agent_1'
  await engine.signIn(primary, 'system')
  await assert.rejects(engine.loginWslAccount({ agentKey: primary, interactive: false }), /Save the WSL agent/)
  const launched = await engine.loginWslAccount({ provider: 'agy', distro: 'TestDistro' })
  assert.deepEqual(structuredClone(launched), { launched: true, provider: 'agy', distro: 'TestDistro' })
  const second = engine.createAgent({ provider: 'agy', name: 'Linux', runtime: 'wsl', wslDistro: 'TestDistro' }).agent
  await engine.refreshAll()
  const agents = engine.getAgents()
  assert.equal(agents.find((a) => a.agentKey === primary).identity, 'windows@example.com')
  assert.equal(agents.find((a) => a.agentKey === second.agentKey).identity, 'wsl@example.com')
  engine.logout(second.agentKey)
  await engine.refreshAll()
  assert.equal(engine.getAgents().find((a) => a.agentKey === second.agentKey).connected, false)
})

test('a delayed sign-in cannot apply a Windows identity after switching to WSL', async (t) => {
  let started, finish
  const pending = new Promise((resolve) => { started = resolve })
  const engine = isolatedEngine(t, {
    probeStatus: async () => {
      started()
      return new Promise((resolve) => { finish = resolve })
    },
  })
  const agentKey = 'Antigravity_Agent_1'
  const login = engine.signIn(agentKey, 'system')
  await pending
  engine.updateAgent({ agentKey, runtime: 'wsl', wslDistro: 'TestDistro' })
  finish({ identity: 'windows@example.com' })
  await assert.rejects(login, /canceled/)
  const switched = engine.getAgents().find((a) => a.agentKey === agentKey)
  assert.equal(switched.connected, false)
  assert.equal(switched.identity, '')
  assert.deepEqual(switched.availableModels, [])
})

test('Account 2 always selects the native CLI for links, sign-in and tasks across providers', async t => {
  const providers = [
    ['agy', 'agy', '--no-browser'],
    ['codex', 'codex', '--device-auth'],
    ['github', 'copilot', '--device-code'],
    ['kiro', 'kiro-cli', '--use-device-flow'],
  ]
  const calls = []
  const engine = isolatedEngine(t, {
    scanAgentRuntime: async a => ({
      provider: a.provider, runtime: a.runtime, path: '/usr/local/bin/' + providers.find(row => row[0] === a.provider)[1],
      installed: true, nativeLinux: true,
    }),
    startInteractiveLogin: (a, cli, _, method) => {
      calls.push([a.provider, a.runtime, cli, method])
      return {state: {url: 'https://example.com/device', code: 'TEST-ABCD'}, done: new Promise(() => {})}
    },
    runAgentTask: async (a, cli) => {
      calls.push([a.provider, a.runtime, cli, 'task'])
      return {response: 'Done'}
    },
  })
  for (const [provider, executable, flag] of providers) {
    const account = engine.createAgent({ provider, runtime: 'windows' }).agent
    assert.equal(account.runtime, 'wsl')
    assert.equal(account.agentFolder, 'Agent_2')
    assert.throws(() => engine.updateAgent({agentKey: account.agentKey, runtime: 'windows'}), /requires WSL/)
    const cli = '/usr/local/bin/' + executable
    assert.deepEqual(buildLoginCommand(account, cli, 'copy')[1], ['login', flag])
    const link = await engine.prepareLoginLink(account.agentKey)
    assert.equal(link.live, true)
    assert.equal(link.defaultUrl, '')
    assert.deepEqual(calls.at(-1), [provider, 'wsl', cli, 'copy'])
    engine.cancelLogin(account.agentKey)
    await engine.signIn(account.agentKey, 'system')
    const run = await engine.sendPrompt({ projectId: 'no-project', prompt: 'Confirm', targetAgents: [account.agentKey] })
    await run.done
    assert.deepEqual(calls.at(-1), [provider, 'wsl', cli, 'task'])
  }
})

test('WSL login refuses a Windows shim and cannot copy the provider homepage', async t => {
  const engine = isolatedEngine(t, {
    scanAgentRuntime: async () => ({ provider: 'codex', runtime: 'wsl', installed: true,
      path: '/mnt/c/bin/codex', isWindowsInterop: true, nativeLinux: false }),
    startInteractiveLogin: () => assert.fail('A Windows wrapper must never start'),
  })
  const { agent } = engine.createAgent({provider: 'codex'})
  await assert.rejects(engine.prepareLoginLink(agent.agentKey), /native Linux/)
  assert.equal(engine.getLoginUrl(agent.agentKey), '')
})

test('manual stop needs native confirmation and background refresh leaves WSL asleep', async t => {
  const { createIpcHandler } = require('../Backend/Bridge/ipcHandlers.cjs')
  const events = []
  let response = 0
  const engine = isolatedEngine(t, {
    wslBridge: {
      stopWsl: async opts => events.push(opts),
      resumeWsl: async () => events.push('resume'),
      checkStatus: async () => ({ready: true}),
    },
    scanWsl: async () => { events.push('scan'); return [] },
  })
  const { agent } = engine.createAgent({provider: 'agy'})
  await engine.signIn('Antigravity_Agent_1','system')
  await engine.signIn(agent.agentKey,'system')
  const ipc = createIpcHandler({
    engine, getWindow: () => ({}),
    dialog: {showMessageBox: async (_win, opts) => {
      assert.equal(opts.cancelId, 0)
      assert.equal(opts.defaultId, 0)
      return {response}
    }},
  })
  assert.equal(await ipc(null,'stopWsl',{confirmed:true}),false)
  assert.deepEqual(events,[])
  response = 1
  assert.equal(await ipc(null,'stopWsl'),true)
  const view = await engine.refreshAll()
  assert.equal(view.wslPaused,true)
  assert.equal(view.agents.find(a=>a.agentKey===agent.agentKey).connected,false)
  assert.equal(view.agents.find(a=>a.agentKey==='Antigravity_Agent_1').connected,true)
  await assert.rejects(engine.signIn(agent.agentKey,'system'),/stopped/)
  assert.deepEqual(events,[{all:true}])
  await ipc(null,'startWsl')
  assert.ok(events.includes('resume') && events.includes('scan'))
  assert.equal(engine.getView().wslPaused,false)
})

test('CPU uses total system time deltas and RAM uses physical memory', () => {
  const {createSystemUsage} = require('../Backend/Main/systemUsage.cjs')
  let now = 0
  const sample = createSystemUsage({
    cpus: () => [{times: {user: now * .28, nice: 0, sys: now * .02, irq: 0, idle: now * .7}}],
    totalmem: () => 8000, freemem: () => 2000,
  }, () => now)
  assert.equal(sample().cpu,null)
  now = 2000
  assert.deepEqual(sample(),{cpu:30,ram:75,used:6000,total:8000})
})

test('exit stops dedicated and newly started distributions while preserving pre-existing work', async t => {
  const processTools = require('node:child_process')
  const calls = []
  t.mock.method(processTools, 'execFile', (_exe, args, _opts, done) => {
    calls.push(args)
    const output = args[0] === '--list' ? 'AlreadyRunning\nUraniumAgents\n' : '/usr/bin/agy\n/usr/bin/agy\n'
    done(null, Buffer.from(output), Buffer.alloc(0))
  })
  const file = require.resolve('../WSL/wslBridge.cjs')
  const previous = require.cache[file]
  delete require.cache[file]
  const bridge = require(file)
  t.after(() => { require.cache[file] = previous })
  await bridge.observeWslStartup()
  if (process.platform === 'win32') {
    for (const distro of ['AlreadyRunning', 'UraniumAgents', 'NewDistro']) {
      assert.equal((await bridge.checkCliInWsl('agy', distro)).nativeLinux, true)
    }
    await bridge.stopWsl()
    assert.deepEqual(calls.filter(args => args[0] === '--terminate'), [
      ['--terminate', 'UraniumAgents'], ['--terminate', 'NewDistro'],
    ])
    assert.equal((await bridge.checkCliInWsl('agy', 'NewDistro')).installed, false)
    await bridge.resumeWsl()
  }
  await bridge.stopWsl({all: true})
  assert.deepEqual(calls.at(-1), ['--shutdown'])
})
