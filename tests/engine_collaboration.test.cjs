const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { resolvePaths } = require('../Backend/Storage/paths.cjs')
const { createAgentEngine, NETWORK_RETRY_DELAY_MS } = require('../Backend/Engine/AgentEngine.cjs')
const { createIpcHandler } = require('../Backend/Bridge/ipcHandlers.cjs')
const { createDependencyQueue, detectCycle } = require('../Backend/Engine/DependencyQueue.cjs')
const { PROVIDERS } = require('../Backend/Providers/catalog.cjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function setupEngine(t, apiOverrides = {}, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-collab-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const paths = resolvePaths({
    rootDir: dir,
    appRoot: path.resolve(__dirname, '..'),
    resourcesRoot: path.resolve(__dirname, '..'),
  })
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
    probeStatus: async (a) => ({ identity: a.provider + '@example.org' }),
    fetchQuota: async () => [],
    fetchModels: async () => [],
    runAgentTask: async () => ({ response: 'Done', tokens: 5 }),
    ...apiOverrides,
  }
  const engine = createAgentEngine({ paths, api, enableRefreshTimer: false, ...opts })
  t.after(() => engine.dispose())
  const project = engine.addProject(dir, 'Clipper')
  return { dir, paths, engine, project }
}

test('One Go mode (default) creates Continue.md below 10% threshold and hands off #1 -> #2 -> #3', async (t) => {
  const resetFuture = Date.now() + 1800000
  const calls = []
  const quotaState = {
    CodeX_Agent_1: [{ label: '5h', left: 50, reset: resetFuture }],
    Antigravity_Agent_1: [{ label: '5h', left: 55, reset: resetFuture }],
    Kiro_Agent_1: [{ label: '5h', left: 80, reset: resetFuture }],
  }
  const { engine, project } = setupEngine(t, {
    fetchQuota: async (agent) => quotaState[agent.agentKey] || [],
    runAgentTask: async (agent, _cli, _cwd, fullPrompt) => {
      calls.push({ agentKey: agent.agentKey, fullPrompt })
      if (agent.agentKey === 'CodeX_Agent_1') {
        quotaState.CodeX_Agent_1 = [{ label: '5h', left: 8, reset: resetFuture }]
        return { response: 'Step 1 completed' }
      }
      if (agent.agentKey === 'Antigravity_Agent_1') {
        quotaState.Antigravity_Agent_1 = [{ label: '5h', left: 9, reset: resetFuture }]
        return { response: 'Step 2 completed' }
      }
      return { response: 'Step 3 completed' }
    },
  })

  engine.reorderAgents(['CodeX_Agent_1', 'Antigravity_Agent_1', 'Kiro_Agent_1', 'GitHub_Copilot_Agent_1'])
  assert.equal(engine.getWorkspaceSettings().executionMode, 'one_go')
  assert.equal(engine.getWorkspaceSettings().quotaThreshold, 10)
  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')
  await engine.signIn('Kiro_Agent_1')
  await engine.refreshAll()

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    prompt: 'Deliver full sequential pipeline',
    targetAgents: ['CodeX_Agent_1', 'Antigravity_Agent_1', 'Kiro_Agent_1'],
  })
  assert.equal(run.executionMode, 'one_go')
  await run.done

  assert.deepEqual(calls.map((c) => c.agentKey), ['CodeX_Agent_1', 'Antigravity_Agent_1', 'Kiro_Agent_1'])
  assert.match(calls[1].fullPrompt, /Continue\.md/)
  assert.match(calls[2].fullPrompt, /Continue\.md/)
  assert.match(calls[2].fullPrompt, /Deliver full sequential pipeline/)
  const continuePath = path.join(project.path, 'Continue.md')
  assert.ok(fs.existsSync(continuePath))
  const md = fs.readFileSync(continuePath, 'utf8')
  assert.match(md, /Deliver full sequential pipeline/)
  assert.match(md, /## Resume Instructions/)
  assert.match(md, /Step 1 completed/)
  assert.match(md, /Step 2 completed/)
})

test('One Go transfers live low quota once, retains the task on quota errors and honors selection and access', async (t) => {
  const calls = []
  const brief = 'Trim video scenes by timestamp and write tests.'
  let remaining = 88
  let announceLive
  const active = new Promise((resolve) => { announceLive = resolve })
  const { engine, project } = setupEngine(t, {
    fetchQuota: async (agent) => [{ label: '5h', left: agent.provider === 'codex' ? remaining : 85 }],
    runAgentTask: async (agent, _cli, _cwd, prompt, access, signal, progress) => {
      calls.push({ key: agent.agentKey, prompt, access })
      if (agent.provider === 'codex') {
        progress('Mapped the video import path')
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(Error('Stopped')), { once: true })
          announceLive()
        })
      }
      if (agent.provider === 'agy') throw Error('Quota exhausted')
      return { response: 'Verified the plan' }
    },
  })
  const keys = ['CodeX_Agent_1', 'Antigravity_Agent_1', 'Kiro_Agent_1']
  engine.reorderAgents([...keys, 'GitHub_Copilot_Agent_1'])
  for (const key of [...keys, 'GitHub_Copilot_Agent_1']) await engine.signIn(key)
  const run = await engine.sendPrompt({
    projectId: project.id, prompt: brief, access: 'plan', quotaThreshold: 25, targetAgents: [...keys].reverse(),
  })
  await active
  remaining = 22
  await engine.refreshTokensNow(project.id)
  await run.done
  assert.deepEqual(calls.map((item) => item.key), keys)
  assert.ok(calls.every((item) => item.access === 'plan' && item.prompt.includes(brief)))
  assert.match(calls[1].prompt, /Mapped the video import path/)
  assert.match(calls[2].prompt, /Quota exhausted/)
  const chat = engine.getChat(project.id, run.chatId)
  assert.equal(chat.status, 'completed')
  assert.ok(chat.messages.every((message) => message.status === 'completed'))
  assert.equal(chat.messages.at(-1).response, 'Verified the plan')
  assert.deepEqual(chat.activeAgents, [])
  const stopped = await engine.sendPrompt({
    projectId: project.id, chatId: run.chatId, prompt: 'Unrelated task', quotaThreshold: 25, targetAgents: [keys[0]],
  })
  await stopped.done
  assert.equal(engine.getChat(project.id, stopped.chatId).status, 'stopped')
  assert.equal(calls.length, 3)
  assert.doesNotMatch(fs.readFileSync(path.join(project.path, 'Stopped.md'), 'utf8'), /Trim video scenes/)
})

