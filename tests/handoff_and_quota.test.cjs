const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  DEFAULT_THRESHOLD_PCT,
  DEFAULT_REFRESH_INTERVAL_MS,
  HANDOFF_MESSAGE,
  extractQuotaSummary,
  pickBestFallbackAgent,
  pickNextSequentialAgent,
  buildContinueMd,
  buildStoppedMd,
  createHandoffManager,
} = require('../Backend/Engine/HandoffManager.cjs')
const { buildAgentPrompt } = require('../Backend/Engine/promptBuilder.cjs')
const { buildCommandCatalog, filterCommandsByQuery } = require('../Backend/Providers/slashCatalog.cjs')

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-handoff-test-'))
}

test('extractQuotaSummary defaults to 10% threshold and parses 5h/weekly windows and resets', () => {
  assert.equal(DEFAULT_THRESHOLD_PCT, 10)
  assert.equal(DEFAULT_REFRESH_INTERVAL_MS, 600000)

  const codex = extractQuotaSummary({
    agentKey: 'Codex_Agent_1',
    windows: [
      { label: '5h Window', left: 9.46, reset: 1700000000 },
      { label: 'Weekly 7d', left: 62, reset: 1700500000000 },
    ],
  })
  assert.equal(codex.creditsLeftPct, 9.5)
  assert.equal(codex.fiveHourWindow.label, '5h Window')
  assert.equal(codex.weeklyWindow.label, 'Weekly 7d')
  assert.equal(codex.usageWindow.label, '5h Window')
  assert.equal(codex.nextResetAt, 1700000000000)
  assert.equal(codex.thresholdPct, 10)
  assert.equal(codex.belowThreshold, true)

  const agy = extractQuotaSummary({
    agentKey: 'Antigravity_Agent_1',
    thresholdPct: 30,
    windows: [
      { label: 'Five hour session', left: 28, reset: 1800000000 },
      { label: '7 day limit', left: 75, reset: 1900000000 },
    ],
  })
  assert.equal(agy.creditsLeftPct, 28)
  assert.equal(agy.thresholdPct, 30)
  assert.equal(agy.belowThreshold, true)

  const copilot = extractQuotaSummary({
    agentKey: 'Copilot_Agent_1',
    windows: [{ label: 'Usage % left', left: 120, reset: 0 }],
  })
  assert.equal(copilot.creditsLeftPct, 100)
  assert.equal(copilot.fiveHourWindow, null)
  assert.equal(copilot.weeklyWindow, null)
  assert.equal(copilot.nextResetAt, null)
  assert.equal(copilot.belowThreshold, false)

  const kiro = extractQuotaSummary({
    agentKey: 'Kiro_Agent_1',
    windows: [{ label: 'Usage % left', left: -5, reset: 1700000100 }],
  })
  assert.equal(kiro.creditsLeftPct, 0)
  assert.equal(kiro.belowThreshold, true)

  const empty = extractQuotaSummary({ agentKey: 'Empty_Agent', windows: [] })
  assert.equal(empty.creditsLeftPct, null)
  assert.equal(empty.belowThreshold, false)
  assert.equal(empty.nextResetAt, null)
})

test('pickBestFallbackAgent and pickNextSequentialAgent pick expected agents', () => {
  const agents = [
    { agentKey: 'A', connected: true, explicitLoggedOut: false, thresholdPct: 10, windows: [{ label: 'Usage', left: 8 }], pos: 1 },
    { agentKey: 'B', connected: true, explicitLoggedOut: false, thresholdPct: 10, windows: [{ label: 'Usage', left: 10 }], pos: 2 },
    { agentKey: 'C', connected: true, explicitLoggedOut: true, thresholdPct: 10, windows: [{ label: 'Usage', left: 95 }], pos: 3 },
    { agentKey: 'D', connected: false, explicitLoggedOut: false, thresholdPct: 10, windows: [{ label: 'Usage', left: 99 }], pos: 4 },
    { agentKey: 'E', connected: true, explicitLoggedOut: false, thresholdPct: 70, windows: [{ label: 'Usage', left: 65 }], pos: 5 },
    { agentKey: 'F', connected: true, explicitLoggedOut: false, thresholdPct: 10, windows: [{ label: 'Usage', left: 55 }], pos: 7 },
    { agentKey: 'G', connected: true, explicitLoggedOut: false, thresholdPct: 10, windows: [{ label: 'Usage', left: 55 }], pos: 6 },
  ]
  assert.equal(pickBestFallbackAgent(agents, 'A').agentKey, 'G')
  assert.equal(pickBestFallbackAgent(agents.slice(0, 5), 'A'), null)

  const seqAgents = [
    { agentKey: 'Agent_1', connected: true, thresholdPct: 10, windows: [{ label: 'Usage', left: 5 }], pos: 1 },
    { agentKey: 'Agent_2', connected: true, thresholdPct: 10, windows: [{ label: 'Usage', left: 40 }], pos: 2 },
    { agentKey: 'Agent_3', connected: true, thresholdPct: 10, windows: [{ label: 'Usage', left: 90 }], pos: 3 },
  ]
  assert.equal(pickNextSequentialAgent(seqAgents, 'Agent_1', new Set(['Agent_1'])).agentKey, 'Agent_2')
  assert.equal(pickNextSequentialAgent(seqAgents, 'Agent_2', new Set(['Agent_1', 'Agent_2'])).agentKey, 'Agent_3')
  assert.equal(pickNextSequentialAgent(seqAgents, 'Agent_3', new Set(['Agent_1', 'Agent_2', 'Agent_3'])), null)
})

