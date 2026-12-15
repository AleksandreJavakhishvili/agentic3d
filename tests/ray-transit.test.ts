import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, sceneSchema, type RayQuery } from '../src/sdk.js'
import example from '../examples/physics.json' with { type: 'json' }
const beam: RayQuery = { origin: [0, -5, 0], direction: [0, 1, 0], maxDistance: 10 }
function setup(backend: string, shape = 'sphere', substeps = 1) {
  return {
    ...example,
    parts: { runner: { shape, material: 'brass', position: [-5, 0, 0], dimensions: [2, 2, 2] } },
    physics: {
      backend,
      dt: 0.01,
      gravity: [0, 0, 0],
      substeps,
      bodies: { runner: { shape, type: 'dynamic', velocity: [1000, 0, 0] } },
    },
    game: {
      mode: 'sandbox',
      player: 'runner',
      instructions: 'Cross the beam',
      goal: 1,
      entities: {},
      rules: [],
    },
  }
}
function near(x: number, y: number, tolerance = 1e-5) {
  assert.ok(Math.abs(x - y) < tolerance, x + ' vs ' + y)
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' simulation and game trace capture the crossing when both samples miss', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision: base } = await studio.call('inspect', {})
    const { revision } = await studio.call('replace', {
      base,
      label: 'Beam',
      scene: sceneSchema.parse(setup(backend)),
    })
    const rays = [beam]
    const stop = { kind: 'rayTransit', index: 'any' } as const
    const args = { revision, rays, stride: 3, steps: 3 }
    const ordinary = await studio.call('simulate', {
      ...args,
      stop: { kind: 'ray', phase: 'enter', index: 0 },
    })
    assert.equal(ordinary.breakpoint, null)
    const result = await studio.call('simulate', { ...args, stop })
    const game = await studio.call('trace_game', {
      revision,
      rays,
      stride: 3,
      inputs: [{ x: 0, y: 0, ticks: 3 }],
      stop,
    })
    assert.deepEqual(result.breakpoint, game.breakpoint)
    assert.deepEqual(
      game.samples.map((s) => [s.tick, s.hits]),
      [
        [0, [null]],
        [1, [null]],
      ],
    )
    const b = result.breakpoint
    assert.ok(b?.kind === 'rayTransit')
    assert.equal(b.index, 0)
    assert.equal(b.tick, 1)
    near(b.fraction, 0.4)
    near(b.hit.distance, 5)
    near(b.hit.point[0], 0)
    near(b.hit.normal[0], 1)
    await assert.rejects(studio.call('simulate', { revision, steps: 1, stop }), /requires rays/)
    await assert.rejects(
      studio.call('simulate', { ...args, stop: { ...stop, index: 1 } }),
      /Missing rays/,
    )
  })
  for (const shape of ['box', 'sphere', 'cylinder']) {
    test(
      backend + ' ' + shape + ' chooses earliest transit across rays and resets evidence each tick',
      async (t) => {
        const rays: RayQuery[] = [
          beam,
          { ...beam, origin: [-2, -5, 0] },
          { ...beam, origin: [-2, -5, 0] },
        ]
        const w = await openPhysics(evaluate(setup(backend, shape, 8)), {
          rayTransit: { rays, index: 'any' },
        })
        t.after(() => w.free())
        w.step()
        const hit = w.rayTransit()!
        assert.equal(hit.index, 1)
        assert.equal(hit.substep, 2)
        near(hit.fraction, 0.2)
        near(hit.hit.point[0], -2)
        near(hit.hit.distance, 5, 0.001)
        w.step()
        assert.equal(w.rayTransit(), null)
      },
    )
  }
  test(
    backend + ' translated local beam follows its mount, respects filters and skips existing overlaps',
    async (t) => {
      const s = setup(backend)
      const frame = evaluate({
        ...s,
        parts: {
          ...s.parts,
          target: {
            shape: 'box',
            material: 'brass',
            position: [0, 6, 0],
            dimensions: [2, 2, 2],
            rotation: [0, 0, 45],
          },
          hidden: { shape: 'sphere', material: 'brass', position: [-3, 6, 0], dimensions: [1, 1, 1] },
          start: { shape: 'sphere', material: 'brass', position: [-5, 3, 0], dimensions: [1, 1, 1] },
        },
        physics: {
          ...s.physics,
          bodies: {
            ...s.physics.bodies,
            target: { type: 'fixed', shape: 'box' },
            hidden: { type: 'fixed', shape: 'sphere' },
            start: { type: 'fixed', shape: 'sphere' },
          },
        },
      })
      const rays: RayQuery[] = [
        { from: 'runner', space: 'local', direction: [0, 1, 0], maxDistance: 8, exclude: ['hidden'] },
      ]
      const w = await openPhysics(frame, { rayTransit: { rays, index: 0 } })
      t.after(() => w.free())
      w.step()
      const transit = w.rayTransit()!
      assert.equal(transit.hit.body, 'target')
      near(transit.fraction, (5 - Math.SQRT2) / 10)
      near(transit.hit.distance, 6)
      near(transit.hit.point[0], -Math.SQRT2)
    },
  )
}
test('a finite beam clips the sphere at its endpoint, and rejects paths just beyond reach', async (t) => {
  for (const reach of [4.2, 3.99]) {
    const rays = [{ ...beam, maxDistance: reach }]
    const world = await openPhysics(evaluate(setup('native')), { rayTransit: { rays, index: 0 } })
    t.after(() => world.free())
    world.step()
    const entry = world.rayTransit()
    if (reach < 4) assert.equal(entry, null)
    else {
      near(entry!.fraction, 0.44)
      near(entry!.hit.distance, reach)
      near(entry!.hit.point[1], -0.8)
    }
  }
})

