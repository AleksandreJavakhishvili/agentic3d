import './isolated.js'
import { gameVariant } from '../src/game/compare.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, jumpRoute, openStudio } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { verifyOfflineWin } from './offline-win.js'
import sky from '../examples/skywell.json' with { type: 'json' }
import steps from '../examples/beacon-steps.json' with { type: 'json' }
import pass from '../examples/cinder-pass.json' with { type: 'json' }

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' finds a mesh crossing automatically and retains a fixed prefix', async (t) => {
    const s = openStudio()
    t.after(() => s.close())
    const frame = evaluate({ ...sky, physics: { ...sky.physics, backend } })
    const { revision } = await s.call('replace', {
      base: (await s.call('inspect', {})).revision,
      label: 'Bridge',
      scene: frame.scene,
    })
    const run = await s.call('jump_route', { target: [48, 0], inputs: [{ x: 0, y: 0, ticks: 5 }] })
    assert.equal(run.startTick, 5)
    assert.equal(run.search.baseline.status, 'lost')
    assert.equal(run.status, 'won')
    assert.equal(run.search.verified, true)
    assert.equal(run.jumps.length, 1)
    assert.equal(run.jumps[0].landing?.ground, 'deck')
    assert.ok(Number.isInteger(run.jumps[0].landing?.triangle))
    assert.deepEqual(run.replay.inputs[0], { x: 0, y: 0, ticks: 5 })
    const result = await replay(frame, run.replay.inputs)
    assert.equal(result.status, 'won')
    assert.equal(result.ticks, run.ticks)
    assert.equal((await s.call('inspect', { select: [] })).revision, revision)
  })
  test(backend + ' derives the beacon timing window without an input recording', async () => {
    const frame = evaluate({ ...steps, physics: { ...steps.physics, backend } })
    const result = await jumpRoute(frame, { target: [66, 0] })
    assert.equal(result.status, 'won')
    assert.deepEqual(result.search.rounds[0].successful, [{ from: 49, through: 67 }])
    assert.equal(result.jumps[0].press, 58)
    assert.equal(result.jumps[0].landing?.ground, 'pier4')
    assert.equal(result.jumps[0].landing?.tick, 89)
    assert.ok(Math.abs(result.jumps[0].rise - 15.46667) < 0.001)
  })
}

function crossing(spacing = 54) {
  const platform = (x: number) => ({
    ...steps.parts.pier0,
    position: [x, 0, -1],
    dimensions: [36, 20, 2],
  })
  const { pip, pier0 } = steps.physics.bodies
  return evaluate({
    ...steps,
    parts: {
      pip: { ...steps.parts.pip, position: [0, 0, 5] },
      one: platform(0),
      two: platform(spacing),
      three: platform(2 * spacing),
    },
    physics: { ...steps.physics, bodies: { pip, one: pier0, two: pier0, three: pier0 } },
    game: { ...steps.game, rules: [] },
  })
}
test('two gaps require two distinct landings and respect the search budget', async () => {
  const frame = crossing()
  const target: [number, number] = [108, 0]
  const result = await jumpRoute(frame, { target, maxTicks: 150 })
  assert.equal(result.reached, true, JSON.stringify(result))
  assert.deepEqual(
    result.jumps.map((j) => j.landing?.ground),
    ['two', 'three'],
  )
  assert.equal(result.status, 'playing')
  assert.equal(result.search.verified, true)
  const snapshot = await replay(frame, result.replay.inputs)
  assert.equal(snapshot.characters!.pip.ground, 'three')
  assert.ok(Math.abs(snapshot.transforms.pip[12] - 108) < 0.01)
  const partial = await jumpRoute(frame, { target, maxTicks: 150, maxJumps: 1 })
  assert.equal(partial.search.reason, 'jump-limit')
  assert.equal(partial.search.verified, false)
  const limited = await jumpRoute(frame, { target, maxTicks: 150, attempts: 1 })
  assert.equal(limited.search.reason, 'attempt-limit')
  assert.equal(limited.search.attempts, 1)
  assert.equal(limited.search.verified, false)
})
test('no jump is issued on a clear route, and arrival in midair does not count', async () => {
  const frame = crossing()
  const direct = await jumpRoute(frame, { target: [5, 3], via: [[0, 3]] })
  assert.equal(direct.reached, true)
  assert.equal(direct.search.attempts, 1)
  assert.deepEqual(direct.jumps, [])
  const gap = await jumpRoute(frame, { target: [27, 0], maxTicks: 50 })
  assert.equal(gap.search.verified, false)
  assert.equal(gap.reached, false)
  assert.equal(gap.remaining, 0)
  await assert.rejects(jumpRoute(evaluate(pass), { target: [1, 0] }), /jumpSpeed/)
})
test('generated mesh jump wins in standalone Chrome', { skip: !process.env.TEST_CHROME }, async (t) => {
  const frame = evaluate(sky)
  const result = await jumpRoute(frame, { target: [48, 0] })
  await verifyOfflineWin(t, frame, result.replay)
})
test('a low wall requires a jump and a ceiling blocks that crossing', async () => {
  const { scene } = crossing()
  const wall = {
    shape: 'box',
    material: steps.parts.pier0.material,
    dimensions: [4, 20, 7],
    position: [0, 0, 3.5],
  }
  for (const roof of [false, true]) {
    const frame = evaluate({
      ...scene,
      parts: {
        pip: { ...scene.parts!.pip, position: [-16, 0, 5] },
        deck: { ...scene.parts!.one, dimensions: [50, 20, 2] },
        wall,
        ...(roof && { roof: { ...wall, position: [0, 0, 14], dimensions: [50, 20, 2] } }),
      },
      physics: {
        ...scene.physics,
        bodies: {
          pip: steps.physics.bodies.pip,
          deck: steps.physics.bodies.pier0,
          wall: steps.physics.bodies.pier0,
          ...(roof && { roof: steps.physics.bodies.pier0 }),
        },
      },
    })
    const run = await jumpRoute(frame, { target: [16, 0], maxTicks: 75 })
    assert.equal(run.search.verified, !roof, JSON.stringify(run))
    if (!roof) assert.equal(run.jumps[0].landing?.ground, 'deck')
  }
})