test('Run uses only currently available models and matching effort variants', async (t) => {
  const calls = []
  const { engine, project } = setupEngine(t, {
    fetchModels: async () => [
      { id: 'hydrogen-high', name: 'Hydrogen (High)' },
      { id: 'hydrogen-xhigh', name: 'Hydrogen (Extra High)' },
      { id: 'hydrogen-max', locked: true },
      { id: 'helium-high', name: 'Helium (High)' },
      { id: 'locked', baseId: 'locked', levels: [], locked: true },
    ],
    runAgentTask: async ({ model, effort }) => {
      calls.push({ model, effort })
      return { response: 'done' }
    },
  })
  const key = 'Antigravity_Agent_1'
  await engine.signIn(key)
  engine.saveAgentSettings(key, { model: 'hydrogen-high', effort: 'max' })
  const request = { projectId: project.id, prompt: 'Use my model', targetAgents: [key] }
  await (await engine.sendPrompt(request)).done
  engine.saveAgentSettings(key, { model: 'locked', effort: 'high' })
  await (await engine.sendPrompt(request)).done
  assert.deepEqual(calls, [{ model: 'hydrogen-xhigh', effort: 'xhigh' }, { model: '', effort: '' }])
})

test('Parallel mode runs selected agents concurrently', async (t) => {
  const started = []
  let releaseBoth
  const gate = new Promise((resolve) => {
    releaseBoth = resolve
  })
  const { engine, project } = setupEngine(t, {
    runAgentTask: async (agent) => {
      started.push(agent.agentKey)
      if (started.length === 2) releaseBoth()
      await Promise.race([gate, sleep(500)])
      return { response: agent.agentKey + ' finished' }
    },
  })

  engine.saveWorkspaceSettings({ executionMode: 'parallel' })
  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    prompt: 'Run concurrently',
    targetAgents: ['CodeX_Agent_1', 'Antigravity_Agent_1'],
  })
  assert.equal(run.executionMode, 'parallel')
  await run.done
  assert.equal(started.length, 2)
  assert.ok(started.includes('CodeX_Agent_1'))
  assert.ok(started.includes('Antigravity_Agent_1'))
})

test('A deleted chat cannot be recreated by a late note or provider result', async (t) => {
  let enter
  let finish
  const started = new Promise((resolve) => { enter = resolve })
  const gate = new Promise((resolve) => { finish = resolve })
  const { engine, project, paths } = setupEngine(t, {
    runAgentTask: async () => {
      enter()
      await gate
      return { response: 'Too late [[PVT_WRITE:late note]]' }
    },
  })
  const key = 'CodeX_Agent_1'
  await engine.signIn(key)
  const run = await engine.sendPrompt({ projectId: project.id, prompt: 'Do this task', targetAgents: [key] })
  await started
  assert.throws(() => engine.deleteChat('no-project', run.chatId), /Chat not found/)
  assert.throws(() => engine.renameChat(project.id, run.chatId, 'Running'), /active run/)
  const dirName = engine.getChat(project.id, run.chatId).dirName
  const note = engine.writeAgentPvt(project.id, run.chatId, key, key, 'queued note')
  engine.deleteChat(project.id, run.chatId)
  finish()
  await assert.rejects(note, /Chat not found/)
  await run.done
  assert.equal(fs.existsSync(path.join(paths.historyDir, project.dirName, dirName)), false)
  assert.throws(() => engine.getWork(project.id, run.chatId), /Chat not found/)
  const agent = engine.getAgents().find((item) => item.agentKey === key)
  assert.equal(agent.input, '')
  assert.equal(agent.output, '')
})

test('Antigravity /swarm formats as [swarm] (slashCommand;swarm) in Common and Per-Agent prompts', async (t) => {
  const seen = {}
  const { engine, project } = setupEngine(t, {
    runAgentTask: async (agent, _cli, _cwd, fullPrompt) => {
      seen[agent.agentKey] = fullPrompt
      return { response: 'ok' }
    },
  })
  await engine.signIn('Antigravity_Agent_1')
  await engine.signIn('GitHub_Copilot_Agent_1')
  await engine.signIn('CodeX_Agent_1')

  const commonRun = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    executionMode: 'parallel',
    prompt: '/swarm coordinate parser fix',
    targetAgents: ['Antigravity_Agent_1', 'GitHub_Copilot_Agent_1', 'CodeX_Agent_1'],
  })
  await commonRun.done

  assert.ok(seen.Antigravity_Agent_1.startsWith('[swarm] (slashCommand;swarm)'))
  assert.equal(seen.Antigravity_Agent_1.match(/slashCommand;swarm/g).length, 1)
  assert.ok(seen.GitHub_Copilot_Agent_1.startsWith('/fleet coordinate parser fix'))
  assert.match(seen.Antigravity_Agent_1, /\[swarm\] \(slashCommand;swarm\) coordinate parser fix/)
  assert.ok(seen.GitHub_Copilot_Agent_1.includes('/fleet coordinate parser fix'))
  assert.ok(!seen.CodeX_Agent_1.includes('/swarm coordinate parser fix'))

  const perAgentRun = await engine.sendPrompt({
    projectId: project.id,
    chatId: commonRun.chatId,
    mode: 'individual',
    executionMode: 'parallel',
    promptsByAgent: {
      Antigravity_Agent_1: '/swarm build api endpoints',
      CodeX_Agent_1: 'write unit tests',
    },
    targetAgents: ['Antigravity_Agent_1', 'CodeX_Agent_1'],
  })
  await perAgentRun.done

  assert.ok(seen.Antigravity_Agent_1.startsWith('[swarm] (slashCommand;swarm)'))
  assert.match(seen.Antigravity_Agent_1, /\[swarm\] \(slashCommand;swarm\) build api endpoints/)
  assert.match(seen.CodeX_Agent_1, /write unit tests/)
})

