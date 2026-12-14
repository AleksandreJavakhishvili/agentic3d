import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { evaluate } from '../src/scene.js'
import { motionFrames } from '../src/motion.js'
import { gameFrames, freezeGame } from '../src/game/capture.js'
import { replay } from '../src/game/session.js'
import { packageGame } from '../src/game.js'
import { sampleScene } from '../src/animation.js'
import orbit from '../examples/orbit-arcade.json' with { type: 'json' }
import route from '../examples/replays/orbit-arcade.json' with { type: 'json' }

for (const backend of ['native', 'rapier']) {
  test(backend + ' moving prefab sensors score and hold stage animation at victory', async () => {
    const frame = evaluate({ ...orbit, physics: { ...orbit.physics, backend } })
    const result = await replay(frame, route.inputs)
    assert.equal(result.status, 'won')
    assert.equal(result.score, 3)
    const ticks = result.ticks
    const held = await freezeGame(frame.scene, route)
    const end = await freezeGame(frame.scene, { ...route, tick: ticks })
    assert.deepEqual(held, end)
    assert.ok(!held.parts!.west_sun)
    assert.ok(!held.parts!.east_center)
    const sample = sampleScene(frame.scene, ticks * frame.scene.physics!.dt)
    assert.deepEqual(held.camera, sample.camera)
    assert.deepEqual(held.lights, sample.lights)
    assert.notDeepEqual(held.camera, frame.scene.camera)
    assert.notDeepEqual(held.lights, frame.scene.lights)
  })
  test(
    backend + ' local animation under a moving physics parent matches studio transforms',
    async () => {
      const frame = evaluate({
        ...orbit,
        physics: { ...orbit.physics, backend },
        parts: {
          ...orbit.parts,
          badge: { ...orbit.parts.pearl, parent: 'pearl', position: [0, 0, 5], dimensions: [2, 3, 4] },
          tip: { ...orbit.parts.pearl, parent: 'badge', position: [1, 0, 1] },
        },
        animation: {
          ...orbit.animation,
          tracks: [
            ...orbit.animation.tracks,
            {
              target: 'parts.badge.rotation',
              keys: [
                { time: 0, value: [0, 20, 15] },
                { time: 1, value: [0, 0, 160] },
              ],
            },
            {
              target: 'instances.east.position',
              keys: [
                { time: 0, value: [36, 0, 0] },
                { time: 1, value: [42, 2, 0] },
              ],
            },
            {
              target: 'exposure',
              keys: [
                { time: 0, value: 0 },
                { time: 1, value: 1 },
              ],
            },
          ],
        },
      })
      const ticks = [0, 5, 18, 35]
      const studio = motionFrames(
        frame.scene,
        ticks.map((t) => t * frame.scene.physics!.dt),
      )
      try {
        for await (const actual of gameFrames(
          frame.scene,
          { inputs: [{ x: 0, y: 0, ticks: 35 }] },
          ticks,
        )) {
          const expected = (await studio.next()).value!
          for (const id of ['badge', 'tip', 'east_sun', 'mid_hand', 'west_center']) {
            const matrix = expected.model.objects[id].matrix
            assert.ok(
              actual.model.objects[id].matrix.every((x, i) => Math.abs(x - matrix[i]) < 1e-5),
              id,
            )
          }
          assert.equal(actual.scene.exposure, expected.scene.exposure)
        }
      } finally {
        await studio.return(undefined)
      }
    },
  )
}
test('sandbox rejects transform tracks that would override a simulated body', () => {
  assert.throws(
    () =>
      evaluate({
        ...orbit,
        animation: {
          duration: 1,
          tracks: [{ target: 'parts.pearl.position', keys: [{ time: 0, value: [0, 0, 0] }] }],
        },
      }),
    /conflicts/,
  )
})
test(
  'Orbit Arcade runs through a bundled replay with animated panels offline',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { html } = await packageGame(evaluate(orbit), 1, route)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 750, height: 530 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.goto(pathToFileURL(html).href)
    await page.getByRole('button', { name: 'Watch replay' }).click()
    await page.waitForFunction(() => document.body.dataset.status === 'won', null, { timeout: 25000 })
    assert.equal(await page.textContent('#score'), '3')
    assert.deepEqual(errors, [])
  },
)
