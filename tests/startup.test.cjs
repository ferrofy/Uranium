const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { checkVersion } = require('../Versions/check.cjs')
const { manifest, repository } = require('../Versions/source.json')
const { version } = require('../package.json')
const { createIpcHandler } = require('../Backend/Bridge/ipcHandlers.cjs')
const { shouldInclude } = require('../Backend/Scripts/package.cjs')
const { resolvePaths } = require('../Backend/Storage/paths.cjs')
const { createAgentEngine } = require('../Backend/Engine/AgentEngine.cjs')

function request(fetch, isOnline = () => true) {
  return checkVersion({ fetch, isOnline })
}

test('package version is 1.0.0 and manifest check avoids credentials and cache', async () => {
  assert.equal(version, '1.0.0')
  const lock = require('../package-lock.json')
  assert.equal(lock.version, version)
  assert.equal(lock.packages[''].version, version)
  const calls = []
  const fetch = async (url, options) => {
    calls.push([url, options])
    return Response.json({ Version: calls.length === 1 ? version : '1.2.0' })
  }
  assert.deepEqual(await request(fetch), { status: 'current', remote: version })
  assert.deepEqual(await request(fetch), { status: 'update', remote: '1.2.0' })
  assert.equal(calls.length, 2)
  for (const [url, options] of calls) {
    assert.equal(url, manifest)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.cache, 'no-store')
    assert.ok(options.signal instanceof AbortSignal)
  }
})

test('stale, prerelease and metadata-only manifests do not advertise upgrades', async () => {
  for (const remote of ['1.0.0', '1.0.0+local', '1.2.0-beta.1', '0.99.9']) {
    assert.equal((await request(async () => Response.json({ Version: remote }))).status, 'current')
  }
  for (const remote of ['1.10.0', '1.1.1', '2.0.0+build']) {
    assert.equal((await request(async () => Response.json({ Version: remote }))).status, 'update')
  }
})

test('server, malformed JSON and disconnected cases never advertise a release', async () => {
  for (const response of [
    new Response(null, { status: 503 }),
    new Response('not json'),
    Response.json({ Version: 'error' }),
    Response.json({ Version: 100 }),
    Response.json({}),
  ]) {
    assert.deepEqual(await request(async () => response), { status: 'server' })
  }
  assert.deepEqual(
    await request(async () => {
      throw Error('Timeout')
    }),
    { status: 'server' },
  )
  assert.deepEqual(
    await request(async () => {
      throw Error('ERR_INTERNET_DISCONNECTED')
    }),
    { status: 'offline' },
  )
  let called = false
  assert.deepEqual(
    await request(
      () => {
        called = true
      },
      () => false,
    ),
    { status: 'offline' },
  )
  assert.equal(called, false)
})

test('update action opens repository, packaging includes WSL and excludes runtime data', async () => {
  const opened = []
  const handler = createIpcHandler({ shell: { openExternal: (url) => opened.push(url) } })
  await handler(null, 'openUpdate', { url: 'https://example.org' })
  assert.deepEqual(opened, ['https://github.com/ferrofy/Uranium'])
  assert.equal(repository, opened[0])
  for (const file of [
    '/Versions',
    '/Versions/check.cjs',
    '/Versions/source.json',
    '/WSL',
    '/WSL/wslBridge.cjs',
    '/dist/GUI/App/splash.html',
    '/Backend/Main/splash.cjs',
    '/dist/assets/uranium-hero-hash.webm',
  ]) {
    assert.ok(shouldInclude(file), file)
  }
  for (const file of [
    '/Versions/Check_Version.py',
    '/History/a/chat.json',
    '/User_Data/user_profile.json',
    '/User_Data/user_settings/CodeX_Agent_1.json',
    '/Agents/Instructions/Common.md',
    '/Data/CodeX/Agent_1/auth.json',
    '/.uranium/Agents',
    '/dist/AGENTS_PVT/private.md',
    '/dist/assets/license.key',
    '/dist/Continue.md',
    '/Backend/Providers/debug.json',
    '/Backend/Storage/credentials.env',
    '/WSL/local.env',
  ]) {
    assert.ok(!shouldInclude(file), file)
  }
})

test('resetUser IPC resets profile back to fresh New User v1.0.0', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-reset-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const paths = resolvePaths({
    rootDir: dir,
    appRoot: path.resolve(__dirname, '..'),
    resourcesRoot: path.resolve(__dirname, '..'),
  })
  const engine = createAgentEngine({
    paths,
    enableRefreshTimer: false,
    api: { scanSystem: () => [] },
  })
  t.after(() => engine.dispose())
  engine.completeOnboarding()
  assert.equal(engine.getView().profile.onboarded, true)
  const handler = createIpcHandler({ engine })
  const reset = await handler(null, 'resetUser')
  assert.equal(reset.onboarded, false)
  assert.equal(reset.version, '1.0.0')
  assert.equal(reset.onboardedAt, null)
})
