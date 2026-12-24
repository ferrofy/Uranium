const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const interAgentLog = require('../Backend/Storage/InterAgentLog.cjs')
const { createAgentsPvtGuard } = require('../Backend/Storage/AgentsPvtGuard.cjs')
const { protectFileWithNative } = require('../Backend/Providers/silentExec.cjs')

const NATIVE_EXE = path.resolve(__dirname, '..', 'Backend', 'Native', 'silent_runner.exe')

test('Inter_Agent_Communication.md and Communication.json match schema and round-trip cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-log-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const written = interAgentLog.appendEntry(dir, {
    agentKey: 'CodeX_Agent_1',
    subject: 'API Schema Ready',
    time: '2026-12-21T15:00:00.000Z',
    toAgent: 'Antigravity_Agent_1',
    type: 'Handoff',
    provider: 'CodeX',
    role: 'Frontend Lead',
    status: 'Completed',
    dependsOn: 'Kiro_Agent_1',
    durationMs: 2450,
    priority: 'High',
    messageId: 'abc12345',
    filesTouched: ['GUI/App.tsx'],
    summary: 'Schema finalized.',
    message: 'Please wire endpoints.',
  })
  const expectedLines = [
    'CodeX_Agent_1 - API Schema Ready',
    'Time: 2026-12-21T15:00:00.000Z',
    'To Agent: Antigravity_Agent_1',
    'Type: Handoff',
    'From: CodeX_Agent_1 (CodeX)',
    'Role: Frontend Lead',
    'Status: Completed',
    'Depends On: Kiro_Agent_1',
    'Duration: 2.5s',
    'Priority: High',
    'Message ID: abc12345',
    'Files Touched: GUI/App.tsx',
    'Summary: Schema finalized.',
    'Message:',
    'Please wire endpoints.',
    '----hr-----------------------',
  ]
  for (const line of expectedLines) {
    assert.ok(written.includes(line), 'Missing line: ' + line)
  }
  const parsed = interAgentLog.parseEntries(interAgentLog.readLog(dir))
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].agentKey, 'CodeX_Agent_1')
  assert.equal(parsed[0].toAgent, 'Antigravity_Agent_1')
  assert.equal(parsed[0].type, 'Handoff')
  assert.equal(parsed[0].messageId, 'abc12345')
  assert.equal(parsed[0].message, 'Please wire endpoints.')

  assert.ok(fs.existsSync(interAgentLog.communicationJsonPath(dir)))
  const structured = interAgentLog.readEntries(dir)
  assert.equal(structured.length, 1)
  assert.deepEqual(Object.keys(structured[0]).sort(), ['from', 'id', 'message', 'order', 'result', 'timestamp', 'to'])
  assert.equal(structured[0].from, 'CodeX_Agent_1')
  assert.equal(structured[0].to, 'Antigravity_Agent_1')
  assert.equal(structured[0].order, 'API Schema Ready')
  assert.equal(structured[0].result, 'Completed')
  assert.equal(structured[0].message, 'Please wire endpoints.')

  interAgentLog.appendStructuredEntry(dir, {
    from: 'Antigravity_Agent_1',
    order: 'Broadcast',
    result: 'Running',
    message: 'Checking tests',
  })
  const updated = interAgentLog.readEntries(dir)
  assert.equal(updated.length, 2)
  assert.equal(updated[1].to, 'All')
  assert.equal(updated[1].from, 'Antigravity_Agent_1')
})

test('readEntries falls back to legacy Inter_Agent_Communication.md when Communication.json is missing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-log-legacy-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const legacyText = [
    'Kiro_Agent_1 - Spec Done',
    'Time: 2026-12-22T10:00:00.000Z',
    'To Agent: All',
    'Type: Done',
    'From: Kiro_Agent_1 (Kiro)',
    'Status: Completed',
    'Message ID: leg123',
    'Message:',
    'Spec ready for review.',
    interAgentLog.SEPARATOR,
  ].join('\n')
  fs.writeFileSync(interAgentLog.logFilePath(dir), legacyText, 'utf8')
  const entries = interAgentLog.readEntries(dir)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, 'leg123')
  assert.equal(entries[0].from, 'Kiro_Agent_1')
  assert.equal(entries[0].to, 'All')
  assert.equal(entries[0].order, 'Spec Done')
  assert.equal(entries[0].result, 'Completed')
  assert.equal(entries[0].message, 'Spec ready for review.')
})