test('selects the shared landing window and reports incompatible recordings', async () => {
  const options = { maxTicks: 90, maxJumps: 1, substeps: [1, 4, 4] }
  const run = await jumpRoute(crossing(71.5), { ...options, target: [71.5, 0] })
  const round = run.search.rounds[0]
  assert.deepEqual(round.levels[0].successful, [{ from: 20, through: 21 }])
  assert.deepEqual(round.successful, [{ from: 21, through: 21 }])
  assert.equal(run.jumps[0].press, 21)
  assert.equal(run.search.verified, true)
  const miss = await jumpRoute(crossing(72.5), { ...options, target: [72.5, 0] })
  assert.equal(miss.reached, true)
  assert.equal(miss.search.verified, false)
  assert.equal(miss.search.reason, 'variant-mismatch')
  assert.deepEqual(
    miss.search.levels.map((l) => l.reached),
    [true, false],
  )
  assert.deepEqual(miss.search.rounds[0].successful, [])
})

test('one prefixed recording wins on both engines at four resolutions', async () => {
  const frame = evaluate(steps)
  const run = await jumpRoute(frame, {
    target: [66, 0],
    inputs: [{ x: 0, y: 0, ticks: 3 }],
    backends: ['native', 'rapier'],
    substeps: [1, 2, 4, 8],
  })
  assert.equal(run.search.verified, true)
  assert.equal(run.search.levels.length, 8)
  for (const level of run.search.levels) {
    const { backend, substeps } = level
    const result = await replay(gameVariant(frame, { backend, substeps }).frame, run.replay.inputs)
    assert.equal(result.status, 'won')
    assert.equal(level.status, result.status)
    assert.equal(level.ticks, result.ticks)
    assert.equal(level.ground, result.characters?.pip.ground)
  }
  await assert.rejects(
    jumpRoute(frame, {
      target: [66, 0],
      inputs: Array(40).fill({ x: 0, y: 0, ticks: 600 }),
      maxTicks: 12000,
      backends: ['native', 'rapier'],
      substeps: [1, 2, 4, 8],
    }),
    /240000/,
  )
})

