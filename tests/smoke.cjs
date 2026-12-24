const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { _electron: electron } = require('playwright')
const { repository } = require('../Versions/source.json')

async function smoke() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uranium-smoke-'))
  const screenshotDir = process.env.URANIUM_SCREENSHOT_DIR || (process.argv.includes('--previews') ? 'Images/Previews' : '')
  if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true })
  let app
  try {
    app = await electron.launch({
      args: [path.join(__dirname, 'smoke-main.cjs')],
      env: { ...process.env, URANIUM_TEST_DIR: dir },
    })
    const isWorkspace = (win) => win.url().endsWith('/dist/index.html')
    const page =
      app.windows().find(isWorkspace) ||
      (await app.waitForEvent('window', {
        predicate: async (win) => {
          await win.waitForLoadState().catch(() => {})
          return isWorkspace(win)
        },
        timeout: 12000,
      }))
    await page.setViewportSize({ width: 1280, height: 800 })
    const errors = []
    page.on('pageerror', (err) => {
      errors.push(err.message)
      console.error('PAGEERROR:', err.message)
    })
    page.setDefaultTimeout(15000)

    const capture = async (name) => {
      if (!screenshotDir) return
      await page.mouse.move(0, 0)
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect.getTiming().iterations !== Infinity)
            .map((a) => a.finished.catch(() => {})),
        ),
      )
      await page.screenshot({
        path: path.join(screenshotDir, name + '.png'),
      })
    }

    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.getByText('Welcome to Uranium').waitFor()
    const view = await page.evaluate(() => window.uranium.call('view'))
    assert.equal(view.profile.onboarded, false)
    assert.equal(view.profile.version, '1.0.0')
    assert.equal(view.executionMode, 'one_go')
    assert.equal(view.quotaThreshold, 10)
    assert.deepEqual(view.projects.map((p) => p.id), ['no-project'])
    assert.equal(view.agents.length, 4)
    assert.equal(view.agents.some((a) => a.provider === 'cursor'), false)
    assert.ok(view.agents.every((a) => !a.connected && !a.accountLabel))
    assert.equal(view.versionCheck.status, 'checking')
    await page.getByText('Account 2 · WSL').waitFor()

    await app.evaluate(() => {
      globalThis.testNetwork.mode = 'current'
      globalThis.testNetwork.resume()
    })
    await page.getByText('v1.0.0', { exact: true }).waitFor()
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
    assert.deepEqual(view.agents.map(a => a.provider), ['agy','codex','github','kiro'])
    assert.equal(await page.getByLabel('Account 2 provider').locator('option').count(), 4)
    await page.locator('.u-system-usage').filter({ hasText: /CPU.*%.*RAM.*%/ }).waitFor()
    await capture('onboarding')
    await button('Account 2 Login').click()
    await page.waitForFunction(async () =>
      (await window.uranium.call('view')).agents.some(a => a.provider === 'agy' && a.runtime === 'wsl'))
    await button('Re-check').click()
    await page.locator('.u-wsl-card').getByText('Signed in').waitFor()
    const setups = await page.evaluate(async () =>
      (await window.uranium.call('view')).agents.filter(a => a.provider === 'agy'))
    assert.deepEqual(setups.map(a => [a.runtime, a.connected]), [['windows', false], ['wsl', true]])
    console.log('Onboarding with 4 providers, no Cursor, WSL card, v1.0.0 passed')

    const reopen = (mode) =>
      app.evaluate(({ app }, mode) => {
        globalThis.testNetwork.mode = mode
        app.emit('second-instance')
      }, mode)
    await reopen('offline')
    await page.getByText('Offline', { exact: true }).waitFor()
    await app.evaluate(() => {
      globalThis.testNetwork.mode = 'server'
    })
    await page.getByTitle('Retry update check').click()
    await page.getByText('Update unavailable').waitFor()
    await reopen('update')
    const popup = page.getByRole('dialog', { name: 'Update available' })
    await popup.waitFor()
    await capture('update')
    await button('Later').click()
    await popup.waitFor({ state: 'hidden' })
    await button('v1.2.0').click()
    await button('Update').click()
    await popup.waitFor({ state: 'hidden' })
    assert.deepEqual(await app.evaluate(() => globalThis.testNetwork.opened), [repository])
    await reopen('current')
    await page.getByText('v1.0.0', { exact: true }).waitFor()
    assert.equal(await app.evaluate(() => globalThis.testNetwork.checks), 5)
    console.log('Offline, server, retry, second launch and Update passed')

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await button('Continue').click()
    await page.waitForFunction(() => document.querySelector('video')?.getVideoPlaybackQuality().totalVideoFrames > 4)
    const video = await page
      .locator('video')
      .evaluate((v) => [v.loop, v.muted, v.autoplay, v.controls, v.duration, v.poster, v.currentSrc])
    assert.match(video.pop(), /\/assets\/uranium-hero-.+\.webm$/)
    assert.deepEqual(video, [true, true, true, false, 20, ''])
    await page.locator('video').evaluate((v) => {
      v.currentTime = v.duration - 0.3
    })
    await page.waitForFunction(() => {
      const v = document.querySelector('video')
      return !v.paused && v.currentTime < 4 && v.currentTime > 0.1
    })
    const draft = 'Plan a video clipper that exports the time range selected on a timeline.'
    await page.getByLabel('Prompt', { exact: true }).fill(draft)
    await capture('workspace')
    const cards = page.locator('.u-strip-card')
    assert.equal(await page.getByRole('button', { name: /^(Next|Previous) agent$/ }).count(), 0)
    for (const size of [{ width: 1280, height: 800 }, { width: 960, height: 640 }]) {
      await page.setViewportSize(size)
      const promptBox = await page.locator('.u-home .u-searchbox').boundingBox()
      const rows = await cards.evaluateAll(nodes => nodes.map(node => {
        const { left, top, bottom, width } = node.getBoundingClientRect()
        return { left, top, bottom, width, overflow: node.scrollWidth - node.clientWidth }
      }))
      assert.equal(rows.length, 5)
      for (const [index, row] of rows.entries()) {
        assert.ok(row.width >= promptBox.width * 0.95)
        assert.ok(row.overflow <= 1)
        assert.equal(row.left, rows[0].left)
        assert.ok(row.top >= (index ? rows[index - 1].bottom : promptBox.y + promptBox.height))
      }
      assert.ok(await page.locator('.u-strip-collapse-inner').evaluate(node =>
        node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1
      ))
      assert.equal(await page.locator('.u-home').evaluate(node => getComputedStyle(node).scrollbarWidth), 'none')
      if (size.width === 960) await capture('workspace-small')
      const footer = await page.locator('.u-footer').boundingBox()
      assert.ok(rows.at(-1).bottom <= footer.y, 'Every test account should fit above the footer')
      await cards.last().scrollIntoViewIfNeeded()
    }
    await cards.last().getByRole('button', { name: /^Edit / }).click()
    await page.getByRole('dialog', { name: 'Edit Agent' }).getByRole('button', { name: 'Cancel' }).click()
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.locator('.u-home').evaluate(node => { node.scrollTop = 0 })
    await button('Hide').click()
    await page.locator('.u-strip-collapse[inert]').waitFor({ state: 'attached' })
    await page.locator('.u-strip-collapse').waitFor({ state: 'hidden' })
    assert.equal(await page.getByRole('list', { name: 'Agents in priority order' }).count(), 0)
    await button('Show').click()
    await page.getByRole('list', { name: 'Agents in priority order' }).waitFor()

    console.log('Vertical agent list, no scrollbars, edit and collapse at desktop and small sizes passed')
    assert.equal(await page.locator('.u-strip-card', { hasText: 'Cursor' }).count(), 0)

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.locator('[data-action="health"]').click()
    await page.locator('.u-agent-card').first().waitFor()
    assert.equal(await page.locator('.u-agent-card').count(), 5)
    assert.equal(await page.locator('.u-agent-card', { hasText: 'Cursor' }).count(), 0)

    await page.evaluate(async () => {
      await window.uranium.call('signIn', { agentKey: 'Antigravity_Agent_1', method: 'browser' })
      await window.uranium.call('signIn', { agentKey: 'CodeX_Agent_1', method: 'browser' })
    })
    await page.locator('.u-agent-card').filter({ hasText: 'Antigravity Agent 1' }).getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('dialog', { name: 'Edit Agent' }).waitFor()
    assert.equal(await page.getByRole('tablist', {name: 'Runtime'}).count(), 0)
    await page.getByLabel('Hex color code').fill('#EC4899')
    await page.getByLabel('Model', { exact: true }).locator('option', { hasText: 'Gemini Hydrogen' }).waitFor({ state: 'attached' })
    const modelOptionsText = await page.getByLabel('Model', { exact: true }).textContent()
    assert.match(modelOptionsText, /Gemini Hydrogen/)
    assert.match(modelOptionsText, /Gemini Helium/)
    assert.doesNotMatch(modelOptionsText, /Locked Secret Model/)
    await page.getByLabel('Model', { exact: true }).selectOption({ label: 'Gemini Hydrogen' })
    await page.getByLabel('Effort', { exact: true }).selectOption('xhigh')
    await button('Save').click()
    await page.getByRole('dialog', { name: 'Edit Agent' }).waitFor({ state: 'hidden' })
    const afterEdit = await page.evaluate(() => window.uranium.call('view'))
    const agyAfter = afterEdit.agents.find((a) => a.agentKey === 'Antigravity_Agent_1')
    assert.equal(agyAfter.color.toLowerCase(), '#ec4899')
    assert.equal(agyAfter.runtime, 'windows')
    assert.equal(agyAfter.effort, 'xhigh')
    await capture('agent-health')
    console.log('Agent Health, hex color persistence, unlocked models, WSL runtime passed')

    await page.locator('[data-action="new"]').click()
    assert.equal(await page.getByLabel('Prompt', { exact: true }).inputValue(), draft)
    await page.reload()
    const homePrompt = page.getByLabel('Prompt', { exact: true })
    await homePrompt.waitFor()
    assert.equal(await homePrompt.inputValue(), draft)
    console.log('Draft prompt persistence passed')

    await page.getByLabel('Prompt', { exact: true }).fill('/swarm')
    await page.getByRole('listbox').waitFor()
    assert.match(await page.getByRole('listbox').textContent(), /\/swarm/)
    await capture('slash-commands')
    await page.getByLabel('Prompt', { exact: true }).press('Escape')

    await page.locator('.u-agent-chip', { hasText: 'Antigravity Agent 2' }).click()
    await page.getByRole('tab', { name: 'Per-Agent' }).click()
    const agyPerAgent = page.locator('.u-per-agent-input').first()
    await agyPerAgent.waitFor()
    await agyPerAgent.fill('/sw')
    await page.getByRole('listbox').waitFor()
    assert.match(await page.getByRole('listbox').textContent(), /\/swarm/)
    await page.getByRole('option').filter({ hasText: '/swarm' }).first().click()
    await agyPerAgent.press('End')
    await agyPerAgent.pressSequentially('Plan the timeline controls for a video clipper.')
    await capture('chat-per-agent')
    await page.locator('.u-send-btn').click()

    await page.getByRole('tab', { name: 'Chat' }).waitFor()
    await page.getByRole('tab', { name: 'Communication' }).waitFor()
    await page.getByRole('tab', { name: 'Agents_Pvt' }).waitFor()
    await page.getByRole('tab', { name: 'Work' }).waitFor()

    await page.locator('.u-followup-bar').waitFor()
    assert.equal(await page.locator('.u-chat-composer .u-searchbox').count(), 0)
    await page.getByText('Mark the start and end').first().waitFor()
    const prompts = await app.evaluate(() => globalThis.testPrompts)
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].runtime, 'wsl')
    assert.equal(prompts[0].key, 'Antigravity_Agent_2')
    assert.match(prompts[0].prompt, /^\[swarm\] ?\(slashCommand;swarm\)\s+Plan the timeline/)
    assert.equal(prompts[0].prompt.split('slashCommand;swarm').length, 2)
    await capture('chat')
    console.log('4 tabs, collapsed composer, and Antigravity /swarm passed')

    await page.getByRole('tab', { name: 'Communication' }).click()
    await page.locator('.u-comm-card').first().waitFor()
    const commText = await page.locator('.u-comm-list').textContent()
    assert.doesNotMatch(commText, /----hr----/)
    await capture('communication')

    await page.getByRole('tab', { name: 'Agents_Pvt' }).click()
    await page.locator('.u-pvt-item').first().waitFor()
    assert.equal(await page.locator('.u-pvt-item').count(), 5)
    await page.locator('.u-pvt-item', { hasText: 'Antigravity Agent 2' }).click()
    await page.locator('.u-pvt-viewer').getByText('Check that the end time').waitFor()
    await capture('private-notes')

    await page.getByRole('tab', { name: 'Work' }).click()
    await page.locator('.u-work-card').first().waitFor()
    assert.equal(await page.locator('.u-work-card').count(), 5)
    const activeWork = page.locator('.u-work-card', { hasText: 'Antigravity Agent 2' })
    assert.match(await activeWork.textContent(), /Plan the timeline/)
    assert.match(await activeWork.textContent(), /Mark the start and end/)
    await capture('work')
    await page.setViewportSize({ width: 960, height: 640 })
    for (const tab of ['Work', 'Communication', 'Agents_Pvt', 'Chat']) {
      await page.getByRole('tab', { name: tab, exact: true }).click()
      const overflow = await page.locator('.u-chat-scroll').evaluate(el => el.scrollWidth - el.clientWidth)
      assert.ok(overflow <= 1, tab + ' overflow at minimum window width')
    }
    await page.locator('.u-followup-bar').click()
    await page.getByLabel('Prompt', { exact: true }).fill('Unsent follow-up')
    await page.locator('[data-action="health"]').click()
    await page.locator('.u-agent-card').first().waitFor()
    await page.locator('[data-action="health"]').click()
    await page.locator('.u-followup-bar', { hasText: 'Unsent follow-up' }).waitFor()
    await page.setViewportSize({ width: 1280, height: 800 })

    const history = path.join(dir, 'History')
    const savedChat = fs.readdirSync(history, { recursive: true }).find(f => path.basename(f) === 'chat.json')
    assert.ok(savedChat)
    const chatFolder = path.dirname(path.join(history, savedChat))
    assert.ok(fs.existsSync(path.join(chatFolder, 'Communication.json')))
    assert.ok(fs.existsSync(path.join(chatFolder, 'Agents_Pvt')))
    await page.locator('.u-chat-row').first().hover()
    await page.locator('.u-chat-row').first().getByRole('button', { name: /Delete/i }).click()
    const delDialog = page.getByRole('dialog', { name: 'Delete Chat?' })
    await delDialog.waitFor()
    assert.match(await delDialog.textContent(), /History\//)
    await capture('delete-chat')
    await delDialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await delDialog.waitFor({ state: 'hidden' })
    assert.ok(!fs.existsSync(chatFolder))
    assert.ok(!await page.evaluate(() => localStorage.getItem('uranium.chatDrafts')?.includes('Unsent follow-up')))
    await page.getByRole('tab', { name: 'Common' }).click()
    assert.equal(await homePrompt.inputValue(), '/swarm')
    await button('Parallel').click()
    await homePrompt.fill('@Antigravity_Agent_1 /swarm Review export controls')
    await page.locator('.u-send-btn').click()
    await page.getByText('Mark the start and end').first().waitFor()
    const routed = await app.evaluate(() => globalThis.testPrompts)
    assert.equal(routed.length, 2)
    assert.equal(routed[1].key, 'Antigravity_Agent_1')
    assert.equal(routed[1].runtime, 'windows')
    assert.match(routed[1].prompt, /^\[swarm\] \(slashCommand;swarm\) Review export controls/)
    assert.match(routed[1].prompt, /Execution mode: Parallel/)
    assert.equal(await page.locator('.u-live-pill').count(), 5)
    assert.doesNotMatch(await page.locator('.u-live-pill', { hasText: 'Antigravity Agent 2' }).textContent(), /done|working/)
    console.log('Folder deletion, scoped status, drafts on reload, Parallel and account routing passed')

    await page.locator('[data-action="setup"]').click()
    const wsl = page.locator('.u-wsl-card')
    await page.getByLabel('Account 2 provider').selectOption('codex')
    await wsl.getByRole('button', {name: 'Copy Link'}).click()
    await wsl.getByText('DEMO-0000').waitFor()
    const testState = await app.evaluate(() => globalThis.demoWsl)
    assert.equal(testState.link, 'https://auth.openai.com/codex/device')
    assert.deepEqual(testState.logins, [['CodeX_Agent_2', 'wsl', '/usr/local/bin/codex', 'copy']])
    await button('Stop WSL').click()
    await page.waitForFunction(() => !!document.querySelector('[aria-label="Stop WSL"]:enabled'))
    assert.equal(await app.evaluate(() => globalThis.demoWsl.stopped), 0)
    await app.evaluate(() => { globalThis.demoWsl.response = 1 })
    await button('Stop WSL').click()
    await button('Start WSL').waitFor()
    assert.equal(await app.evaluate(() => globalThis.demoWsl.stopped), 1)
    await button('Start WSL').click()
    await button('Stop WSL').waitFor()
    assert.equal(await app.evaluate(() => globalThis.demoWsl.started), 1)
    console.log('Account 2 Codex device link, CPU and RAM, shutdown confirmation and resume passed')
    assert.deepEqual(errors, [])
    console.log('All v1.0.0 smoke checks passed cleanly')
  } finally {
    await app?.close()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

smoke().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