test('AgentsPvtGuard allows read-all, lists all registered agents including empty, locks and restores tampered files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-pvt-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const guard = createAgentsPvtGuard({
    protectFile: (filePath, locked) => protectFileWithNative(NATIVE_EXE, filePath, locked),
  })
  await guard.writeFile(dir, 'Kiro_Agent_1', 'Kiro_Agent_1', 'Kiro private plan')
  await guard.writeFile(dir, 'CodeX_Agent_1', 'CodeX_Agent_1', 'CodeX private notes')

  assert.equal(guard.listFiles(dir).length, 2)
  const registered = [
    { agentKey: 'CodeX_Agent_1', label: 'Codex 1', provider: 'codex', color: '#10b981', runtime: 'windows' },
    { agentKey: 'Antigravity_Agent_1', label: 'AGY 1', provider: 'agy', color: '#38bdf8', runtime: 'wsl' },
    { agentKey: 'Kiro_Agent_1', label: 'Kiro 1', provider: 'kiro', color: '#f43f5e', runtime: 'windows' },
    { agentKey: 'GitHub_Copilot_Agent_1', label: 'Copilot 1', provider: 'github', color: '#a855f7', runtime: 'windows' },
  ]
  const allEntries = guard.listAllAgents(dir, registered)
  assert.equal(allEntries.length, 4)
  const agyEntry = allEntries.find((item) => item.agentKey === 'Antigravity_Agent_1')
  assert.equal(agyEntry.empty, true)
  assert.equal(agyEntry.content, '')
  assert.equal(agyEntry.runtime, 'wsl')
  const kiroEntry = allEntries.find((item) => item.agentKey === 'Kiro_Agent_1')
  assert.equal(kiroEntry.empty, false)
  assert.equal(kiroEntry.content, 'Kiro private plan')

  assert.equal(guard.readFile(dir, 'Kiro_Agent_1'), 'Kiro private plan')
  await assert.rejects(
    () => guard.writeFile(dir, 'Kiro_Agent_1', 'CodeX_Agent_1', 'hack'),
    /Access denied/,
  )

  const kiroPath = guard.agentFilePath(dir, 'Kiro_Agent_1')
  const { violations } = await guard.runGuarded(dir, 'CodeX_Agent_1', async () => {
    try {
      fs.chmodSync(kiroPath, 0o666)
    } catch {}
    fs.writeFileSync(kiroPath, 'tampered', 'utf8')
    fs.writeFileSync(path.join(guard.pvtDirPath(dir), 'Fake_Agent_9.md'), 'unauthorized', 'utf8')
    return 'done'
  })
  assert.ok(violations.length >= 2)
  assert.equal(guard.readFile(dir, 'Kiro_Agent_1'), 'Kiro private plan')
  assert.equal(guard.listFiles(dir).some((item) => item.agentKey === 'Fake_Agent_9'), false)
})

test('silent_runner.exe executes timer and probe silently with valid JSON', () => {
  if (process.platform !== 'win32' || !fs.existsSync(NATIVE_EXE)) return
  const timerRaw = execFileSync(NATIVE_EXE, ['timer'], { windowsHide: true, encoding: 'utf8' })
  const timer = JSON.parse(timerRaw)
  assert.equal(timer.ok, true)
  assert.equal(typeof timer.epochMs, 'number')
  const probeRaw = execFileSync(NATIVE_EXE, ['probe', 'node'], { windowsHide: true, encoding: 'utf8' })
  const probe = JSON.parse(probeRaw)
  assert.equal(probe.found, true)
})
