const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { PROVIDERS, COMING_SOON, DEFAULT_COLORS, getDefaultColor, isValidHexColor, normalizeHexColor } = require('../Backend/Providers/catalog.cjs')
const { buildTaskCommand, buildLoginCommand, sanitizeWslEnv } = require('../Backend/Providers/commands.cjs')
const { scanSystem } = require('../Backend/Providers/detector.cjs')
const {
  parseOutput,
  normalizeModels,
  kiroWindows,
  parseActivity,
  isNetworkError,
  isQuotaError,
  isAuthError,
  classifyError,
  formatError,
  clampEffortToModel,
} = require('../Backend/Providers/parsers.cjs')
const {
  buildCommandCatalog,
  isSlashCommandSupported,
  formatSlashCommand,
  formatPromptSlashCommands,
} = require('../Backend/Providers/slashCatalog.cjs')
const {
  DEFAULT_LOGIN_URLS,
  getDefaultLoginUrl,
  isAllowedLoginUrl,
  isAllowedExternalUrl,
  extractLoginUrl,
  extractVerificationCode,
} = require('../Backend/Bridge/loginUrls.cjs')
const github = require('../Backend/Providers/github.cjs')

test('only 4 active providers with exact colors, auth methods, and no Cursor, Claude, or M365', () => {
  assert.equal(PROVIDERS.length, 4)
  const ids = PROVIDERS.map((p) => p.provider)
  assert.deepEqual(ids, ['agy', 'codex', 'github', 'kiro'])
  assert.ok(!ids.includes('cursor'))
  assert.ok(!ids.includes('claude'))
  assert.ok(!ids.includes('m365'))
  const byId = Object.fromEntries(PROVIDERS.map((p) => [p.provider, p]))
  assert.equal(byId.agy.color, '#38bdf8')
  assert.equal(byId.agy.authMethod, 'browser')
  assert.equal(byId.codex.color, '#10b981')
  assert.equal(byId.codex.authMethod, 'browser')
  assert.equal(byId.codex.agentDataDir, 'CodeX')
  assert.equal(byId.codex.dataDir, 'CodeX')
  assert.equal(byId.kiro.color, '#f43f5e')
  assert.equal(byId.kiro.authMethod, 'system')
  assert.equal(byId.github.color, '#a855f7')
  assert.equal(byId.github.authMethod, 'system')
  assert.deepEqual(DEFAULT_COLORS, {
    agy: '#38bdf8',
    codex: '#10b981',
    kiro: '#f43f5e',
    github: '#a855f7',
  })
  assert.equal(getDefaultColor('agy'), '#38bdf8')
  assert.equal(normalizeHexColor('#ABCDEF'), '#abcdef')
  assert.equal(normalizeHexColor('bad', '#10b981'), '#10b981')
  assert.equal(isValidHexColor('#38bdf8'), true)
  assert.match(COMING_SOON.label, /Claude, Local AI's, Other/)
  assert.equal(fs.existsSync(path.resolve(__dirname, '..', 'Backend', 'Providers', 'cursorUsage.cjs')), false)
  assert.equal(fs.existsSync(path.resolve(__dirname, '..', 'Backend', 'Main', 'cursorDashboard.cjs')), false)
  const scanned = scanSystem()
  assert.equal(scanned.some((item) => item.provider === 'cursor'), false)
  assert.deepEqual(scanned.map((item) => item.provider), ['agy', 'codex', 'github', 'kiro'])
})

test('provider commands, parsers, and quotas work cleanly without Cursor', () => {
  const flags = {
    codex: '--dangerously-bypass-approvals-and-sandbox',
    agy: '--dangerously-skip-permissions',
    github: '--allow-all',
    kiro: '--trust-all-tools',
  }
  for (const [provider, flag] of Object.entries(flags)) {
    const [, turboArgs] = buildTaskCommand({ provider, providerName: provider, model: 'm1', effort: 'high' }, provider, 'hi', 'turbo')
    const [, planArgs] = buildTaskCommand({ provider, providerName: provider, model: 'm1', effort: 'high' }, provider, 'hi', 'plan')
    assert.ok(turboArgs.includes(flag))
    assert.ok(!planArgs.includes(flag))
  }
  assert.throws(() => buildTaskCommand({ provider: 'cursor', providerName: 'Cursor' }, 'cursor', 'hi', 'plan'), /Unsupported provider/)
  assert.deepEqual(buildLoginCommand({ provider: 'codex', providerName: 'Codex' }, 'codex')[1], ['login'])
  assert.deepEqual(buildLoginCommand({ provider: 'agy', providerName: 'Antigravity' }, 'agy')[1], ['login'])
  assert.deepEqual(buildLoginCommand({ provider: 'github', providerName: 'GitHub Copilot' }, 'copilot', 'web')[1], ['login', '--web-flow'])

  const codexOut = '{"type":"item.completed","item":{"type":"agent_message","text":"OK"}}\n{"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":7}}'
  assert.deepEqual(parseOutput('codex', codexOut), { response: 'OK', tokens: 10 })
  const agyOut = '{"event":"step_update","step_update":{"step_type":"CORTEX_STEP_TYPE_RUN_COMMAND","state":"RUNNING"}}\n{"event":"result","result":{"status":"SUCCESS","response":"Done","usage":{"total_tokens":20}}}'
  assert.deepEqual(parseOutput('agy', agyOut), { response: 'Done', tokens: 20 })
  assert.equal(parseActivity('codex', '{"type":"item.started","item":{"type":"command_execution"}}'), 'Command started')
  assert.match(parseActivity('agy', '{"step_update":{"step_type":"CORTEX_STEP_TYPE_RUN_COMMAND","state":"RUNNING"}}'), /run command/)

  assert.equal(kiroWindows('Monthly usage: 250 / 1,000 credits')[0].left, 75)
  assert.equal(kiroWindows('Monthly credits 20% remaining')[0].left, 20)
  assert.deepEqual(
    github.windows({
      quotaSnapshots: {
        chat: { entitlementRequests: 100, remainingPercentage: 91.5, hasQuota: true },
        completions: { entitlementRequests: 1000, remainingPercentage: 100, hasQuota: true },
      },
    }),
    [{ label: 'Monthly', left: 91, reset: 0 }],
  )
})

test('Copilot CLI flags, stdin piping, and output/error parsing are hardened', () => {
  const [, autoArgs, autoInput] = buildTaskCommand(
    { provider: 'github', providerName: 'GitHub Copilot', model: 'auto', effort: 'high' },
    'copilot',
    'check tests',
    'turbo',
  )
  assert.ok(autoArgs.includes('--no-auto-update'))
  assert.ok(autoArgs.includes('--no-color'))
  assert.ok(autoArgs.includes('--silent'))
  assert.ok(autoArgs.includes('--no-ask-user'))
  assert.ok(autoArgs.includes('--trust-folder'))
  assert.ok(autoArgs.includes('--allow-all'))
  assert.ok(!autoArgs.includes('--reasoning-effort'))
  assert.equal(autoInput, '')

  const [, emptyModelArgs] = buildTaskCommand(
    { provider: 'github', providerName: 'GitHub Copilot', model: '', effort: 'high' },
    'copilot',
    'check tests',
    'plan',
  )
  assert.ok(!emptyModelArgs.includes('--reasoning-effort'))
  assert.ok(emptyModelArgs.includes('--plan'))

  const [, modelArgs] = buildTaskCommand(
    { provider: 'github', providerName: 'GitHub Copilot', model: 'gpt-5', effort: 'high' },
    'copilot',
    'check tests',
    'edit',
  )
  assert.ok(modelArgs.includes('--model'))
  assert.ok(modelArgs.includes('gpt-5'))
  assert.ok(modelArgs.includes('--reasoning-effort'))
  assert.ok(modelArgs.includes('high'))

  if (process.platform === 'win32') {
    const bigPrompt = 'x'.repeat(25000)
    const [, bigArgs, bigInput] = buildTaskCommand(
      { provider: 'github', providerName: 'GitHub Copilot', model: '', effort: '' },
      'copilot',
      bigPrompt,
      'turbo',
    )
    assert.ok(bigArgs.includes('Follow the full instructions provided on standard input.'))
    assert.equal(bigInput, bigPrompt)
  }

  assert.deepEqual(parseOutput('github', 'Clean plain text reply'), { response: 'Clean plain text reply', tokens: 0 })
  const jsonl = '{"type":"assistant.message","data":{"content":"Fixed bug"}}\n{"type":"result","usage":{"input_tokens":12,"output_tokens":8}}'
  assert.deepEqual(parseOutput('github', jsonl), { response: 'Fixed bug', tokens: 20 })
  assert.throws(() => parseOutput('github', '{"type":"error","message":"Quota exceeded"}'), /Quota or rate limit/)
  assert.throws(() => parseOutput('github', 'error: unexpected flag --bad'), /unexpected flag/)
  assert.throws(() => parseOutput('github', '   '), /empty response/)
  assert.equal(parseActivity('github', '{"type":"tool.execution_start"}'), 'Tool started')
})

test('Antigravity /swarm formatting and provider slash command mapping work cleanly', () => {
  assert.equal(isSlashCommandSupported('agy', '/swarm'), true)
  assert.equal(isSlashCommandSupported('github', '/swarm'), true)
  assert.equal(isSlashCommandSupported('codex', '/swarm'), false)
  assert.equal(isSlashCommandSupported('kiro', '/swarm'), false)

  assert.equal(formatSlashCommand('agy', '/swarm', 'coordinate build'), '[swarm] (slashCommand;swarm) coordinate build')
  assert.equal(formatSlashCommand('agy', '/plan', 'outline'), '[plan] (slashCommand;plan) outline')
  assert.equal(formatSlashCommand('github', '/swarm', 'run audit'), '/fleet run audit')
  assert.equal(formatSlashCommand('codex', '/swarm', 'run audit'), 'run audit')
  assert.equal(formatSlashCommand('kiro', '/swarm'), '')

  assert.equal(formatPromptSlashCommands('agy', '/swarm fix login'), '[swarm] (slashCommand;swarm) fix login')
  assert.equal(formatPromptSlashCommands('agy', '[swarm] (slashCommand;swarm) fix login'), '[swarm] (slashCommand;swarm) fix login')
  assert.equal(formatPromptSlashCommands('agy', '/src/main.ts check line 4'), '/src/main.ts check line 4')
  assert.equal(formatPromptSlashCommands('github', '/swarm fix tests'), '/fleet fix tests')

  const [, agyArgs] = buildTaskCommand(
    { provider: 'agy', providerName: 'Antigravity', model: '', effort: '' },
    'agy',
    '/swarm inspect repo',
    'plan',
  )
  assert.equal(agyArgs.at(-1), '[swarm] (slashCommand;swarm) inspect repo')

  const [, ghArgs] = buildTaskCommand(
    { provider: 'github', providerName: 'GitHub Copilot', model: '', effort: '' },
    'copilot',
    '/swarm inspect repo',
    'plan',
  )
  assert.equal(ghArgs[1], 'inspect repo')
  assert.ok(ghArgs.includes('--fleet'))
})

test('pasted and Markdown-escaped slash commands route only at a command boundary', () => {
  for (const token of ['/swarm', '[swarm](slashCommand;swarm)', '[swarm] (slashCommand;swarm)',
    '[swarm]\\(slashCommand;swarm)', '\\[swarm\\]\\(slashCommand;swarm\\)']) {
    const prompt = token + '\nReview files\nPreserve /swarm in examples'
    const body = 'Review files\nPreserve /swarm in examples'
    const formatted = formatPromptSlashCommands('agy', prompt)
    assert.equal(formatted, '[swarm] (slashCommand;swarm)\n' + body)
    assert.equal(formatPromptSlashCommands('agy', formatted), formatted)
    assert.equal(formatPromptSlashCommands('github', prompt), '/fleet\n' + body)
    assert.equal(formatPromptSlashCommands('kiro', prompt), body)
    assert.equal(formatPromptSlashCommands('codex', prompt), body)
  }
  for (const literal of ['See /swarm', '/swarm/plan', '/swarm.md', '[swarm](slashCommand;plan)', '/usr/bin/agy']) {
    assert.equal(formatPromptSlashCommands('agy', literal), literal)
  }
})

test('Copilot accepts JSON answers, reports late failures and preserves long fleet briefs', () => {
  const json = '{"project":"Clipper","status":"ready"}'
  assert.deepEqual(parseOutput('github', json), { response: json, tokens: 0 })
  const message = '{"type":"assistant.message","data":{"content":"Reviewing"}}'
  assert.throws(() => parseOutput('github',
    message + '\n{"type":"session.error","data":{"message":"503 Service Unavailable"}}'), /Network disconnected/)
  const args = buildTaskCommand({ provider: 'github' }, 'copilot', '[swarm](slashCommand;swarm) - review', 'edit')
  assert.ok(args[1].includes('--fleet'))
  assert.equal(args[2], '- review')
  if (process.platform === 'win32') {
    const text = '"'.repeat(16500)
    assert.equal(buildTaskCommand({ provider: 'github' }, 'copilot', text)[2], text)
  }
  assert.deepEqual(github.windows({ quotaSnapshots: {
    premium_interactions: { entitlementRequests: 20, hasQuota: false, remainingPercentage: 0 },
    chat: { entitlementRequests: 0, hasQuota: false, remainingPercentage: 0 },
  } }), [{ label: 'Premium', left: 0, reset: 0 }])
})

test('mixed provider diagnostics preserve JSON replies and surface terminal errors for retry', () => {
  const sample = '{"type":"message","content":"requested JSON document"}'
  assert.equal(parseOutput('github', sample).response, sample)
  const stream = 'Warning: new release available\n{"type":"assistant.message","data":{"content":"Ready"}}'
  assert.equal(parseOutput('github', stream).response, 'Ready')
  assert.throws(() => parseOutput('github', stream +
    '\n{"type":"session.error","data":{"message":"503 Service Unavailable"}}'), /Network disconnected/)
  const example = 'An example follows.\n' + stream
  assert.equal(parseOutput('github', example).response, example)
  const agy = '{"event":"step_update"}\nnull\n{"event":"error","error":{"message":"Quota exceeded"}}'
  assert.throws(() => parseOutput('agy', agy), /Quota or rate limit/)
  assert.throws(() => parseOutput('agy', 'null'), /no final response/)
  assert.equal(parseActivity('github', 'null'), '')
  assert.equal(classifyError(formatError('ENOENT')).kind, 'cli')
})

test('per-account model access, auto mode, effort caps and absent effort metadata', () => {
  const rows = normalizeModels('github', [
    { id: 'auto', efforts: ['low', 'high'] },
    { id: 'one', capabilities: { supports: { reasoningEffort: ['low', 'high', 'xhigh'] } }, maxEffort: 'high' },
    { id: 'two', availability: { status: 'not_entitled' } },
    { id: 'three', policy: { state: 'denied' } },
    { id: 'four', label: 'Premium 🔒' },
    { id: 'five', allowed: false },
    { id: 'six', name: 'Internal model', label: 'Premium (Locked)' },
  ])
  assert.deepEqual(rows.map(m => [m.id, m.levels]), [['auto', []], ['one', ['low', 'high']]])
  assert.deepEqual(normalizeModels('kiro', [{ model_id: 'one' }])[0].levels, [])
  assert.equal(normalizeModels('github', [{ id: 'one', label: 'My model' }])[0].label, 'My model')
  const [agy] = normalizeModels('agy', [
    { id: 'gemini-helium-xhigh', name: 'Gemini Helium (Extra High)' },
    { id: 'gemini-helium-max', name: 'Gemini Helium (Max) Locked' },
  ])
  assert.equal(agy.label, 'Gemini Helium')
  assert.deepEqual(agy.levels, ['xhigh'])
})

test('runtime model normalization filters locked, gated, disabled, and unavailable entries', () => {
  const agyModels = normalizeModels('agy', [
    { id: 'gemini-hydrogen-low', name: 'Gemini Hydrogen (Low)' },
    { id: 'gemini-hydrogen-medium', name: 'Gemini Hydrogen (Medium)' },
    { id: 'gemini-hydrogen-high', name: 'Gemini Hydrogen (High)' },
    { id: 'gemini-hydrogen-xhigh', name: 'Gemini Hydrogen (Extra High)' },
    { id: 'gemini-helium-high', name: 'Gemini Helium (High)', available: true },
    { id: 'gemini-locked-high', name: 'Locked Model', locked: true },
    { id: 'gemini-hidden-high', name: 'Hidden Model', hidden: true },
    { id: 'gemini-gated-high', name: 'Pro Model', gated: true },
    { id: 'gemini-upgrade-high', name: 'Ultra Model', requiresUpgrade: true },
    { id: 'gemini-disabled-high', name: 'Disabled Model', disabled: true },
    { id: 'gemini-policy-high', name: 'Policy Model', policy: { state: 'locked' } },
    { id: 'gemini-access-high', name: 'Access Model', access: { allowed: false } },
    { id: 'gemini-label-high', name: 'Future Model (Locked)' },
    { id: 'gemini-dep-high', name: 'Old Model', deprecated: true },
    { id: 'gemini-unavail-high', name: 'Blocked Model', availability: 'unavailable' },
  ])
  assert.equal(agyModels.length, 2)
  const hydrogen = agyModels.find((m) => m.baseId === 'gemini-hydrogen')
  assert.ok(hydrogen)
  assert.equal(hydrogen.available, true)
  assert.deepEqual(hydrogen.levels, ['low', 'medium', 'high', 'xhigh'])
  assert.equal(hydrogen.maxEffort, 'xhigh')
  assert.equal(clampEffortToModel('ultra', hydrogen), 'xhigh')
  assert.equal(clampEffortToModel('medium', hydrogen), 'medium')

  const codexModels = normalizeModels('codex', [
    {
      id: 'gpt-5-codex',
      name: 'GPT-5 Codex',
      supportedReasoningEfforts: [
        { reasoningEffort: 'low', available: true },
        { reasoningEffort: 'high', available: true },
        { reasoningEffort: 'xhigh', locked: true },
      ],
    },
    { id: 'gpt-5-locked', name: 'Locked', unlocked: false },
  ])
  assert.equal(codexModels.length, 1)
  assert.deepEqual(codexModels[0].levels, ['low', 'high'])
  assert.equal(codexModels[0].maxEffort, 'high')
})

test('error classification separates network, quota, auth, canceled, and CLI errors', () => {
  assert.equal(isNetworkError(Object.assign(Error('connect ECONNRESET'), { code: 'ECONNRESET' })), true)
  assert.equal(isNetworkError('ERR_INTERNET_DISCONNECTED no internet connection'), true)
  assert.equal(isNetworkError('503 Service Unavailable'), true)
  assert.equal(isNetworkError('429 Too Many Requests'), false)
  assert.equal(isQuotaError('429 Too Many Requests'), true)
  assert.equal(isQuotaError('Quota exceeded for this billing period'), true)
  assert.equal(isAuthError('401 Unauthorized'), true)
  assert.equal(isAuthError('Not signed in'), true)
  assert.equal(classifyError('ECONNRESET').kind, 'network')
  assert.equal(classifyError('ECONNRESET').retryable, true)
  assert.equal(classifyError('Quota exhausted').kind, 'quota')
  assert.equal(classifyError('Quota exhausted').retryable, false)
  assert.equal(classifyError('Stopped').kind, 'canceled')
  assert.equal(classifyError('unknown flag --foo').kind, 'cli')
  assert.match(formatError('no internet'), /Network disconnected\. Retrying in 60s/)

  const sanitized = sanitizeWslEnv({
    PATH: 'C:\\Windows\\System32',
    HOME: 'C:\\Users\\Test',
    SystemRoot: 'C:\\Windows',
    NO_COLOR: '1',
    COPILOT_NO_AUTO_UPDATE: '1',
    FOO: 'bar',
  })
  assert.equal(sanitized.PATH, undefined)
  assert.equal(sanitized.HOME, undefined)
  assert.equal(sanitized.SystemRoot, undefined)
  assert.equal(sanitized.FOO, undefined)
  assert.equal(sanitized.NO_COLOR, '1')
  assert.equal(sanitized.COPILOT_NO_AUTO_UPDATE, '1')
})

test('login URL allowlist excludes removed providers including Cursor and extracts codes', () => {
  assert.equal(isAllowedLoginUrl('agy', 'https://accounts.google.com/o/oauth2/auth'), true)
  assert.equal(isAllowedLoginUrl('codex', 'https://auth.openai.com/authorize'), true)
  assert.equal(isAllowedLoginUrl('github', 'https://github.com/login/device'), true)
  assert.equal(isAllowedLoginUrl('kiro', 'https://kiro.dev/signin'), true)
  assert.equal(isAllowedLoginUrl('cursor', 'https://cursor.com/login'), false)
  assert.equal(isAllowedLoginUrl('claude', 'https://claude.ai/oauth'), false)
  assert.equal(isAllowedLoginUrl('m365', 'https://login.microsoftonline.com/common'), false)
  assert.equal(isAllowedExternalUrl('https://claude.ai/oauth'), false)
  assert.equal(isAllowedExternalUrl('https://kiro.dev/docs/cli/'), true)
  assert.equal(extractLoginUrl('kiro', 'Open https://kiro.dev/auth?a=1.'), 'https://kiro.dev/auth?a=1')
  assert.equal(extractVerificationCode('Enter verification code: ABCD-1234'), 'ABCD-1234')
})

test('hierarchical command catalogs return formatted /, @, $, # commands per agent', () => {
  const agents = [
    { agentKey: 'Antigravity_Agent_1', label: 'Antigravity Agent 1', provider: 'agy', providerName: 'Antigravity', color: '#38bdf8', role: 'Backend' },
    { agentKey: 'Kiro_Agent_1', label: 'Kiro Agent 1', provider: 'kiro', providerName: 'Kiro', color: '#f43f5e', role: 'Planner' },
  ]
  const all = buildCommandCatalog(agents)
  assert.equal(all.length, 2)
  for (const group of all) {
    const prefixes = new Set(group.commands.map((c) => c.prefix))
    assert.ok(prefixes.has('/'))
    assert.ok(prefixes.has('@'))
    assert.ok(prefixes.has('$'))
    assert.ok(prefixes.has('#'))
    assert.ok(group.commands.every((c) => c.agentKey === group.agentKey))
  }
  const agySwarm = all[0].commands.find((c) => c.command === '/swarm')
  assert.ok(agySwarm)
  assert.equal(agySwarm.supported, true)
  assert.equal(agySwarm.formatted, '[swarm] (slashCommand;swarm)')
  const kiroSwarm = all[1].commands.find((c) => c.command === '/swarm')
  assert.ok(kiroSwarm)
  assert.equal(kiroSwarm.supported, false)
  const slashOnly = buildCommandCatalog(agents, '/')
  assert.ok(slashOnly[0].commands.every((c) => c.prefix === '/'))
})

test('all 4 providers expose allowed defaultLoginUrl and support browser and copy login commands', () => {
  const expectedCopyArgs = {
    agy: ['login', '--no-browser'],
    codex: ['login', '--device-auth'],
    github: ['login', '--device-code'],
    kiro: ['login', '--use-device-flow'],
  }
  const expectedBrowserArgs = {
    agy: ['login'],
    codex: ['login'],
    github: ['login', '--web-flow'],
    kiro: ['login'],
  }
  for (const p of PROVIDERS) {
    const url = getDefaultLoginUrl(p.provider)
    assert.ok(url, 'Missing defaultLoginUrl for ' + p.provider)
    assert.equal(url, DEFAULT_LOGIN_URLS[p.provider])
    assert.equal(isAllowedLoginUrl(p.provider, url), true)
    assert.equal(isAllowedExternalUrl(url), true)
    const agent = { provider: p.provider, providerName: p.name }
    assert.deepEqual(buildLoginCommand(agent, p.cmd, 'browser')[1], expectedBrowserArgs[p.provider])
    assert.deepEqual(buildLoginCommand(agent, p.cmd, 'copy')[1], expectedCopyArgs[p.provider])
  }
  assert.equal(getDefaultLoginUrl('cursor'), '')
  assert.equal(getDefaultLoginUrl('claude'), '')
})
