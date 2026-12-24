const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createIpcHandler } = require('../Backend/Bridge/ipcHandlers.cjs')
const { getDefaultLoginUrl, isAllowedLoginUrl, extractLoginUrl } = require('../Backend/Bridge/loginUrls.cjs')

test('login URLs require an unambiguous authority for the correct provider', async () => {
  assert.equal(getDefaultLoginUrl('constructor'), '')
  const good = 'https://github.com/login/device?value=a%20b'
  assert.equal(extractLoginUrl('github', 'Log in at ' + good), good)
  assert.equal(isAllowedLoginUrl('agy', good), false)
  for (const raw of [
    'https:github.com', 'https://github.com\\other', 'https://github.com:8443',
    'https://github.com.invalid/login', 'https://x@github.com', 'https://github.com/ a',
  ]) assert.equal(isAllowedLoginUrl('github', raw), false, raw)
  const opened = []
  const ipc = createIpcHandler({
    shell: { openExternal: (url) => opened.push(url) },
    engine: {
      getAgents: () => [{ agentKey: 'A', provider: 'agy' }],
      getLoginUrl: () => good,
    },
  })
  await assert.rejects(ipc(null, 'openLoginUrl', { agentKey: 'A' }), /No login link/)
  assert.deepEqual(opened, [])
})

test('sync and async IPC errors redact secrets and preserve the reason', async () => {
  const fail = () => {
    throw Error('Auth failed: Bearer abc123 password=red1 https://user:red2@example.org/?code=red3 GH_TOKEN=red4')
  }
  const ipc = createIpcHandler({ engine: { checkSystem: fail, refreshAll: async () => fail() } })
  for (const op of ['checkSystem', 'refresh']) {
    await assert.rejects(ipc(null, op), (error) => {
      assert.match(error.message, /Auth failed/)
      assert.doesNotMatch(error.message, /abc123|red[1-4]/)
      return true
    })
  }
})

test('IPC validates argument shape and rejects ambiguous WSL actions', async () => {
  const cycle = {}
  cycle.self = cycle
  const ipc = createIpcHandler({ engine: { getWslStatus: args => args } })
  await assert.rejects(ipc(null, 'view', cycle), /complex/)
  await assert.rejects(ipc(null, 'view', new Date()), /arguments/)
  await assert.rejects(ipc(null, 'wslStatus', { probe: 'false' }), /boolean/)
  await assert.rejects(ipc(null, 'wslLogin', { interactive: 0 }), /boolean/)
  await assert.rejects(ipc(null, 'wslLogin', { provider: 'unknown' }), /provider/)
  await assert.rejects(ipc(null, 'wslStatus', { cliName: 'unknown' }), /CLI/)
  assert.deepEqual(await ipc(null, 'wslStatus', { cliName: 'agy', probe: false }), { cliName: 'agy', probe: false })
})

test('copyText preserves long responses without silent truncation', async () => {
  const text = 'A longer answer 🌎\n'.repeat(1000)
  let copied
  const ipc = createIpcHandler({ clipboard: { writeText: value => { copied = value } } })
  assert.equal(await ipc(null, 'copyText', { text }), true)
  assert.equal(copied, text)
})

test('project files reject linked targets and stale changes while preserving ordinary UTF-8 edits', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-ipc-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const folder = path.join(root, 'project')
  fs.mkdirSync(folder)
  const outside = path.join(root, 'outside.md')
  fs.writeFileSync(outside, 'original')
  fs.linkSync(outside, path.join(folder, 'linked.md'))
  fs.mkdirSync(path.join(folder, '.GiT'))
  const opened = []
  const ipc = createIpcHandler({
    engine: { getView: () => ({ projects: [{ id: 'P', path: folder }] }) },
    shell: { openPath: p => opened.push(p) },
  })
  const call = (op, subPath, args) => ipc(null, op, { projectId: 'P', subPath, ...args })
  await assert.rejects(call('readFile', 'linked.md'), /regular file/)
  await assert.rejects(call('writeFile', 'linked.md', { original: 'original', content: '' }), /regular file/)
  await assert.rejects(call('linkInstructionFile', '', { localPath: path.join(folder, 'linked.md') }), /regular Markdown/)
  await assert.rejects(call('readFile', '../outside.md'), /escapes/)
  await assert.rejects(call('files', '.GiT'), /blocked/)
  await assert.rejects(call('openFolder', '', { path: root }), /Blocked/)
  assert.deepEqual(opened, [])
  await call('writeFile', 'text.md', { content: 'Sample note' })
  await assert.rejects(call('writeFile', 'text.md', { original: 'old', content: 'new' }), /changed/)
  await call('writeFile', 'text.md', { original: 'Sample note', content: 'é日' })
  assert.equal(await call('readFile', 'text.md'), 'é日')
  assert.equal(fs.readFileSync(outside, 'utf8'), 'original')
  fs.unlinkSync(path.join(folder, 'text.md'))
  await assert.rejects(call('writeFile', 'text.md', { original: 'é日', content: 'next' }), /changed/)
})
