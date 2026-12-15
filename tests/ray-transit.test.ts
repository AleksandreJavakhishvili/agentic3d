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

test('dynamic rotation supports exclusions and ignores self', async (t) => {
  const s = setup('native', 'box')
  const frame = evaluate({
    ...s,
    physics: {
      ...s.physics,
      bodies: { runner: { ...s.physics.bodies.runner, angularVelocity: [0, 0, 20] } },
    },
  })
  const rays: RayQuery[] = [
    { ...beam, from: 'runner', space: 'local' },
    { ...beam, exclude: ['runner'] },
    beam,
  ]
  const world = await openPhysics(frame, { rayTransit: { rays, index: 'any' } })
  t.after(() => world.free())
  world.step()
  const entry = world.rayTransit()!
  assert.equal(entry.index, 2)
  const angle = entry.fraction * 0.2
  near(5 - 10 * entry.fraction, Math.cos(angle) + Math.sin(angle), 1e-4)
})

function rotating(backend: string, shape: string, substeps = 1) {
  const movingTarget = shape !== 'sphere'
  const dimensions = shape === 'cylinder' ? [2, 2, 16] : shape === 'box' ? [16, 2, 2] : [2, 2, 2]
  const scene = {
    ...example,
    parts: {
      mount: { shape: 'box', dimensions: [1, 1, 1], position: [0, 0, 0], material: 'brass' },
      solid: { shape, dimensions, position: movingTarget ? [0, 0, 0] : [5, 5, 0], material: 'brass' },
    },
    physics: {
      backend,
      substeps,
      gravity: [0, 0, 0],
      dt: 0.01,
      bodies: {
        mount: { type: movingTarget ? 'fixed' : 'kinematic', shape: 'box' },
        solid: { type: movingTarget ? 'kinematic' : 'fixed', shape },
      },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: movingTarget ? 'parts.solid.rotation' : 'parts.mount.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 0.01, value: shape === 'cylinder' ? [0, 90, 0] : [0, 0, 90] },
          ],
        },
      ],
    },
  }
  const rays: RayQuery[] = [
    movingTarget
      ? {
          origin: shape === 'box' ? [5, 5, -2] : [5, -2, 5],
          direction: shape === 'box' ? [0, 0, 1] : [0, 1, 0],
          maxDistance: 4,
          exclude: ['mount'],
        }
      : { from: 'mount', space: 'local', origin: [1, 0, 0], direction: [1, 0, 0], maxDistance: 7 },
  ]
  return { scene, rays }
}
for (const backend of ['native', 'rapier']) {
  for (const shape of ['sphere', 'box', 'cylinder']) {
    test(
      backend + ' rotating beam crossing with ' + shape + ' between two empty endpoint samples',
      async (t) => {
        for (const count of [1, 3]) {
          const { scene, rays } = rotating(backend, shape, count)
          const world = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
          t.after(() => world.free())
          assert.deepEqual(world.castRays(rays), [null])
          world.step()
          assert.deepEqual(world.castRays(rays), [null])
          const entry = world.rayTransit()!
          // Offset from the rotating centerline equals the unit radius or half width.
          const fraction = (Math.PI / 4 - Math.asin(1 / Math.sqrt(50))) / (Math.PI / 2)
          near(entry.fraction, fraction, 1e-6)
          assert.equal(entry.substep, Math.ceil(fraction * count))
          near(entry.hit.distance, shape === 'sphere' ? 6 : 2)
          const point = shape === 'sphere' ? [5.6, 4.2, 0] : shape === 'box' ? [5, 5, 0] : [5, 0, 5]
          const normal =
            shape === 'sphere' ? [0.6, -0.8, 0] : shape === 'box' ? [-0.6, 0.8, 0] : [0.8, 0, -0.6]
          for (let i = 0; i < 3; i++) {
            near(entry.hit.point[i], point[i])
            near(entry.hit.normal[i], normal[i])
          }
        }
      },
    )
  }
}
test('a turning source with insufficient range stays clear', async (t) => {
  const { scene, rays } = rotating('native', 'sphere')
  rays[0].maxDistance = 5
  const world = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
  t.after(() => world.free())
  world.step()
  assert.equal(world.rayTransit(), null)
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

test('a small angular turn at long range can cross an entire sphere', async (t) => {
  const { scene, rays } = rotating('native', 'sphere')
  scene.parts.solid.position = [10000, 0.003, 0]
  scene.parts.solid.dimensions = [0.002, 0.002, 0.002]
  scene.animation.tracks[0].keys[1].value = [0, 0, (6e-7 * 180) / Math.PI]
  rays[0].maxDistance = 1e9
  const w = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
  t.after(() => w.free())
  w.step()
  const entry = w.rayTransit()!
  near(entry.fraction, 1 / 3, 1e-6)
  near(entry.hit.distance, 9999)
})

test('a rotating beam tip distinguishes a grazing arc from a shorter clear arc', async (t) => {
  for (const gap of [0, 1e-6]) {
    const { scene, rays } = rotating('native', 'sphere')
    rays[0].maxDistance = Math.sqrt(50) - 2 - gap
    const w = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
    t.after(() => w.free())
    w.step()
    if (gap) assert.equal(w.rayTransit(), null)
    else near(w.rayTransit()!.fraction, 0.5, 2e-6)
  }
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' counter-rotating beam and box first touch at the moving beam origin', async (t) => {
    const { scene } = rotating(backend, 'box')
    scene.physics.bodies.mount.type = 'kinematic'
    scene.animation.tracks = ['solid', 'mount'].flatMap((name, i) => [
      {
        target: 'parts.' + name + '.rotation',
        keys: [
          { time: 0, value: [0, 0, 45 * (1 - i)] },
          { time: 0.01, value: [0, 0, 45 * i] },
        ],
      },
      {
        target: 'parts.' + name + '.position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 0.01, value: [5, 2, 5] },
        ],
      },
    ])
    const rays: RayQuery[] = [
      { from: 'mount', space: 'local', origin: [4, 0, 0], direction: [1, 0, 0], maxDistance: 10 },
    ]
    const w = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
    t.after(() => w.free())
    assert.equal(w.castRays(rays)[0], null)
    w.step()
    assert.equal(w.castRays(rays)[0], null)
    // The origin is 4 mm from the common center and the box half-width is 1 mm.
    const fraction = (Math.PI / 4 - Math.asin(1 / 4)) / (Math.PI / 2)
    const entry = w.rayTransit()!
    near(entry.fraction, fraction)
    near(entry.hit.distance, 0)
    near(entry.hit.point[0], 5 * fraction + 4 * Math.cos((fraction * Math.PI) / 4))
    near(entry.hit.point[1], 2 * fraction + 4 * Math.sin((fraction * Math.PI) / 4))
    near(entry.hit.point[2], 5 * fraction)
  })
}

for (const backend of ['native', 'rapier']) {
  for (const degrees of [360, -720]) {
    test(
      backend + ' tracks the first crossing of a ' + degrees + ' degree mounted scan inside one substep',
      async (t) => {
        const { scene, rays } = rotating(backend, 'sphere')
        scene.animation.tracks[0].keys[1].value[2] = degrees
        const w = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
        t.after(() => w.free())
        w.step()
        const hit = w.rayTransit()!
        assert.equal(hit?.substep, 1)
        const angle = ((degrees > 0 ? 1 : 7) * Math.PI) / 4 - Math.asin(1 / Math.sqrt(50))
        near(hit.fraction, angle / ((Math.abs(degrees) * Math.PI) / 180))
        near(hit.hit.distance, 6)
      },
    )
  }
}

test('a reversing mount reports entry in tick coordinates inside the second substep', async (t) => {
  const { scene, rays } = rotating('native', 'sphere', 2)
  scene.animation.tracks[0].keys = [
    { time: 0, value: [0, 0, 0] },
    { time: 0.005, value: [0, 0, 0] },
    { time: 0.006, value: [0, 0, 80] },
    { time: 0.01, value: [0, 0, 0] },
  ]
  const w = await openPhysics(evaluate(scene), { rayTransit: { rays, index: 0 } })
  t.after(() => w.free())
  w.step()
  const hit = w.rayTransit()!
  assert.equal(hit.substep, 2)
  near(hit.fraction, 0.5 + (0.1 * (Math.PI / 4 - Math.asin(1 / Math.sqrt(50)))) / ((80 * Math.PI) / 180))
})

test('looping full turns retain the first entry in each tick', async (t) => {
  const { scene, rays } = rotating('native', 'sphere')
  scene.animation.tracks[0].keys[1] = { time: 0.005, value: [0, 0, 360] }
  const w = await openPhysics(
    evaluate({ ...scene, animation: { ...scene.animation, duration: 0.005, loop: true } }),
    { rayTransit: { rays, index: 0 } },
  )
  t.after(() => w.free())
  for (let tick = 1; tick <= 10; tick++) {
    w.step()
    const hit = w.rayTransit()!
    assert.equal(hit.tick, tick)
    near(hit.fraction, (Math.PI / 4 - Math.asin(1 / Math.sqrt(50))) / (4 * Math.PI))
  }
})

test('a moving actor keeps its tick fraction across an unrelated full turn', async (t) => {
  const s = setup('native')
  const frame = evaluate({
    ...s,
    parts: {
      ...s.parts,
      spinner: { shape: 'box', dimensions: [1, 1, 1], position: [20, 20, 0], material: 'brass' },
    },
    physics: {
      ...s.physics,
      bodies: { ...s.physics.bodies, spinner: { type: 'kinematic', shape: 'box' } },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.spinner.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 0.01, value: [0, 0, 720] },
          ],
        },
      ],
    },
  })
  const w = await openPhysics(frame, { rayTransit: { rays: [beam], index: 0 } })
  t.after(() => w.free())
  w.step()
  const hit = w.rayTransit()!
  near(hit.fraction, 0.4)
  assert.equal(hit.hit.body, 'runner')
  near(w.motion('runner').centerMm[0], 5)
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' solver subdivisions preserve a simultaneous authored revolution', async (t) => {
    const { scene, rays } = rotating(backend, 'sphere')
    scene.animation.tracks[0].keys[1].value[2] = 360
    const frame = evaluate({
      ...scene,
      parts: {
        ...scene.parts,
        spinner: { shape: 'box', dimensions: [2, 2, 2], position: [30, 0, 0], material: 'brass' },
      },
      physics: {
        ...scene.physics,
        bodies: {
          ...scene.physics.bodies,
          spinner: { type: 'dynamic', shape: 'box', angularVelocity: [0, 0, 200 * Math.PI] },
        },
      },
    })
    const w = await openPhysics(frame, { rayTransit: { rays, index: 0 } })
    const control = await openPhysics(frame)
    t.after(() => {
      w.free()
      control.free()
    })
    w.step()
    control.step()
    assert.deepEqual(w.motion('spinner'), control.motion('spinner'))
    const hit = w.rayTransit()!
    assert.equal(hit?.hit.body, 'solid')
    near(hit.fraction, (Math.PI / 4 - Math.asin(1 / Math.sqrt(50))) / (2 * Math.PI))
  })
}
