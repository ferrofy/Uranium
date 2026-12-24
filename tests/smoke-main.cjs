if (!process.env.URANIUM_TEST_DIR) throw Error('Launch via npm run smoke')
const { shell, dialog, clipboard } = require('electron')
const versions = require('../Versions/check.cjs')
const check = versions.checkVersion
const { version } = require('../package.json')
const { PROVIDERS } = require('../Backend/Providers/catalog.cjs')
const detector = require('../Backend/Providers/detector.cjs')
const runner = require('../Backend/Providers/authRunner.cjs')
const bridge = require('../WSL/wslBridge.cjs')
globalThis.demoWsl = { response: 0, stopped: 0, started: 0, logins: [], link: '' }
dialog.showMessageBox = async () => ({ response: globalThis.demoWsl.response })
bridge.stopWsl = async () => { globalThis.demoWsl.stopped++ }
bridge.resumeWsl = async () => { globalThis.demoWsl.started++ }
clipboard.writeText = value => { globalThis.demoWsl.link = value }
bridge.checkStatus = ({ distro }) => ({ available: true, ready: true, distro, distroExists: true, wslWorkspacePath: '/mnt/a', workspaceAccessible: true })
bridge.launchLoginInWsl = () => ({ launched: true })
runner.startInteractiveLogin = (agent, cli, cwd, method) => {
  if (method === 'copy') {
    globalThis.demoWsl.logins.push([agent.agentKey, agent.runtime, cli, method])
    return { state: { url: 'https://auth.openai.com/codex/device', code: 'DEMO-0000' }, done: new Promise(() => {}) }
  }
  return { state: {}, done: Promise.resolve() }
}
globalThis.testNetwork = { mode: 'pending', checks: 0, opened: [] }
const network = globalThis.testNetwork
shell.openExternal = async (url) => {
  network.opened.push(url)
}
versions.checkVersion = () => {
  network.checks++
  return check({
    isOnline: () => network.mode !== 'offline',
    fetch: async () => {
      if (network.mode === 'pending')
        await new Promise((resolve) => {
          network.resume = resolve
        })
      if (network.mode === 'server') return new Response(null, { status: 503 })
      return Response.json({ Version: network.mode === 'update' ? '1.2.0' : version })
    },
  })
}
detector.scanSystem = () =>
  PROVIDERS.map((p) => ({
    ...p,
    runtime: 'windows',
    installed: true,
    cliInstalled: true,
    path: 'simulated',
    desktop: false,
  }))
detector.scanWsl = async (distro) =>
  PROVIDERS.map((p) => ({
    ...p,
    runtime: 'wsl',
    wslDistro: distro || 'UraniumAgents',
    installed: true,
    cliInstalled: true,
    path: '/usr/local/bin/' + p.cmd,
    isWindowsInterop: false,
    nativeLinux: true,
    desktop: false,
  }))
detector.scanAgentRuntime = async (agent) =>
  (agent.runtime === 'wsl' ? await detector.scanWsl(agent.wslDistro) : detector.scanSystem())
    .find((p) => p.provider === agent.provider)
runner.probeStatus = async (agent) => ({ identity: agent.providerName + ' demo' })
runner.fetchQuota = async (agent) => [
  { label: agent.provider === 'codex' ? '5h session' : 'Usage', left: 78, reset: Date.now() + 3600000 },
]
runner.fetchModels = async (agent) => {
  if (agent.provider === 'agy') {
    return [
      { id: 'gemini-hydrogen-high', baseId: 'gemini-hydrogen', label: 'Gemini Hydrogen', levels: ['low', 'medium', 'high', 'xhigh'], maxEffort: 'xhigh', available: true },
      { id: 'gemini-helium-high', baseId: 'gemini-helium', label: 'Gemini Helium', levels: ['low', 'medium', 'high', 'xhigh'], maxEffort: 'xhigh', available: true },
      { id: 'gemini-secret-locked', baseId: 'gemini-secret', label: 'Locked Secret Model', levels: ['high'], maxEffort: 'high', available: false, locked: true },
    ]
  }
  return [
    { id: agent.provider + '-default', baseId: agent.provider + '-default', label: agent.providerName + ' Default', levels: ['low', 'high'], maxEffort: 'high', available: true },
  ]
}
globalThis.testPrompts = []
runner.runAgentTask = async (agent, _cli, _cwd, prompt) => {
  globalThis.testPrompts.push({ key: agent.agentKey, runtime: agent.runtime, prompt })
  return {
    response: 'Mark the start and end with two draggable handles.\n\n' +
      '1. Show the selected range on the timeline.\n2. Preview only the selection.\n3. Enable export when the range is valid.\n' +
      '[[PVT_WRITE:Check that the end time is after the start time before enabling export.]]',
    tokens: 180,
  }
}
require('../Backend/Main/main.cjs')
