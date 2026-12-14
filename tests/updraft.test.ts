import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { demo, updraft } from '../examples/updraft.js'
import { packageGame } from '../src/game.js'
import { createSession, replay, runInputs } from '../src/game/session.js'

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' Updraft needs both continuous and player lift', async (t) => {
    const frame = updraft(backend)
    const session = await createSession(frame)
    t.after(() => session.free())
    const lift: number[] = []
    runInputs(session, demo.inputs, (tick) => {
      if ([162, 163, 198, 199].includes(tick))
        lift.push(session.snapshot().appliedLoads!.part1.newtons[2])
      return false
    })
    assert.deepEqual(lift, [0.001, 0.011, 0.011, 0.001])
    const result = session.snapshot()
    assert.partialDeepStrictEqual(result, { score: 3, status: 'won', ticks: 432 })
    assert.deepEqual(
      result.events.filter((e) => e.type === 'force').map((e) => e.tick),
      [162, 342],
    )
    assert.equal((await replay(frame, [{ x: 0, y: 0, ticks: 600 }])).status, 'lost')
    frame.scene.physics!.forces = []
    assert.equal((await replay(frame, demo.inputs)).status, 'lost')
  })
}
test(
  'offline Updraft replay shows only usable controls',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { html } = await packageGame(updraft(), 1, demo)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(pathToFileURL(html).href)
    const watch = page.getByRole('button', { name: 'Watch replay' })
    await watch.waitFor()
    assert.equal(await page.isVisible('#moveHint'), false)
    assert.equal(await page.isVisible('#actionHint'), true)
    await watch.click()
    await page.waitForFunction(() => document.body.dataset.status === 'won', null, { timeout: 20000 })
    assert.equal(await page.textContent('#score'), '3')
    assert.deepEqual(errors, [])
  },
)