test('network disconnect triggers retrying state with 60s default and cancels immediately on stopRun', async (t) => {
  assert.equal(NETWORK_RETRY_DELAY_MS, 60000)

  const events = []
  let attempts = 0
  const { engine, project } = setupEngine(
    t,
    {
      runAgentTask: async () => {
        attempts += 1
        if (attempts <= 2) {
          throw Object.assign(Error('connect ECONNRESET network disconnected'), { code: 'ECONNRESET' })
        }
        return { response: 'Recovered cleanly' }
      },
    },
    { networkRetryMs: 80, onEvent: (ev) => events.push(ev) },
  )
  await engine.signIn('CodeX_Agent_1')
  const retryRun = await engine.sendPrompt({
    projectId: project.id,
    prompt: 'Sync remote',
    targetAgents: ['CodeX_Agent_1'],
  })
  await retryRun.done

  assert.equal(attempts, 3)
  assert.deepEqual(events.filter((ev) => ev.status === 'retrying').map((ev) => ev.retryAttempt), [1, 2])
  const retryEv = events.find((ev) => ev.type === 'agent-status' && ev.status === 'retrying')
  assert.ok(retryEv)
  assert.equal(retryEv.retryAttempt, 1)
  assert.equal(typeof retryEv.nextRetryAt, 'number')
  assert.ok(retryEv.retryInSec >= 1)
  assert.match(retryEv.error, /ECONNRESET|network/i)

  const cancelEvents = []
  const slowEngine = setupEngine(
    t,
    {
      runAgentTask: async () => {
        throw Error('ERR_INTERNET_DISCONNECTED no internet')
      },
    },
    { networkRetryMs: 60000, onEvent: (ev) => cancelEvents.push(ev) },
  )
  await slowEngine.engine.signIn('CodeX_Agent_1')
  const startedAt = Date.now()
  const cancelRun = await slowEngine.engine.sendPrompt({
    projectId: slowEngine.project.id,
    prompt: 'Wait forever',
    targetAgents: ['CodeX_Agent_1'],
  })
  await sleep(60)
  assert.ok(cancelEvents.some((ev) => ev.status === 'retrying' && ev.retryInSec === 60))
  assert.equal(slowEngine.engine.stopRun(slowEngine.project.id, cancelRun.chatId), true)
  await cancelRun.done
  assert.ok(Date.now() - startedAt < 2000)
  const codexAfter = slowEngine.engine.getAgents().find((a) => a.agentKey === 'CodeX_Agent_1')
  assert.equal(codexAfter.retryAttempt, 0)
  assert.equal(codexAfter.nextRetryAt, null)
  assert.equal(codexAfter.retryInSec, 0)
})

test('prompt fidelity preserves exact Clipper brief verbatim without corruption', async (t) => {
  let capturedPrompt = ''
  const brief = 'Make Clipper\n\nBuild a clean video trimming desktop utility that slices MP4 files by timestamp ranges without re-encoding.'
  const { engine, project } = setupEngine(t, {
    runAgentTask: async (_agent, _cli, _cwd, fullPrompt) => {
      capturedPrompt = fullPrompt
      return { response: 'Plan ready' }
    },
  })
  await engine.signIn('Antigravity_Agent_1')
  const run = await engine.sendPrompt({
    projectId: project.id,
    prompt: brief,
    targetAgents: ['Antigravity_Agent_1'],
  })
  await run.done

  assert.ok(capturedPrompt.includes(brief))
  assert.match(capturedPrompt, /filesystem location only, not the specification/)
  assert.doesNotMatch(capturedPrompt, /Clipboard Clipper/i)
})

