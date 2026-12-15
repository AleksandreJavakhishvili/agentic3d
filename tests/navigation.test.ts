import './isolated.js'
import crossing from '../examples/crossing.json' with { type: 'json' }
import timedRoute from '../examples/replays/crossing.json' with { type: 'json' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openStudio, openPhysics, type PathQuery } from '../src/sdk.js'
import { createSession, replay, runInputs } from '../src/game/session.js'
import { verifyOfflineWin } from './offline-win.js'
import { Line3, Vector3 } from 'three'
import garden from '../examples/tide-gardens.json' with { type: 'json' }
import recording from '../examples/replays/tide-gardens.json' with { type: 'json' }

const path: PathQuery = { floor: 'deck', from: 'pearl', target: [76, 0], margin: 1.5 }
function corridor(gap: number) {
  const parts: Record<string, unknown> = { pearl: garden.parts.pearl, deck: garden.parts.deck }
  const bodies: Record<string, unknown> = {
    pearl: garden.physics.bodies.pearl,
    deck: garden.physics.bodies.deck,
  }
  for (const [i, sign] of [-1, 1].entries()) {
    parts['wall' + i] = {
      material: 'foam',
      shape: 'box',
      position: [0, sign * (30 + gap / 2), 4],
      dimensions: [5, 60, 8],
    }
    bodies['wall' + i] = { type: 'fixed', shape: 'box', layer: 'wall' }
  }
  return {
    ...garden,
    instances: undefined,
    prefabs: undefined,
    game: undefined,
    parts,
    physics: { ...garden.physics, bodies },
  }
}
test('clearance closes a narrow passage and live changes reopen it without stepping', async (t) => {
  const world = await openPhysics(evaluate(corridor(10)))
  t.after(() => world.free())
  const before = world.transforms()
  assert.equal(world.planPath(path).reason, 'disconnected')
  assert.equal(world.planPath({ ...path, margin: 0 }).distance, 152)
  const blocked = world.planPath({ ...path, target: [0, 20] })
  assert.equal(blocked.reason, 'target-blocked')
  assert.equal(blocked.body, 'wall1')
  assert.equal(blocked.distance, null)
  assert.deepEqual(blocked.waypoints, [])
  assert.equal(world.planPath({ ...path, target: [90, 0] }).body, 'deck')
  world.enable('wall1', false)
  const around = world.planPath(path)
  assert.equal(around.reason, 'found')
  assert.ok(around.distance! > 152)
  world.enable('wall1', true)
  world.setCollisions('pearl', ['default'])
  assert.deepEqual(world.planPath(path).waypoints, [
    [-76, 0],
    [76, 0],
  ])
  assert.deepEqual(world.transforms(), before)
  world.setCollisions('pearl', [])
  assert.throws(() => world.planPath(path), /floor/)
  world.free()
  assert.throws(() => world.planPath(path), /freed/)
})
test('rotated floor bounds, height rejection and blocked starts', async (t) => {
  const scene = corridor(8)
  scene.parts.deck = { ...garden.parts.deck, rotation: [0, 0, 90] }
  const w = await openPhysics(evaluate(scene))
  t.after(() => w.free())
  assert.equal(w.planPath(path).reason, 'start-blocked')
  scene.parts.deck = garden.parts.deck
  scene.parts.wall0 = { material: 'foam', shape: 'box', position: [0, 0, 15], dimensions: [5, 120, 8] }
  scene.parts.wall1 = { material: 'foam', shape: 'box', position: [0, 0, -5], dimensions: [5, 120, 8] }
  const bridge = await openPhysics(evaluate(scene))
  t.after(() => bridge.free())
  assert.equal(bridge.planPath(path).distance, 152)
})
for (const backend of ['native', 'rapier']) {
  test(backend + ' drives a multi-turn route, replays it and never hits a wall', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const frame = evaluate({ ...garden, physics: { ...garden.physics, backend } })
    const { revision } = await studio.call('replace', {
      scene: frame.scene,
      base: (await studio.call('inspect', {})).revision,
      label: 'navigation',
    })
    const options = { revision, floor: 'deck', target: [76, 0] as [number, number], margin: 1.5 }
    const plan = await studio.call('navigate_game', { ...options, maxTicks: 0 })
    assert.equal(plan.ticks, 0)
    assert.equal(plan.plan.reason, 'found')
    assert.ok(plan.plan.waypoints.length > 6)
    await assert.rejects(
      studio.call('navigate_game', { ...options, changes: { game: null } }),
      /sandbox|game/i,
    )
    const run = await studio.call('navigate_game', options)
    assert.deepEqual(run.plan, plan.plan)
    assert.equal(run.status, 'won')
    assert.equal(run.reached, false)
    assert.ok(run.remaining < 9)
    const repeated = await replay(frame, run.replay.inputs)
    assert.equal(repeated.ticks, run.ticks)
    assert.equal(repeated.won, true)
    assert.deepEqual(
      repeated.events.filter((e) => e.type === 'contact').map((e) => e.entity),
      ['deck'],
    )
    assert.equal((await replay(frame, recording.inputs)).won, true)
    assert.equal((await replay(frame, [{ x: 1, y: 0, ticks: 600 }])).won, false)
    const prefix = await studio.call('navigate_game', { ...options, maxTicks: 20 })
    assert.equal(prefix.status, 'playing')
    const resumed = await studio.call('navigate_game', { ...options, ...prefix.replay })
    assert.equal(resumed.startTick, 20)
    assert.equal(resumed.status, 'won')
    assert.equal((await replay(frame, resumed.replay.inputs)).won, true)
    const nearby = await studio.call('navigate_game', { ...options, target: [-64, 4] })
    assert.equal(nearby.reached, true)
    assert.equal(nearby.status, 'playing')
  })
}
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' searches pauses before separate impacts and replays fresh from the original world',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const frame = evaluate({ ...crossing, physics: { ...crossing.physics, backend } })
      const { revision } = await studio.call('replace', {
        scene: frame.scene,
        base: (await studio.call('inspect', {})).revision,
        label: 'timing',
      })
      const options = { revision, floor: 'deck', target: [50, 0] as [number, number] }
      const baseline = await studio.call('navigate_game', options)
      assert.equal(baseline.status, 'lost')
      const limit = await studio.call('navigate_game', { ...options, timing: { attempts: 1 } })
      assert.equal(limit.timing?.reason, 'attempt-limit')
      assert.equal(limit.timing?.verified, false)
      assert.deepEqual(limit.replay, baseline.replay)
      const route = await studio.call('navigate_game', { ...options, timing: {} })
      assert.equal(route.timing?.verified, true)
      assert.equal(route.timing?.trials[0].impact?.tick, baseline.ticks)
      assert.equal(
        route.timing?.simulated,
        route.timing!.trials.reduce((sum, r) => sum + r.ticks, 0),
      )
      assert.deepEqual(
        route.timing?.pauses.map((p) => p.body),
        ['gate0', 'gate1'],
      )
      assert.equal(route.status, 'won')
      if (backend === 'native') assert.deepEqual(route.replay, timedRoute)
      const repeat = await replay(frame, route.replay.inputs)
      assert.equal(repeat.ticks, route.ticks)
      assert.ok(repeat.won)
      assert.ok(
        !repeat.events.some((e) => e.type === 'contact' && ![e.entity, e.other].includes('deck')),
      )
      const blocked = await studio.call('navigate_game', { ...options, target: [66, 0], timing: {} })
      assert.equal(blocked.timing?.reason, 'no-path')
      const short = await studio.call('navigate_game', { ...options, maxTicks: 10, timing: {} })
      assert.equal(short.timing?.reason, 'tick-limit')
      const only = await studio.call('navigate_game', { ...options, maxTicks: 0, timing: {} })
      assert.equal(only.timing?.reason, 'plan-only')
      assert.equal(only.timing?.verified, false)
      assert.equal((await studio.call('inspect', {})).revision, revision)
    },
  )
  test(
    backend + ' moves the braking point back if a gate sweeps through a scheduled pause',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const scene = structuredClone(crossing)
      scene.physics.backend = backend
      scene.game.entities.pearl.controller.speed = 18
      const frame = evaluate(scene)
      const { revision } = await studio.call('replace', {
        scene: frame.scene,
        base: (await studio.call('inspect', {})).revision,
        label: 'slow',
      })
      const inputs = [{ x: 0, y: 0, ticks: 120 }]
      const route = await studio.call('navigate_game', {
        revision,
        floor: 'deck',
        target: [50, 0],
        inputs,
        timing: {},
      })
      assert.equal(route.startTick, 120)
      assert.deepEqual(route.replay.inputs[0], inputs[0])
      assert.equal(route.timing?.verified, true)
      assert.equal((await replay(frame, route.replay.inputs)).status, 'won')
    },
  )
}