test('a deadline under a low ceiling requires revisiting the first of two takeoffs', async () => {
  const { scene } = crossing()
  const frame = evaluate({
    ...scene,
    parts: {
      ...scene.parts,
      two: { ...scene.parts!.two, position: [45, 0, -1], dimensions: [5, 20, 2] },
      three: { ...scene.parts!.three, position: [85, 0, -1] },
      roof: { ...scene.parts!.one, position: [93, 0, 14] },
    },
    physics: {
      ...scene.physics,
      bodies: { ...scene.physics!.bodies, roof: steps.physics.bodies.pier0 },
    },
  })
  const options = {
    target: [85, 0] as [number, number],
    maxTicks: 85,
    maxJumps: 2,
    tolerance: 0.1,
    substeps: [4],
  }
  const limited = await jumpRoute(frame, { ...options, attempts: 25 })
  assert.equal(limited.search.reason, 'attempt-limit')
  assert.equal(limited.search.attempts, 25)
  assert.equal(limited.search.verified, false)
  assert.deepEqual(
    limited.jumps.map((j) => j.landing?.ground),
    ['two', 'three'],
  )
  assert.ok(limited.remaining > options.tolerance)
  const run = await jumpRoute(frame, { ...options, backends: ['native', 'rapier'] })
  assert.ok(run.search.backtracks > 0)
  assert.ok(run.jumps[0].press < limited.jumps[0].press)
  assert.deepEqual(
    run.search.rounds.map((r) => r.selected),
    run.jumps.map((j) => j.press),
  )
  assert.equal(run.search.verified, true)
  assert.equal(run.search.levels.length, 4)
  for (const { backend, substeps } of run.search.levels) {
    const snapshot = await replay(gameVariant(frame, { backend, substeps }).frame, run.replay.inputs)
    assert.equal(snapshot.ticks, 85)
    assert.equal(snapshot.characters?.pip.ground, 'three')
    assert.ok(Math.abs(snapshot.transforms.pip[12] - 85) <= options.tolerance)
  }
})

function ferry() {
  const { scene } = crossing()
  return evaluate({
    ...scene,
    parts: { ...scene.parts, two: { ...scene.parts!.two, position: [54, 32, -1] } },
    physics: {
      ...scene.physics,
      bodies: { ...scene.physics!.bodies, two: { type: 'kinematic', shape: 'box' } },
    },
    animation: {
      duration: 2,
      loop: false,
      tracks: [
        {
          target: 'parts.two.position',
          interpolation: 'linear',
          keys: [
            { time: 0, value: [54, 32, -1] },
            { time: 1.5, value: [54, 0, -1] },
          ],
        },
      ],
    },
  })
}
test('walkers can wait at takeoff for a ferry and replay the same crossing', async () => {
  const frame = ferry()
  const options = {
    target: [54, 0] as [number, number],
    maxTicks: 100,
    maxJumps: 1,
    substeps: [4],
    backends: ['native', 'rapier'] as ('native' | 'rapier')[],
  }
  const early = await jumpRoute(frame, options)
  assert.equal(early.search.verified, false)
  const capped = await jumpRoute(frame, { ...options, timing: {}, attempts: early.search.attempts })
  assert.equal(capped.search.reason, 'attempt-limit')
  const run = await jumpRoute(frame, { ...options, timing: {} })
  assert.equal(run.search.verified, true)
  const [round] = run.search.rounds
  assert.equal(round.wait, 6)
  assert.deepEqual(round.successful, [{ from: 24, through: 27 }])
  assert.equal(round.selected, 25)
  assert.deepEqual(run.replay.inputs.slice(0, 3), [
    { x: 1, y: 0, ticks: 18 },
    { x: 0, y: 0, ticks: 6 },
    { x: 1, y: 0, ticks: 1, action: true },
  ])
  for (const { backend, substeps } of run.search.levels) {
    const snapshot = await replay(gameVariant(frame, { backend, substeps }).frame, run.replay.inputs)
    assert.equal(snapshot.characters?.pip.ground, 'two')
    const [x, y] = snapshot.transforms.pip.slice(12, 14)
    assert.ok(Math.hypot(x - 54, y) <= 0.5)
  }
})

test(
  'a timed landing on a moving platform wins offline',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { scene } = ferry()
    const frame = evaluate({
      ...scene,
      game: {
        ...scene.game,
        rules: [
          {
            on: { type: 'support', entity: 'pip', phase: 'begin', ground: 'two' },
            actions: [{ type: 'score', amount: 1 }],
          },
        ],
      },
    })
    const run = await jumpRoute(frame, {
      target: [54, 0],
      timing: {},
      maxJumps: 1,
      maxTicks: 100,
      backends: ['rapier'],
      substeps: [4],
    })
    assert.equal(run.status, 'won')
    assert.equal(run.search.verified, true)
    assert.ok(run.search.rounds[0].wait > 0)
    await verifyOfflineWin(t, frame, run.replay)
  },
)