test('structured Communication, all-agent Agents_Pvt, Work snapshot, and unlocked-only models work via IPC', async (t) => {
  const { engine, project } = setupEngine(t, {
    fetchModels: async () => [
      { id: 'gemini-hydrogen-high', name: 'Gemini Hydrogen (High)', available: true },
      { id: 'gemini-hydrogen-xhigh', name: 'Gemini Hydrogen (Extra High)', available: true },
      { id: 'gemini-locked-high', name: 'Locked', locked: true },
      { id: 'gemini-unavail', name: 'Unavailable', available: false },
    ],
    runAgentTask: async (agent) => {
      if (agent.agentKey === 'CodeX_Agent_1') {
        return { response: 'Codex finished [[PVT_WRITE:private codex note]]' }
      }
      return { response: 'AGY finished' }
    },
  })
  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')

  const handleIpc = createIpcHandler({ engine })
  const models = await handleIpc(null, 'models', { agentKey: 'Antigravity_Agent_1' })
  assert.equal(models.length, 1)
  assert.equal(models[0].available, true)
  assert.deepEqual(models[0].levels, ['high', 'xhigh'])
  assert.equal(models[0].maxEffort, 'xhigh')

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    executionMode: 'parallel',
    prompt: 'Build status report',
    targetAgents: ['CodeX_Agent_1', 'Antigravity_Agent_1'],
  })
  await run.done

  const log = await handleIpc(null, 'getInterAgentLog', { projectId: project.id, chatId: run.chatId })
  assert.ok(Array.isArray(log.entries) && log.entries.length >= 3)
  for (const entry of log.entries) {
    assert.equal(typeof entry.id, 'string')
    assert.equal(typeof entry.from, 'string')
    assert.equal(typeof entry.to, 'string')
    assert.equal(typeof entry.order, 'string')
    assert.equal(typeof entry.result, 'string')
    assert.equal(typeof entry.message, 'string')
    assert.equal(typeof entry.timestamp, 'string')
  }
  assert.ok(log.entries.some((e) => e.from === 'User' && e.to === 'All'))

  const pvt = await handleIpc(null, 'listAgentsPvt', { projectId: project.id, chatId: run.chatId })
  assert.equal(pvt.length, 4)
  assert.equal(pvt.find((item) => item.agentKey === 'CodeX_Agent_1').content, 'private codex note')
  assert.equal(pvt.find((item) => item.agentKey === 'Kiro_Agent_1').empty, true)

  const work = await handleIpc(null, 'getWork', { projectId: project.id, chatId: run.chatId })
  assert.equal(work.length, 4)
  const codexWork = work.find((w) => w.agentId === 'CodeX_Agent_1')
  assert.equal(codexWork.provider, 'codex')
  assert.equal(codexWork.color, '#10b981')
  assert.equal(codexWork.runtime, 'windows')
  assert.equal(codexWork.status, 'done')
  assert.match(codexWork.input, /Build status report/)
  assert.match(codexWork.output, /Codex finished/)
  assert.equal(typeof codexWork.elapsedMs, 'number')

  const chat = await handleIpc(null, 'getChat', { projectId: project.id, chatId: run.chatId })
  assert.ok(Array.isArray(chat.communication))
  assert.ok(Array.isArray(chat.agentsPvt) && chat.agentsPvt.length === 4)
  assert.ok(Array.isArray(chat.work) && chat.work.length === 4)
})

test('common and individual prompt dispatch inject Task.md and persist chat.json timing', async (t) => {
  const seenPrompts = {}
  const { engine, project, paths } = setupEngine(t, {
    runAgentTask: async (agent, _cli, _cwd, fullPrompt) => {
      seenPrompts[agent.agentKey] = fullPrompt
      await sleep(35)
      return { response: agent.agentKey + ' reply [[PVT_WRITE:notes from ' + agent.agentKey + ']]' }
    },
  })
  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')
  engine.saveTaskMd('CodeX_Agent_1', '# CodeX_Agent_1\nRole: Logic Builder\nAlways verify edge cases.')

  const commonRun = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    executionMode: 'parallel',
    prompt: 'Build health endpoint',
    targetAgents: ['CodeX_Agent_1', 'Antigravity_Agent_1'],
  })
  await commonRun.done

  assert.match(seenPrompts.CodeX_Agent_1, /Always verify edge cases/)
  assert.match(seenPrompts.CodeX_Agent_1, /Build health endpoint/)
  const chat1 = engine.getChat(project.id, commonRun.chatId)
  assert.ok(chat1.totalDurationMs >= 20)
  assert.ok(chat1.lastPromptDurationMs >= 20)
  const codexMsg = chat1.messages.find((m) => m.agentKey === 'CodeX_Agent_1')
  assert.equal(codexMsg.color, '#10b981')
  assert.ok(codexMsg.durationMs >= 20)
  assert.equal(engine.readAgentPvt(project.id, commonRun.chatId, 'CodeX_Agent_1'), 'notes from CodeX_Agent_1')

  const chatJsonPath = path.join(paths.historyDir, project.dirName, chat1.dirName, 'chat.json')
  assert.ok(fs.existsSync(chatJsonPath))

  const individualRun = await engine.sendPrompt({
    projectId: project.id,
    chatId: commonRun.chatId,
    mode: 'individual',
    executionMode: 'parallel',
    promptsByAgent: {
      CodeX_Agent_1: 'Write parser unit tests',
      Antigravity_Agent_1: 'Document API response',
    },
    targetAgents: ['CodeX_Agent_1', 'Antigravity_Agent_1'],
  })
  await individualRun.done

  assert.match(seenPrompts.CodeX_Agent_1, /Write parser unit tests/)
  assert.match(seenPrompts.CodeX_Agent_1, /Build health endpoint/)
  assert.match(seenPrompts.CodeX_Agent_1, /last relevant user brief/)
  assert.doesNotMatch(seenPrompts.CodeX_Agent_1, /Document API response/)
  assert.match(seenPrompts.Antigravity_Agent_1, /Document API response/)
  const chat2 = engine.getChat(project.id, commonRun.chatId)
  assert.ok(chat2.totalDurationMs >= chat1.totalDurationMs)
})

