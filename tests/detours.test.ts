import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, type PathQuery } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import harbor from '../examples/harbor-shift.json' with { type: 'json' }
import recording from '../examples/replays/harbor-shift.json' with { type: 'json' }

const query: PathQuery = {
  from: 'pearl',
  floor: 'deck',
  target: [74, 0],
  margin: 2,
  deferKinematic: true,
}
const sweep = { bodies: ['gate0'], ticks: 240 }
test('forecast starts at current tick and leaves solver state and contact filters unchanged', async (t) => {
  const world = await openPhysics(evaluate(harbor))
  t.after(() => world.free())
  assert.throws(() => world.planPath({ ...query, sweep: { ...sweep, bodies: ['deck'] } }), /kinematic/)
  assert.throws(
    () => world.planPath({ ...query, sweep: { ...sweep, bodies: ['missing'] } }),
    /Unknown physics/,
  )
  const before = world.transforms()
  const short = { ...query, sweep: { ...sweep, ticks: 12 } }
  const plan = world.planPath({ ...query, sweep })
  assert.deepEqual(plan.swept, [{ body: 'gate0', min: [-49, -14, 0], max: [-39, 26, 8] }])
  assert.ok(world.planPath(short).swept![0].min[1] > -3)
  assert.deepEqual(world.transforms(), before)
  for (let i = 0; i < 240; i++) world.step()
  assert.equal(world.planPath(short).swept![0].min[1], -14)
  world.enable('gate0', false)
  assert.equal(world.planPath(short).distance, 148)
  assert.deepEqual(world.planPath(short).swept, [])
})
test('rotating round bodies use projected cylinder and sphere radii', async (t) => {
  for (const shape of ['cylinder', 'sphere']) {
    const frame = evaluate({
      ...harbor,
      parts: {
        ...harbor.parts,
        gate0: { ...harbor.parts.gate0, shape, dimensions: [6, 6, 10], rotation: [0, 90, 45] },
      },
      physics: {
        ...harbor.physics,
        bodies: { ...harbor.physics.bodies, gate0: { ...harbor.physics.bodies.gate0, shape } },
      },
    })
    const world = await openPhysics(frame)
    t.after(() => world.free())
    const box = world.planPath({ ...query, sweep }).swept![0]
    const centerZ = harbor.parts.gate0.position[2]
    assert.ok(Math.abs(box.max[2] - centerZ - (shape === 'sphere' ? 5 : 3)) < 1e-6)
    assert.ok(Math.abs(box.min[2] - centerZ + (shape === 'sphere' ? 5 : 3)) < 1e-6)
  }
})
for (const backend of ['native', 'rapier']) {
  test(backend + ' combines detours and waits and preserves the recording prefix', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const frame = evaluate({ ...harbor, physics: { ...harbor.physics, backend } })
    const { revision } = await studio.call('replace', {
      scene: frame.scene,
      base: (await studio.call('inspect', {})).revision,
      label: 'Harbor',
    })
    const options = { revision, floor: 'deck', target: [74, 0] as [number, number], margin: 2 }
    const waitOnly = await studio.call('navigate_game', { ...options, timing: { attempts: 4 } })
    assert.equal(waitOnly.timing?.reason, 'attempt-limit')
    const run = await studio.call('navigate_game', { ...options, timing: { reroute: true } })
    assert.equal(run.status, 'won')
    assert.ok(run.timing?.verified)
    assert.deepEqual(
      run.plan.swept?.map((b) => b.body),
      ['gate0', 'gate2'],
    )
    assert.deepEqual(
      run.timing?.detours?.map((d) => d.reason),
      ['found', 'found', 'disconnected'],
    )
    assert.equal(run.timing?.pauses[0].body, 'gate1')
    if (backend === 'native') assert.deepEqual(run.replay, recording)
    const repeated = await replay(frame, run.replay.inputs)
    assert.ok(repeated.won)
    assert.equal(repeated.ticks, run.ticks)
    const inputs = [{ x: 0, y: 0, ticks: 60 }]
    const delayed = await studio.call('navigate_game', { ...options, inputs, timing: { reroute: true } })
    assert.equal(delayed.status, 'won')
    assert.equal(delayed.startTick, 60)
    assert.deepEqual(delayed.replay.inputs[0], inputs[0])
    const log = delayed.timing!
    assert.equal(
      log.simulated,
      log.trials.reduce((n, r) => n + r.ticks, 0) + log.detours!.reduce((n, d) => n + d.probeTicks, 0),
    )
    assert.ok((await replay(frame, delayed.replay.inputs)).won)
  })
}