test('transit reports an unsupported turn instead of a false miss and honors exclusions', async (t) => {
  const s = setup('native', 'box')
  const frame = evaluate({
    ...s,
    physics: {
      ...s.physics,
      bodies: { runner: { ...s.physics.bodies.runner, angularVelocity: [0, 0, 20] } },
    },
  })
  for (const [q, reason] of [
    [beam, /fixed target orientation/],
    [{ ...beam, from: 'runner', space: 'local' }, /fixed local beam orientation/],
    [{ ...beam, exclude: ['runner'] }, null],
  ] as const) {
    const world = await openPhysics(frame, { rayTransit: { rays: [q as RayQuery], index: 0 } })
    t.after(() => world.free())
    if (reason) assert.throws(() => world.step(), reason)
    else {
      world.step()
      assert.equal(world.rayTransit(), null)
    }
  }
})

test('a crossing behind a nearer solid is still a transit and the sampled ray stays occluded', async (t) => {
  const s = setup('native')
  const frame = evaluate({
    ...s,
    parts: {
      ...s.parts,
      post: { shape: 'box', position: [0, -3, 0], dimensions: [1, 1, 1], material: 'rim' },
    },
    physics: { ...s.physics, bodies: { ...s.physics.bodies, post: { type: 'fixed', shape: 'box' } } },
  })
  const rays = { ...beam, arcDegrees: 90, count: 3 }
  const world = await openPhysics(frame, { rayTransit: { rays, index: 1 } })
  t.after(() => world.free())
  const first = world.castRays(rays)[1]
  world.step()
  assert.equal(first?.body, 'post')
  assert.deepEqual(world.castRays(rays)[1], first)
  const result = world.rayTransit()!
  assert.equal(result.hit.body, 'runner')
  result.hit.point[0] = 1000
  near(world.rayTransit()!.hit.point[0], 0)
})

test('beam distance is measured from the moving origin at entry, including motion along the beam', async (t) => {
  const s = setup('native')
  const frame = evaluate({
    ...s,
    parts: {
      ...s.parts,
      mount: { shape: 'sphere', material: 'brass', position: [0, -5, 0], dimensions: [1, 1, 1] },
    },
    physics: {
      ...s.physics,
      bodies: {
        runner: { ...s.physics.bodies.runner, velocity: [1000, 200, 0] },
        mount: { type: 'dynamic', shape: 'sphere', velocity: [0, -100, 0] },
      },
    },
  })
  const w = await openPhysics(frame, {
    rayTransit: { rays: [{ from: 'mount', direction: [0, 1, 0], maxDistance: 10 }], index: 0 },
  })
  t.after(() => w.free())
  w.step()
  const result = w.rayTransit()!
  near(result.fraction, 0.4)
  near(result.hit.point[1], 0.8)
  near(result.hit.distance, 6.2)
})

test('oblique fan reports the earliest physical entry even when another slot has a lower index', async (t) => {
  const rays = { ...beam, arcDegrees: 60, count: 3 }
  const world = await openPhysics(evaluate(setup('native')), { rayTransit: { rays, index: 'any' } })
  t.after(() => world.free())
  world.step()
  // For the left beam x cos(30) + y sin(30) = 0 relative to the emitter.
  // The sphere enters when its signed center offset reaches -1 mm.
  const entry = world.rayTransit()!
  assert.equal(entry.index, 2)
  const x = -3.5 / Math.cos(Math.PI / 6)
  near(entry.fraction, (x + 5) / 10)
  near(entry.hit.point[0], x + Math.cos(Math.PI / 6))
  near(entry.hit.point[1], 0.5)
  near(entry.hit.distance, 5.5 / Math.cos(Math.PI / 6))
})