test('WAIT and ASK directives pause agent until target finishes then resume with output', async (t) => {
  let codexCalls = 0
  const events = []
  const { engine, project } = setupEngine(
    t,
    {
      runAgentTask: async (agent, _cli, _cwd, fullPrompt) => {
        if (agent.agentKey === 'CodeX_Agent_1') {
          codexCalls++
          if (codexCalls === 1) {
            return { response: 'Need schema first [[ASK:Kiro_Agent_1:Share API spec]]' }
          }
          assert.match(fullPrompt, /FINAL KIRO SPEC/)
          return { response: 'Implemented using Kiro spec' }
        }
        await sleep(60)
        return { response: 'FINAL KIRO SPEC' }
      },
    },
    { onEvent: (ev) => events.push(ev) },
  )
  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Kiro_Agent_1')

  const started = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    executionMode: 'parallel',
    prompt: 'Collaborate on spec',
    targetAgents: ['CodeX_Agent_1', 'Kiro_Agent_1'],
  })
  await started.done

  assert.equal(codexCalls, 2)
  assert.ok(events.some((ev) => ev.agentKey === 'CodeX_Agent_1' && ev.status === 'waiting' && ev.waitingFor === 'Kiro_Agent_1'))
  const log = engine.getInterAgentLog(project.id, started.chatId)
  assert.ok(log.entries.some((entry) => entry.order === 'Wait' && entry.to === 'Kiro_Agent_1'))
  const chat = engine.getChat(project.id, started.chatId)
  assert.equal(chat.messages.find((m) => m.agentKey === 'CodeX_Agent_1').response, 'Implemented using Kiro spec')
})

test('DependencyQueue rejects cycles, enforces timeouts, and wakes waiters on failAgent', async () => {
  assert.equal(detectCycle({ A: 'B', B: 'C' }, 'C', 'A'), true)
  assert.equal(detectCycle({ A: 'B' }, 'C', 'B'), false)
  const queue = createDependencyQueue({ timeoutMs: 120 })
  const waitA = queue.waitFor('A', 'B')
  await assert.rejects(() => queue.waitFor('B', 'A'), /Deadlock/)
  await assert.rejects(() => waitA, /Timed out/)

  const failQueue = createDependencyQueue({ timeoutMs: 5000 })
  const waiting = failQueue.waitFor('A', 'B')
  failQueue.failAgent('B', 'Target crashed')
  await assert.rejects(() => waiting, /Target crashed/)
})

test('getView exposes roles, handoff, refresh schedule, enriched quota, and custom color', async (t) => {
  const resetFuture = Date.now() + 3600000
  const { engine } = setupEngine(t, {
    fetchQuota: async (agent) => {
      if (agent.agentKey === 'CodeX_Agent_1') {
        return [
          { label: '5h session', left: 9, reset: resetFuture },
          { label: 'Weekly limit', left: 60, reset: resetFuture + 86400000 },
        ]
      }
      return [{ label: 'Usage', left: 82, reset: resetFuture }]
    },
  })

  engine.updateAgent({
    agentKey: 'CodeX_Agent_1',
    color: '#FF5500',
    thresholdPct: 25,
    roles: ['Frontend', 'Security'],
  })
  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')
  await engine.refreshAll()

  const view = engine.getView()
  assert.ok(Array.isArray(view.roles) && view.roles.length > 0)
  assert.equal(view.handoff.state, 'active')
  assert.equal(view.handoff.raceStatus, 'none')
  assert.equal(view.handoff.updatedAt, null)
  assert.equal(typeof view.nextRefreshAt, 'number')
  assert.equal(view.executionMode, 'one_go')
  assert.equal(view.quotaThreshold, 10)

  const codex = view.agents.find((a) => a.agentKey === 'CodeX_Agent_1')
  assert.equal(codex.color, '#FF5500')
  assert.deepEqual(codex.roles, ['Frontend', 'Security'])
  assert.equal(codex.role, 'Frontend, Security')
  assert.equal(codex.creditsLeftPct, 9)
  assert.equal(codex.fiveHourWindow.left, 9)
  assert.equal(codex.weeklyWindow.left, 60)
  assert.equal(codex.belowThreshold, true)
  assert.equal(codex.nextResetAt, resetFuture)
})

test('reorderAgents, global role CRUD, and command query filtering work cleanly', async (t) => {
  const { engine } = setupEngine(t)
  const initialKeys = engine.getAgents().map((a) => a.agentKey)
  const reversed = [...initialKeys].reverse()

  const reordered = engine.reorderAgents(reversed)
  assert.deepEqual(reordered.map((a) => a.agentKey), reversed)
  assert.equal(reordered[0].pos, 1)
  assert.equal(reordered[reordered.length - 1].pos, reordered.length)

  const added = engine.addRole('Perf Audit')
  assert.ok(added.includes('Perf Audit'))
  engine.updateAgent({ agentKey: 'CodeX_Agent_1', roles: ['Frontend', 'Perf Audit'] })

  const edited = engine.editRole('Perf Audit', 'Speed Audit')
  assert.ok(edited.roles.includes('Speed Audit'))
  assert.ok(!edited.roles.includes('Perf Audit'))
  assert.deepEqual(edited.agents.find((a) => a.agentKey === 'CodeX_Agent_1').roles, ['Frontend', 'Speed Audit'])
  assert.match(engine.getTaskMd('CodeX_Agent_1'), /Role:\s*Frontend, Speed Audit/)

  const deleted = engine.deleteRole('Speed Audit')
  assert.ok(!deleted.roles.includes('Speed Audit'))
  assert.deepEqual(deleted.agents.find((a) => a.agentKey === 'CodeX_Agent_1').roles, ['Frontend'])

  const allCodexSlash = engine.getCommands('/').find((g) => g.agentKey === 'CodeX_Agent_1').commands
  assert.ok(allCodexSlash.some((c) => c.command === '/plan'))
  assert.ok(allCodexSlash.some((c) => c.command === '/status'))

  const shortCodex = engine.getCommands('/s').find((g) => g.agentKey === 'CodeX_Agent_1').commands
  assert.ok(shortCodex.length > 0 && shortCodex.every((c) => c.command.startsWith('/s')))
  const splitCodex = engine.getCommands('/', 's').find((g) => g.agentKey === 'CodeX_Agent_1').commands
  assert.deepEqual(splitCodex.map((c) => c.command), shortCodex.map((c) => c.command))
  const queryCodex = engine.getCommands('/', '/st').find((g) => g.agentKey === 'CodeX_Agent_1').commands
  assert.deepEqual(queryCodex.map((c) => c.command), ['/status'])
})