test('default 10% and custom thresholds trigger Continue.md with v1.0.0 sections', () => {
  const dir = makeTempDir()
  try {
    let clock = 1700000000000
    const manager = createHandoffManager({ now: () => clock })
    const triggerDefault = {
      agentKey: 'Codex_Agent_1',
      providerName: 'Codex',
      connected: true,
      windows: [{ label: '5h', left: 11, reset: 1700003600 }],
    }
    const fallback = {
      agentKey: 'Antigravity_Agent_1',
      providerName: 'Antigravity',
      connected: true,
      windows: [{ label: '5h', left: 82, reset: 1700007200 }],
    }

    const noop = manager.evaluateAndHandle({
      projectId: 'p1',
      projectPath: dir,
      chatId: 'c1',
      triggerAgent: triggerDefault,
      agents: [triggerDefault, fallback],
      originalGoal: 'Complete remaining parser tests',
      tasks: ['Finish parser'],
      doneTasks: ['Create schema'],
      modifiedFiles: ['Backend/parser.cjs'],
      notes: 'Keep API compatible',
      planning: 'Patch parser then run tests',
    })
    assert.equal(noop.action, 'none')
    assert.equal(fs.existsSync(path.join(dir, 'Continue.md')), false)

    const lowTrigger = {
      ...triggerDefault,
      thresholdPct: 10,
      windows: [{ label: '5h', left: 9, reset: 1700003600 }],
    }
    const handoff = manager.evaluateAndHandle({
      projectId: 'p1',
      projectPath: dir,
      chatId: 'c1',
      triggerAgent: lowTrigger,
      agents: [lowTrigger, fallback],
      sequential: true,
    })
    assert.equal(handoff.action, 'handoff')
    assert.equal(handoff.toAgent.agentKey, 'Antigravity_Agent_1')
    assert.equal(handoff.state.state, 'handoff')
    assert.equal(handoff.state.raceStatus, 'waiting_reset')
    assert.ok(handoff.state.claimToken)
    assert.match(handoff.handoffPrompt, /Continue\.md/)
    assert.equal(fs.existsSync(handoff.filePath), true)

    const md = fs.readFileSync(handoff.filePath, 'utf8')
    assert.match(md, /## Status/)
    assert.match(md, /## Original Goal\nComplete remaining parser tests/)
    assert.match(md, /## Completed\n- \[x\] Create schema/)
    assert.match(md, /## Modified Files\n- Backend\/parser\.cjs/)
    assert.match(md, /## Remaining Tasks\n- \[ \] Finish parser/)
    assert.match(md, /## Decisions & Notes\nKeep API compatible/)
    assert.match(md, /## Resume Instructions\nPatch parser then run tests/)
    assert.match(md, /## Handoff Metadata/)
    assert.ok(md.includes(handoff.state.claimToken))
    assert.match(md, /Threshold: 10%/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Stopped.md created when all agents are low with nextRefreshAt +10 minutes and resumes on recovery', () => {
  const dir = makeTempDir()
  try {
    let clock = 1700000000000
    const manager = createHandoffManager({ refreshIntervalMs: 600000, now: () => clock })
    const a1 = {
      agentKey: 'Codex_Agent_1',
      providerName: 'Codex',
      connected: true,
      windows: [{ label: '5h', left: 9, reset: 1700003600 }],
    }
    const a2 = {
      agentKey: 'Kiro_Agent_1',
      providerName: 'Kiro',
      connected: true,
      windows: [{ label: 'Usage', left: 5, reset: 1700001800 }],
    }

    const stopped = manager.evaluateAndHandle({
      projectId: 'p2',
      projectPath: dir,
      chatId: 'c2',
      triggerAgent: a1,
      agents: [a1, a2],
      tasks: ['Implement export'],
      doneTasks: ['Wire route'],
      pendingPrompt: 'Resume export work',
      instructions: 'Preserve API contract',
      planning: 'Write exporter and verify',
    })
    assert.equal(stopped.action, 'stopped')
    assert.equal(stopped.toAgent, null)
    assert.equal(stopped.state.state, 'stopped')
    assert.equal(stopped.state.fileName, 'Stopped.md')
    assert.equal(stopped.state.nextRefreshAt, clock + 600000)

    const stoppedMd = fs.readFileSync(stopped.filePath, 'utf8')
    assert.match(stoppedMd, /## Tasks\n- \[ \] Implement export/)
    assert.match(stoppedMd, /## Done Tasks\n- \[x\] Wire route/)
    assert.match(stoppedMd, /## Prompt For Next AI\nResume export work/)
    assert.match(stoppedMd, /## AI Instructions\nPreserve API contract/)
    assert.match(stoppedMd, /## AI Planning\nWrite exporter and verify/)
    assert.ok(stoppedMd.includes(HANDOFF_MESSAGE))
    assert.ok(stoppedMd.includes(stopped.state.claimToken))
    assert.match(stoppedMd, /Reserve Note:.*10% threshold/)

    clock += 600000
    const stillLow = manager.resolveOnRefresh({
      projectId: 'p2',
      projectPath: dir,
      agents: [a1, a2],
    })
    assert.equal(stillLow.action, 'none')
    assert.equal(stillLow.state.state, 'stopped')
    assert.equal(stillLow.state.nextRefreshAt, clock + 600000)

    clock += 600000
    const recoveredA2 = { ...a2, windows: [{ label: 'Usage', left: 90, reset: 1700010000 }] }
    const resumed = manager.resolveOnRefresh({
      projectId: 'p2',
      projectPath: dir,
      agents: [a1, recoveredA2],
    })
    assert.equal(resumed.action, 'resume')
    assert.equal(resumed.toAgent.agentKey, 'Kiro_Agent_1')
    assert.equal(resumed.state.state, 'handoff')
    assert.equal(resumed.state.raceStatus, 'claimed_by_fallback')
    assert.equal(path.basename(resumed.filePath), 'Continue.md')
    const resumedMd = fs.readFileSync(resumed.filePath, 'utf8')
    assert.match(resumedMd, /Resumed from Stopped\.md/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('race condition guards prevent duplicate claims and allow original_recovered before claim', () => {
  const dir = makeTempDir()
  try {
    let clock = 1700000000000
    const manager = createHandoffManager({ now: () => clock })
    const origLow = {
      agentKey: 'Orig',
      connected: true,
      windows: [{ label: '5h', left: 8, reset: 1700001000 }],
    }
    const fallback1 = {
      agentKey: 'Fallback1',
      connected: true,
      windows: [{ label: '5h', left: 80, reset: 1700002000 }],
    }
    const fallback2 = {
      agentKey: 'Fallback2',
      connected: true,
      windows: [{ label: '5h', left: 60, reset: 1700002000 }],
    }

    const h1 = manager.evaluateAndHandle({
      projectId: 'race1',
      projectPath: dir,
      triggerAgent: origLow,
      agents: [origLow, fallback1, fallback2],
    })
    const wrongToken = manager.claimHandoff({
      projectId: 'race1',
      agentKey: 'Fallback1',
      claimToken: 'bad-token',
    })
    assert.equal(wrongToken.ok, false)
    assert.equal(wrongToken.reason, 'invalid_claim_token')

    const firstClaim = manager.claimHandoff({
      projectId: 'race1',
      agentKey: 'Fallback1',
      claimToken: h1.state.claimToken,
    })
    assert.equal(firstClaim.ok, true)
    assert.equal(firstClaim.state.raceStatus, 'claimed_by_fallback')
    assert.equal(firstClaim.state.claimedByAgentKey, 'Fallback1')

    const secondClaim = manager.claimHandoff({
      projectId: 'race1',
      agentKey: 'Fallback2',
      claimToken: h1.state.claimToken,
    })
    assert.equal(secondClaim.ok, false)
    assert.equal(secondClaim.reason, 'already_claimed')

    const origRecovered = { ...origLow, windows: [{ label: '5h', left: 95, reset: 1700010000 }] }
    const afterClaimRefresh = manager.resolveOnRefresh({
      projectId: 'race1',
      projectPath: dir,
      agents: [origRecovered, fallback1, fallback2],
    })
    assert.equal(afterClaimRefresh.action, 'none')
    assert.equal(afterClaimRefresh.state.raceStatus, 'claimed_by_fallback')

    const h2 = manager.evaluateAndHandle({
      projectId: 'race2',
      projectPath: dir,
      triggerAgent: origLow,
      agents: [origLow, fallback1],
    })
    const recoveredBeforeClaim = manager.resolveOnRefresh({
      projectId: 'race2',
      projectPath: dir,
      agents: [origRecovered, fallback1],
    })
    assert.equal(recoveredBeforeClaim.action, 'original_recovered')
    assert.equal(recoveredBeforeClaim.toAgent.agentKey, 'Orig')
    assert.equal(recoveredBeforeClaim.state.raceStatus, 'original_recovered')

    const lateFallback = manager.claimHandoff({
      projectId: 'race2',
      agentKey: 'Fallback1',
      claimToken: h2.state.claimToken,
    })
    assert.equal(lateFallback.ok, false)
    assert.equal(lateFallback.reason, 'original_recovered')

    const completed = manager.markCompleted({ projectId: 'race2' })
    assert.equal(completed.state, 'active')
    assert.equal(completed.claimToken, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('promptBuilder preserves roles, verbatim brief, slash prefix, and handoffContext', () => {
  const prompt = buildAgentPrompt({
    agent: { agentKey: 'Antigravity_Agent_1', providerName: 'Antigravity', role: 'Legacy', roles: ['Backend', 'Tester'] },
    collaborators: [{ agentKey: 'Codex_1', roles: ['Architect', 'UI'] }],
    userPrompt: 'Make Clipper\n\nTrim MP4 clips cleanly by timestamp.',
    projectBrief: 'Make Clipper\n\nTrim MP4 clips cleanly by timestamp.',
    projectPath: 'A:/Projects/Clipper',
    executionMode: 'one_go',
    slashPrefix: '[swarm] (slashCommand;swarm)',
    handoffContext: {
      fileName: 'Continue.md',
      filePath: 'A:/Projects/Clipper/Continue.md',
      fromAgentKey: 'CodeX_Agent_1',
      reason: 'Low quota',
      claimToken: 'tok-1',
    },
  })
  assert.ok(prompt.startsWith('[swarm] (slashCommand;swarm)'))
  assert.match(prompt, /Role: Backend, Tester/)
  assert.match(prompt, /Codex_1 \(Architect, UI\)/)
  assert.match(prompt, /filesystem location only, not the specification/)
  assert.match(prompt, /One Go \(sequential\)/)
  assert.ok(prompt.includes('Make Clipper\n\nTrim MP4 clips cleanly by timestamp.'))
  assert.doesNotMatch(prompt, /Clipboard Clipper/i)
  assert.match(prompt, /Continue\.md/)
  assert.match(prompt, /CodeX_Agent_1/)
  assert.match(prompt, /tok-1/)

  const cMd = buildContinueMd({ projectName: 'Demo', originalGoal: 'Ship v1.0.0' })
  const sMd = buildStoppedMd({ projectName: 'Demo' })
  assert.match(cMd, /## Original Goal\nShip v1\.0\.0/)
  assert.match(cMd, /## Resume Instructions/)
  assert.ok(sMd.includes(HANDOFF_MESSAGE))
})

test('filterCommandsByQuery filters prefix queries case-insensitively and returns all for /', () => {
  const groups = [
    {
      agentKey: 'Test_Agent',
      commands: [
        { prefix: '/', command: '/status', description: 'status' },
        { prefix: '/', command: '/spec', description: 'spec' },
        { prefix: '/', command: '/analyze', description: 'analyze' },
        { prefix: '@', command: '@agent', description: 'agent' },
        { prefix: '$', command: '$skill', description: 'skill' },
        { prefix: '#', command: '#comm', description: 'comm' },
      ],
    },
  ]

  const sOnly = filterCommandsByQuery(groups, '/s')
  assert.deepEqual(
    sOnly[0].commands.map((c) => c.command),
    ['/status', '/spec', '$skill'],
  )

  const aOnly = filterCommandsByQuery(groups, '/A')
  assert.deepEqual(
    aOnly[0].commands.map((c) => c.command),
    ['/analyze', '@agent'],
  )

  const all = filterCommandsByQuery(groups, '/')
  assert.equal(all[0].commands.length, 6)

  const catalog = buildCommandCatalog([
    { agentKey: 'Codex_1', label: 'Codex 1', provider: 'codex', providerName: 'Codex', color: '#10b981', role: 'Dev' },
  ], '/s')
  assert.ok(catalog[0].commands.length > 0)
  assert.ok(catalog[0].commands.every((c) => c.prefix === '/' && c.command.slice(1).toLowerCase().startsWith('s')))
})
