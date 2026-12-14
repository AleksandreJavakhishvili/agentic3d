import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, freezeSimulation, openStudio, sceneSchema } from '../src/sdk.js'
import example from '../examples/physics.json' with { type: 'json' }
import resonance from '../examples/resonance.json' with { type: 'json' }

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' capture replays exact overrides after later edits', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = sceneSchema.parse({
      ...example,
      physics: {
        ...example.physics,
        backend: backend === 'native' ? 'rapier' : 'native',
        impulses: [{ step: 1, target: 'marble', vector: [0, 0, 1] }],
      },
    })
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'drop',
      scene,
    })
    const run = await studio.call('simulate', {
      revision,
      backend,
      steps: 120,
      stride: 120,
      capture: true,
      impulses: [],
      forces: [{ target: 'marble', newtons: [0, 0, 0.01], start: 1, end: 9 }],
      stop: { kind: 'physics', entity: 'marble', metric: 'speedMmS', atLeast: 500 },
    })
    const request = run.capture!
    assert.equal(request.revision, revision)
    assert.deepEqual(request.simulation.impulses, [])
    assert.equal(request.simulation.tick, run.breakpoint!.tick)
    const next = await studio.call('edit', {
      base: revision,
      label: 'lighting',
      changes: { exposure: 1 },
    })
    const still = await studio.call('sample', request)
    assert.equal(still.exposure, scene.exposure)
    assert.equal(still.physics, undefined)
    const position = run.frames.at(-1)!.transforms.marble.slice(12, 15)
    assert.deepEqual(still.parts!.marble.position, position)
    assert.deepEqual(await freezeSimulation(scene, request.simulation), still)
    const gap = await studio.call('surface_gap', { ...request, first: 'marble', second: 'tray' })
    const support = await studio.call('support', { ...request, objects: ['marble'], planeZ: 0 })
    assert.ok(Math.abs(gap.distance - support.parts[0].clearance) < 1e-5)
    assert.ok(gap.distance > 0)
    assert.equal(gap.revision, revision)
    await assert.rejects(studio.call('sample', { ...request, time: 0 }), /Omit time/)
    await assert.rejects(
      studio.call('sample', { ...request, replay: { inputs: [{ x: 0, y: 0, ticks: 1 }] } }),
      /Omit time/,
    )
    if (process.env.TEST_RENDER) {
      await studio.call('render', { ...request, backend: 'cpu', width: 96, height: 64, samples: 1 })
      const [shot] = await studio.call('renders', { revision, includeScene: true })
      assert.deepEqual(shot.scene, still)
    }
    assert.equal((await studio.call('inspect', {})).revision, next.revision)
  })
}
test('exact ticks support long simulations and reject invalid times', async () => {
  const scene = sceneSchema.parse({
    ...example,
    physics: {
      ...example.physics,
      backend: 'native',
      dt: 1 / 30,
      gravity: [0, 0, 0],
      bodies: { marble: { type: 'dynamic', shape: 'sphere', velocity: [1, 0, 0] } },
    },
  })
  const frozen = await freezeSimulation(scene, { tick: 2100 })
  assert.ok(Math.abs(frozen.parts!.marble.position[0] - 30) < 1e-7)
  for (const tick of [-1, 0.3, 12001]) await assert.rejects(freezeSimulation(scene, { tick }))
  await assert.rejects(freezeSimulation(frozen, { tick: 0 }), /no physics/)
})
test('capture includes initial spring attachments and animated prefab bodies', async () => {
  const studio = openStudio()
  try {
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'springs',
      scene: sceneSchema.parse(resonance),
    })
    for (const steps of [0, 96]) {
      const run = await studio.call('simulate', { revision, steps, capture: true })
      const still = evaluate(await studio.call('sample', run.capture!))
      for (const name of ['coral_cord', 'iris_bob', 'honey_pin']) {
        const target = run.frames.at(-1)!.transforms[name]
        assert.ok(
          still.model.objects[name].matrix.every((v, i) => Math.abs(v - target[i]) < 1e-5),
          name,
        )
      }
    }
  } finally {
    studio.close()
  }
})