test('Tidal Crossing records the short gate graze and the revised route clears both backends', async () => {
  const old = structuredClone(timedRoute.inputs)
  old[1].ticks = 60
  old[3].ticks = 30

  // Recover the free path by disabling only the gate collision. Both ends
  // of tick 179 are outside, but the segment cuts across the rounded corner.
  const ghost = structuredClone(crossing)
  Object.assign(ghost.physics.bodies.gate0, { collidesWith: [] })
  const session = await createSession(evaluate(ghost))
  try {
    const corners: Vector3[] = []
    const [width, depth] = ghost.parts.gate0.dimensions
    const radius = ghost.parts.pearl.dimensions[0] / 2
    runInputs(session, old, (tick) => {
      if (tick < 178) return false
      const { gate0, pearl } = session.snapshot().transforms
      const corner = new Vector3(gate0[12] - width / 2 - pearl[12], pearl[13] - gate0[13] - depth / 2, 0)
      assert.ok(corner.x > 0 && corner.y > 0 && corner.length() > radius)
      corners.push(corner)
      return tick === 179
    })
    const segment = new Line3(corners[0], corners[1])
    const closest = segment.closestPointToPoint(new Vector3(), true, new Vector3())
    assert.ok(Math.abs(radius - closest.length() - 0.00014011) < 1e-8)
  } finally {
    session.free()
  }
  for (const backend of ['native', 'rapier']) {
    const frame = evaluate({ ...crossing, physics: { ...crossing.physics, backend } })
    const lost = await replay(frame, old)
    assert.equal(lost.status, 'lost')
    assert.ok(lost.events.some((e) => e.type === 'contact' && e.entity === 'gate0'))
    if (backend === 'native') assert.equal(lost.ticks, 179)
    const win = await replay(frame, timedRoute.inputs)
    assert.equal(win.status, 'won')
    assert.equal(win.ticks, 542)
  }
})
test('Tidal Crossing timed route wins offline', { skip: !process.env.TEST_CHROME }, async (t) => {
  await verifyOfflineWin(t, evaluate(crossing), timedRoute)
})
