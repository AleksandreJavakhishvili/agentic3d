import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import level from '../examples/cinder-pass.json' with { type: 'json' }
import recording from '../examples/replays/cinder-pass.json' with { type: 'json' }
import { verifyOfflineWin } from './offline-win.js'

const route = { floor: 'terrain', target: [74, 0] as [number, number], margin: 1.5 }
for (const backend of ['native', 'rapier'] as const) {
  const scene = { ...level, physics: { ...level.physics, backend } }
  test(
    backend + ' navigation drives a walker around steep cells and replays on the unchanged level',
    async (t) => {
      const s = openStudio()
      t.after(() => s.close())
      const frame = evaluate(scene)
      const { revision } = await s.call('replace', {
        base: (await s.call('inspect', {})).revision,
        label: 'Pass',
        scene: frame.scene,
      })
      const plan = await s.call('navigate_game', { ...route, maxTicks: 0 })
      assert.equal(plan.ticks, 0)
      assert.deepEqual(plan.plan.terrain, { barriers: 6, maxSlope: 25 })
      assert.equal(plan.plan.waypoints.length, 6)
      assert.ok(plan.plan.waypoints[1][1] > 20 && plan.plan.waypoints[4][1] < -20)
      const run = await s.call('navigate_game', route)
      assert.deepEqual(run.plan, plan.plan)
      assert.equal(run.status, 'won')
      assert.equal(run.ticks, 213)
      assert.equal(run.reached, false)
      assert.ok(run.replay.inputs.length <= 10)
      for (const demo of [run.replay, recording]) {
        const end = await replay(frame, demo.inputs)
        assert.equal(end.status, 'won')
        assert.equal(end.ticks, run.ticks)
        assert.equal(end.characters!.scout.ground, 'terrain')
      }
      const lost = await replay(frame, [
        { x: 1, y: 0, ticks: 300 },
        { x: 0, y: 0, ticks: 600 },
      ])
      assert.equal(lost.status, 'lost')
      assert.equal(lost.ticks, 900)
      const blocked = await s.call('navigate_game', { ...route, target: [-46, 0] })
      assert.equal(blocked.plan.reason, 'target-blocked')
      assert.equal(blocked.ticks, 0)
      const wall = await s.call('navigate_game', {
        ...route,
        changes: { heightEdits: { pass: [{ x: 9, y: 0, width: 1, height: 11, fill: 1 }] } },
      })
      assert.equal(wall.plan.reason, 'disconnected')
      assert.equal(wall.ticks, 0)
      assert.equal((await s.call('inspect', { select: [] })).revision, revision)
    },
  )
  test(
    backend + ' Cinder Pass wins in the offline game',
    { skip: !process.env.TEST_CHROME },
    async (t) => {
      await verifyOfflineWin(t, evaluate(scene), recording, async (page) => {
        assert.equal(await page.locator('#countdown').textContent(), '0:12')
      })
    },
  )
}

test('rotated terrain routes preserve clearance, include low obstacles and honor walker slope', async (t) => {
  const parts = {
    terrain: { ...level.parts.terrain, rotation: [0, 0, 90] },
    scout: { ...level.parts.scout, position: [0, -74, 8] },
    stone: { shape: 'box', material: 'rock', dimensions: [5, 5, 4], position: [0, -62, 6] },
  }
  const { terrain, scout } = level.physics.bodies
  const w = await openPhysics(
    evaluate({
      ...level,
      game: undefined,
      parts,
      physics: { ...level.physics, bodies: { terrain, scout, stone: { type: 'fixed', shape: 'box' } } },
    }),
  )
  t.after(() => w.free())
  const query = { ...route, from: 'scout', target: [0, 74] as [number, number] }
  const blocked = w.planPath({ ...query, target: [0, -62] })
  assert.equal(blocked.body, 'stone')
  w.enable('stone', false)
  const plan = w.planPath(query)
  assert.equal(plan.reason, 'found')
  assert.ok(Math.abs(plan.distance! - 218.274585) < 1e-5)
  assert.ok(plan.waypoints[1][0] < -20)
})

test('slope limits govern route availability on the same ramp and walker footprint', async (t) => {
  const s = openStudio()
  t.after(() => s.close())
  const { terrain, scout } = level.physics.bodies
  for (const maxSlope of [3, 10]) {
    const ramp = evaluate({
      ...level,
      parts: { scout: level.parts.scout, terrain: level.parts.terrain },
      game: { ...level.game, rules: [] },
      shapes: {
        pass: {
          kind: 'heightfield',
          heights: Array.from({ length: 2 }, () =>
            Array.from({ length: 19 }, (_, x) => (4 + Math.min(6, Math.max(0, x - 6))) / 25),
          ),
        },
      },
      physics: {
        ...level.physics,
        bodies: { terrain, scout: { ...scout, walk: { ...scout.walk, maxSlope } } },
      },
    })
    await s.call('replace', {
      base: (await s.call('inspect', { select: [] })).revision,
      label: 'ramp',
      scene: ramp.scene,
    })
    const run = await s.call('navigate_game', route)
    assert.equal(run.plan.reason, maxSlope === 3 ? 'disconnected' : 'found')
    assert.equal(run.reached, maxSlope === 10)
    if (run.reached) assert.ok(Math.abs(run.position[2] - 14) < 0.01)
  }
  await assert.rejects(s.call('navigate_game', { ...route, timing: {} }), /dynamic player/)
})
