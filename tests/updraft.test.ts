import './isolated.js'
import { openStudio } from '../src/sdk.js'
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

for (const backend of ['native', 'rapier'] as const) {
  test(
    backend + ' sparse game traces retain unsampled force peaks and break at integration',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: 'Lift',
        scene: updraft(backend).scene,
      })
      const args = { revision, inputs: demo.inputs, stride: 600 }
      const plain = await studio.call('trace_game', args)
      assert.ok(!('peaks' in plain))
      assert.ok(!('motion' in plain.samples[0]))
      const sparse = await studio.call('trace_game', { ...args, observe: ['part1'] })
      assert.deepEqual(
        sparse.samples.map((s) => s.tick),
        [0, 432],
      )
      assert.deepEqual(sparse.peaks!.part1.forceN, { tick: 163, value: 0.011 })
      assert.deepEqual(sparse.samples[0].appliedLoads, {})
      assert.deepEqual(sparse.timeline, plain.timeline)
      const dense = await studio.call('trace_game', { ...args, stride: 1, observe: ['part1'] })
      assert.deepEqual(sparse.peaks, dense.peaks)
      const stop = { kind: 'physics', entity: 'part1', metric: 'forceN', atLeast: 0.01 } as const
      const hit = await studio.call('trace_game', { ...args, stop })
      assert.deepEqual(hit.breakpoint, { ...stop, tick: 163, value: 0.011 })
      assert.deepEqual(hit.samples.at(-1), dense.samples[163])
      assert.deepEqual(hit.samples.at(-1)!.appliedLoads!.part1.newtons, [0, 0, 0.011])
      const miss = await studio.call('trace_game', { ...args, stop: { ...stop, atLeast: 1 } })
      assert.equal(miss.breakpoint, null)
      assert.equal(miss.samples.at(-1)!.status, 'won')
      await assert.rejects(
        studio.call('trace_game', { ...args, observe: ['absent'] }),
        /Unknown physics body/,
      )
      assert.equal((await studio.call('inspect', {})).revision, revision)
    },
  )
}