test('handoffs preserve user documents and keep targeted Parallel prompts within their account', async (t) => {
  const calls = []
  const { engine, project, paths } = setupEngine(t, {
    runAgentTask: async (a, _cli, _cwd, prompt) => {
      calls.push({ key: a.agentKey, prompt })
      return { response: 'Done' }
    },
  })
  const keys = ['CodeX_Agent_1', 'Antigravity_Agent_1']
  engine.reorderAgents([...keys, 'GitHub_Copilot_Agent_1', 'Kiro_Agent_1'])
  for (const [i, key] of keys.entries()) {
    await engine.signIn(key)
    const account = engine.registryStore.findByKey(engine.registryStore.load(), key)
    engine.stateStore.updateWindows(account, [{ label: '5h', left: i ? 90 : 5 }], false)
  }
  const filenames = ['Continue.md', 'Stopped.md']
  for (const name of filenames) fs.writeFileSync(path.join(project.path, name), 'Original notes')
  const targeted = await engine.sendPrompt({
    projectId: project.id, executionMode: 'parallel', restrictToTargets: true,
    prompt: 'For Codex only', targetAgents: [keys[0]],
  })
  await targeted.done
  await engine.refreshTokensNow(project.id)
  assert.equal(calls.length, 0)
  assert.equal(engine.getHandoffState(project.id).state, 'stopped')
  assert.ok(engine.getHandoffState(project.id).filePath.startsWith(paths.historyDir))
  const shared = await engine.sendPrompt({
    projectId: project.id, prompt: 'Shared brief', targetAgents: keys,
  })
  await shared.done
  assert.equal(calls.length, 1)
  assert.equal(calls[0].key, keys[1])
  const continuation = engine.getHandoffState(project.id).filePath
  assert.ok(continuation.startsWith(paths.historyDir))
  assert.ok(calls[0].prompt.includes(continuation))
  assert.match(fs.readFileSync(continuation, 'utf8'), /Shared brief/)
  for (const name of filenames) assert.equal(fs.readFileSync(path.join(project.path, name), 'utf8'), 'Original notes')
})

test('auto-handoff writes Continue.md and dispatches fallback below 10% threshold', async (t) => {
  const seen = []
  const events = []
  const resetFuture = Date.now() + 1800000
  const { engine, project } = setupEngine(
    t,
    {
      runAgentTask: async (agent, _cli, _cwd, fullPrompt) => {
        seen.push({ agentKey: agent.agentKey, fullPrompt })
        return { response: 'Completed by ' + agent.agentKey }
      },
    },
    { onEvent: (ev) => events.push(ev) },
  )

  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')
  await engine.signIn('Kiro_Agent_1')

  const codex = engine.registryStore.findByKey(engine.registryStore.load(), 'CodeX_Agent_1')
  const agy = engine.registryStore.findByKey(engine.registryStore.load(), 'Antigravity_Agent_1')
  const kiro = engine.registryStore.findByKey(engine.registryStore.load(), 'Kiro_Agent_1')
  engine.stateStore.updateWindows(codex, [{ label: '5h', left: 8, reset: resetFuture }], false)
  engine.stateStore.updateWindows(agy, [{ label: '5h', left: 55, reset: resetFuture }], false)
  engine.stateStore.updateWindows(kiro, [{ label: '5h', left: 91, reset: resetFuture }], false)

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    executionMode: 'parallel',
    prompt: 'Finish payment validation',
    targetAgents: ['CodeX_Agent_1'],
  })
  await run.done

  const continuePath = path.join(project.path, 'Continue.md')
  assert.ok(fs.existsSync(continuePath))
  const continueMd = fs.readFileSync(continuePath, 'utf8')
  assert.match(continueMd, /Kiro_Agent_1/)
  assert.match(continueMd, /Finish payment validation/)

  assert.equal(seen.length, 1)
  assert.equal(seen[0].agentKey, 'Kiro_Agent_1')
  assert.match(seen[0].fullPrompt, /Continue\.md/)
  assert.match(seen[0].fullPrompt, /CodeX_Agent_1/)

  const handoffState = engine.getHandoffState(project.id)
  assert.equal(handoffState.state, 'handoff')
  assert.equal(handoffState.fileName, 'Continue.md')
  assert.equal(handoffState.fromAgentKey, 'CodeX_Agent_1')
  assert.equal(handoffState.toAgentKey, 'Kiro_Agent_1')
  assert.equal(handoffState.raceStatus, 'claimed_by_fallback')

  assert.ok(events.some((ev) => ev.type === 'handoff' && ev.toAgentKey === 'Kiro_Agent_1'))
  const log = engine.getInterAgentLog(project.id, run.chatId)
  assert.ok(log.entries.some((e) => e.result === 'Handoff' && e.to === 'Kiro_Agent_1'))
})

