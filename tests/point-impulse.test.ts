import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createSession, evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { motionFrames } from '../src/motion.js'
import example from '../examples/physics.json' with { type: 'json' }

import relay from '../examples/tile-relay.json' with { type: 'json' }
import replay from '../examples/replays/tile-relay.json' with { type: 'json' }
import { packageGame, playGame } from '../src/game.js'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const push = { target: 'block', vector: [10, 0, 0], at: { local: [1, 0, 0] } }
function fixture(backend: string, impulses: unknown[] = []) {
  return {
    ...example,
    parts: {
      block: {
        shape: 'box',
        dimensions: [2, 4, 6],
        position: [4, 2, 3],
        rotation: [0, 0, 90],
        material: 'brass',
      },
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 0.01,
      bodies: { block: { type: 'dynamic', shape: 'box', mass: 2 } },
      impulses,
    },
  }
}
function near(n: number, v: number) {
  assert.ok(Math.abs(n - v) < 1e-4, n + ' vs ' + v)
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' world point and rotated local lever agree with box inertia', async (t) => {
    const world = await openPhysics(evaluate(fixture(backend)))
    t.after(() => world.free())
    for (const at of [
      { local: [1, 0, 0] as [number, number, number] },
      { world: [4, 3, 3] as [number, number, number] },
    ]) {
      world.reset('block')
      world.impulse('block', [10, 0, 0], at)
      const motion = world.motion('block')
      near(motion.velocityMmS[0], 5)
      // Angular momentum -10 about Z, Izz = 2*(2^2+4^2)/12.
      near(motion.spinRadS[2], -3)
      motion.spinRadS[2] = 100
      near(world.motion('block').spinRadS[2], -3)
    }
    assert.throws(() => world.impulse('block', [1, 2, 3], { world: [NaN, 0, 0] }))
    near(world.motion('block').velocityMmS[0], 5)
  })
  test(
    backend + ' scheduled couple rotates without drift on unsampled ticks, motion and sandbox',
    async (t) => {
      const couple = [push, { target: 'block', vector: [-10, 0, 0], at: { local: [-1, 0, 0] } }]
      const frame = evaluate(
        fixture(
          backend,
          couple.map((p) => ({ ...p, step: 2 })),
        ),
      )
      const opts = { observe: ['block'] }
      const full = await simulate(frame, 4, 1, opts)
      const sparse = await simulate(frame, 4, 4, opts)
      assert.deepEqual(sparse.frames, [full.frames[0], full.frames[4]])
      near(full.frames[1].motion!.block.spinRadS[2], 0)
      for (const sample of full.frames.slice(2)) {
        near(sample.motion!.block.spinRadS[2], -6)
        near(sample.motion!.block.centerMm[0], 4)
        near(sample.motion!.block.velocityMmS[0], 0)
      }
      for await (const sample of motionFrames(frame.scene, [0.04]))
        assert.deepEqual(sample.model.objects.block.matrix, full.frames[4].transforms.block)
      const game = {
        mode: 'sandbox',
        instructions: 'Rotate',
        goal: 1,
        player: 'block',
        entities: {},
        rules: [{ on: { type: 'action' }, actions: couple.map((p) => ({ ...p, type: 'impulse' })) }],
      }
      const session = await createSession(evaluate({ ...fixture(backend), game }))
      t.after(() => session.free())
      for (let i = 0; i < 4; i++) session.step({ x: 0, y: 0, action: i === 0 })
      assert.deepEqual(session.snapshot().transforms.block, full.frames[4].transforms.block)
    },
  )
  test(
    backend + ' disabled bodies consume scheduled pushes once, reset preserves the world clock',
    async (t) => {
      const world = await openPhysics(
        evaluate(
          fixture(backend, [
            { ...push, step: 3 },
            { ...push, step: 1 },
          ]),
        ),
      )
      t.after(() => world.free())
      world.enable('block', false)
      world.step()
      world.enable('block', true)
      world.step()
      near(world.motion('block').velocityMmS[0], 0)
      world.reset('block')
      world.step()
      near(world.motion('block').velocityMmS[0], 5)
    },
  )
}
test('temporary simulation schedule overrides never change the stored project', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Twist',
    scene: JSON.parse(JSON.stringify(fixture('native', [{ ...push, step: 1 }]))),
  })
  const args = { steps: 1, observe: ['block'] }
  const hold = await studio.call('simulate', { ...args, impulses: [] })
  near(hold.frames[1].motion!.block.spinRadS[2], 0)
  const active = await studio.call('simulate', args)
  near(active.frames[1].motion!.block.spinRadS[2], -3)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  await assert.rejects(
    studio.call('simulate', { steps: 1, impulses: [{ step: 1, target: 'missing', vector: [1, 0, 0] }] }),
    /dynamic/,
  )
  assert.throws(() => evaluate(fixture('native', [{ ...push, step: 0 }])))
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' relay requires a timed second impulse to win', async () => {
    const frame = evaluate({ ...relay, physics: { ...relay.physics, backend } })
    assert.partialDeepStrictEqual(await playGame(frame, replay.inputs), { score: 2, status: 'won' })
    assert.partialDeepStrictEqual(await playGame(frame, [{ x: 0, y: 0, action: true, ticks: 600 }]), {
      score: 1,
      status: 'lost',
    })
  })
}
test(
  'scheduled and action impulses both run in a disconnected standalone game',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { html } = await packageGame(evaluate(relay), 1, replay)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(pathToFileURL(html).href)
    await page.getByRole('button', { name: 'Watch replay' }).click()
    await page.waitForFunction(() => document.body.dataset.status === 'won', null, { timeout: 20000 })
    assert.equal(await page.textContent('#score'), '2')
    assert.deepEqual(errors, [])
  },
)