test('all-low agents write Stopped.md and refreshTokensNow recovers with Continue.md', async (t) => {
  const resetFuture = Date.now() + 1800000
  const events = []
  let resolveResumedRun
  const resumedRunDone = new Promise((resolve) => {
    resolveResumedRun = resolve
  })
  const quotaState = {
    CodeX_Agent_1: [{ label: '5h', left: 9, reset: resetFuture }],
    Antigravity_Agent_1: [{ label: '5h', left: 5, reset: resetFuture }],
  }
  const resumedPrompts = []
  const { engine, project } = setupEngine(
    t,
    {
      fetchQuota: async (agent) => quotaState[agent.agentKey] || [],
      runAgentTask: async (agent, _cli, _cwd, fullPrompt, access) => {
        resumedPrompts.push({ agentKey: agent.agentKey, fullPrompt })
        resolveResumedRun({ agentKey: agent.agentKey, fullPrompt, access })
        return { response: 'Recovered work completed' }
      },
    },
    { onEvent: (ev) => events.push(ev) },
  )

  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')
  await engine.refreshAll()

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    prompt: 'Deploy audit script',
    access: 'plan',
    targetAgents: ['CodeX_Agent_1'],
  })
  await run.done

  assert.ok(fs.existsSync(path.join(project.path, 'Stopped.md')))
  assert.equal(resumedPrompts.length, 0)
  const stoppedState = engine.getHandoffState(project.id)
  assert.equal(stoppedState.state, 'stopped')
  assert.equal(stoppedState.fileName, 'Stopped.md')
  assert.ok(events.some((ev) => ev.type === 'stopped'))

  const prevNextRefreshAt = engine.getView().nextRefreshAt
  await sleep(10)
  quotaState.CodeX_Agent_1 = [{ label: '5h', left: 95, reset: resetFuture + 3600000 }]

  const refreshed = await engine.refreshTokensNow(project.id)
  assert.equal(refreshed.view.refreshMode, 'active')
  assert.equal(refreshed.handoff.state, 'handoff')
  assert.equal(refreshed.handoff.fileName, 'Continue.md')
  assert.equal(refreshed.handoff.toAgentKey, 'CodeX_Agent_1')
  assert.equal(refreshed.handoff.raceStatus, 'original_recovered')

  const resumed = await resumedRunDone
  assert.equal(resumed.agentKey, 'CodeX_Agent_1')
  assert.equal(resumed.access, 'plan')
  assert.match(resumed.fullPrompt, /Continue\.md/)
  assert.match(resumed.fullPrompt, /Deploy audit script/)

  await sleep(30)
  assert.equal(engine.getView().refreshMode, 'idle')
  assert.ok(engine.getView().nextRefreshAt > prevNextRefreshAt)
  const log = engine.getInterAgentLog(project.id, run.chatId)
  assert.ok(log.entries.some((e) => e.order === 'Resumed From Stopped.md'))
})

test('IPC handler wires workspace settings, agent settings, roles, handoff, wslStatus, and instructions', async (t) => {
  const { engine, project, dir, paths } = setupEngine(t)
  const openedPaths = []
  const localMd = path.join(dir, 'custom_common.md')
  fs.writeFileSync(localMd, 'LINKED_LOCAL_RULE', 'utf8')

  const handleIpc = createIpcHandler({
    engine,
    getWindow: () => null,
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [localMd] }) },
    shell: {
      openExternal: async () => true,
      openPath: async (p) => {
        openedPaths.push(p)
        return ''
      },
    },
    clipboard: { writeText: () => {} },
  })

  const ws = await handleIpc(null, 'saveWorkspaceSettings', { executionMode: 'parallel', quotaThreshold: 15 })
  assert.equal(ws.executionMode, 'parallel')
  assert.equal(ws.quotaThreshold, 15)

  const agSettings = await handleIpc(null, 'saveAgentSettings', { agentKey: 'CodeX_Agent_1', color: '#22c55e', runtime: 'wsl' })
  assert.equal(agSettings.color, '#22c55e')
  assert.equal(agSettings.runtime, 'wsl')

  const wsl = await handleIpc(null, 'wslStatus', { distro: 'NoSuchDistro_IPC_Test', probe: false })
  assert.equal(wsl.ready, false)

  const scopes = await handleIpc(null, 'listInstructions')
  assert.ok(scopes.common)
  assert.equal(scopes.providers.length, 4)
  assert.ok(scopes.agents.length >= 4)

  await handleIpc(null, 'saveInstruction', { scope: 'common', id: 'common', content: 'SAVED_VIA_IPC' })
  assert.equal((await handleIpc(null, 'readInstruction', { scope: 'common', id: 'common' })).content, 'SAVED_VIA_IPC')

  await handleIpc(null, 'linkInstructionFile', { scope: 'common', id: 'common', localPath: localMd, mode: 'link' })
  assert.equal((await handleIpc(null, 'readInstruction', { scope: 'common', id: 'common' })).linkedPath, path.resolve(localMd))
  await handleIpc(null, 'unlinkInstructionFile', { scope: 'common', id: 'common' })
  assert.equal((await handleIpc(null, 'readInstruction', { scope: 'common', id: 'common' })).linkedPath, null)

  await handleIpc(null, 'openFolder', { projectId: 'no-project' })
  assert.equal(openedPaths[0], path.join(paths.historyDir, 'No_Project'))
  await assert.rejects(() => handleIpc(null, 'files', { projectId: 'no-project' }), /No Project/)
  assert.equal(project.name, 'Clipper')
})

test('InstructionsStore injects Common, Provider, and Agent tiers in order during sendPrompt', async (t) => {
  const seenPrompts = {}
  const { engine, project } = setupEngine(t, {
    runAgentTask: async (agent, _cli, _cwd, fullPrompt) => {
      seenPrompts[agent.agentKey] = fullPrompt
      return { response: 'Injected ok' }
    },
  })

  engine.saveInstruction('common', 'common', 'COMMON_RULE_ALPHA')
  engine.saveInstruction('provider', 'codex', 'CODEX_RULE_BETA')
  engine.saveInstruction('provider', 'agy', 'AGY_ONLY_GAMMA')
  engine.saveInstruction('agent', 'CodeX_Agent_1', 'CODEX_ONE_DELTA')

  await engine.signIn('CodeX_Agent_1')
  await engine.signIn('Antigravity_Agent_1')

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    executionMode: 'parallel',
    prompt: 'Check instruction tiers',
    targetAgents: ['CodeX_Agent_1', 'Antigravity_Agent_1'],
  })
  await run.done

  const codexPrompt = seenPrompts.CodeX_Agent_1
  assert.ok(codexPrompt.indexOf('COMMON_RULE_ALPHA') < codexPrompt.indexOf('CODEX_RULE_BETA'))
  assert.ok(codexPrompt.indexOf('CODEX_RULE_BETA') < codexPrompt.indexOf('CODEX_ONE_DELTA'))
  assert.ok(!codexPrompt.includes('AGY_ONLY_GAMMA'))

  const agyPrompt = seenPrompts.Antigravity_Agent_1
  assert.ok(agyPrompt.includes('COMMON_RULE_ALPHA'))
  assert.ok(agyPrompt.includes('AGY_ONLY_GAMMA'))
  assert.ok(!agyPrompt.includes('CODEX_RULE_BETA'))
})

test('No Project uses plan access and keeps handoff files inside the individual chat folder', async (t) => {
  let seenCwd = ''
  let seenPrompt = ''
  let seenAccess = ''
  const resetFuture = Date.now() + 1800000
  const { engine, paths } = setupEngine(t, {
    runAgentTask: async (_agent, _cli, cwd, fullPrompt, access) => {
      seenCwd = cwd
      seenAccess = access
      seenPrompt = fullPrompt
      return { response: 'Answered without workspace' }
    },
  })

  const noProj = engine.getView().projects.find((p) => p.id === 'no-project')
  assert.equal(noProj.isNoProject, true)
  assert.throws(() => engine.removeProject('no-project'), /No Project cannot be removed/)

  await engine.signIn('CodeX_Agent_1')
  const createdChat = engine.createChat('no-project', 'New Chat')
  const run = await engine.sendPrompt({
    projectId: 'no-project',
    chatId: createdChat.chatId,
    mode: 'common',
    prompt: 'Explain quantum tunneling clearly for frontend engineers building simulators',
    targetAgents: ['CodeX_Agent_1'],
  })
  await run.done

  const expectedHistoryRoot = path.join(paths.historyDir, 'No_Project')
  assert.ok(seenCwd.startsWith(expectedHistoryRoot))
  assert.equal(seenAccess, 'plan')
  assert.match(seenPrompt, /no-project|history-only/i)

  const summary = engine.getView().projects.find((p) => p.id === 'no-project').chats.find((c) => c.chatId === createdChat.chatId)
  assert.notEqual(summary.title, 'New Chat')
  assert.ok(summary.title.length > 0 && summary.title.length <= 48)

  const codex = engine.registryStore.findByKey(engine.registryStore.load(), 'CodeX_Agent_1')
  engine.stateStore.updateWindows(codex, [{ label: '5h', left: 5, reset: resetFuture }], false)
  const triggered = engine.triggerHandoff({
    projectId: 'no-project',
    chatId: createdChat.chatId,
    fromAgentKey: 'CodeX_Agent_1',
    reason: 'Low credits test',
  })
  assert.equal(triggered.action, 'stopped')
  assert.ok(!fs.existsSync(path.join(expectedHistoryRoot, 'Stopped.md')))
  assert.ok(fs.existsSync(path.join(seenCwd, 'Stopped.md')))
  await engine.signIn('Antigravity_Agent_1')
  const next = engine.triggerHandoff({
    projectId: 'no-project', chatId: createdChat.chatId, fromAgentKey: 'CodeX_Agent_1',
    originalGoal: 'Explain quantum tunneling',
  })
  assert.equal(next.filePath, path.join(seenCwd, 'Continue.md'))
  engine.deleteChat('no-project', createdChat.chatId)
  assert.ok(!fs.existsSync(seenCwd))
})

test('activeRefreshIntervalMs is locked at 60000 and refreshMode tracks active runs', async (t) => {
  let releaseTask
  const gate = new Promise((resolve) => {
    releaseTask = resolve
  })
  let probeCalls = 0
  let releaseProbe
  const probeGate = new Promise((resolve) => {
    releaseProbe = resolve
  })
  const { engine, project } = setupEngine(t, {
    probeStatus: async (agent) => {
      probeCalls++
      await probeGate
      return { identity: agent.provider + '@example.org' }
    },
    runAgentTask: async () => {
      await gate
      return { response: 'Finished long run' }
    },
  })

  assert.equal(engine.getView().activeRefreshIntervalMs, 60000)
  assert.equal(engine.getView().refreshMode, 'idle')

  const signInState = engine.registryStore.findByKey(engine.registryStore.load(), 'CodeX_Agent_1')
  engine.stateStore.markSignedIn(signInState, {
    identity: 'codex@example.org',
    accountLabel: 'codex@example.org',
    authMethod: 'browser',
    windows: [],
  })

  const run = await engine.sendPrompt({
    projectId: project.id,
    mode: 'common',
    prompt: 'Hold run open',
    targetAgents: ['CodeX_Agent_1'],
  })

  assert.equal(engine.getView().refreshMode, 'active')
  const refreshA = engine.refreshAll()
  const refreshB = engine.refreshAll()
  await sleep(10)
  assert.equal(probeCalls, 1)
  releaseProbe()
  await Promise.all([refreshA, refreshB])

  releaseTask()
  await run.done
  assert.equal(engine.getView().refreshMode, 'idle')
})
