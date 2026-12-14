import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { pressScene } from '../examples/press.js'

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' press bends strands without visual compression and releases them', async (t) => {
    const scene = pressScene(true, backend)
    scene.fibers.brush.count = 120
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    let first = 0
    for (let i = 1; i <= 240; i++) {
      w.step()
      const state = w.strandState().brush
      const contact = state.solidContact!
      if (contact.peak && !first) first = i
      assert.ok((contact.residual?.depthMm ?? 0) < 1e-6, JSON.stringify(contact))
      if (i === 120) {
        assert.deepEqual(contact.bodies, ['shoe'])
        assert.ok(state.maxTipDisplacementMm > 5)
        const nodes = w.strandNodes('brush')
        // Independent check at all centerline samples in the footprint.
        for (const { joint, tip } of nodes)
          for (let k = 0; k <= 10; k++) {
            const [x, y, z] = joint.positionMm.map((p, ax) => p + ((tip.positionMm[ax] - p) * k) / 10)
            if (Math.abs(x) < 9.5 - 1e-5 && Math.abs(y) < 15 - 1e-5)
              assert.ok(z <= 6.00001 || z >= 9.99999)
          }
      }
    }
    assert.equal(first, 40)
    assert.ok(w.strandState().brush.maxTipDisplacementMm < 0.5)
    assert.deepEqual(w.strandState().brush.solidContact!.bodies, [])
  })

  test(
    backend + ' a moving body receives an equal and opposite tip impulse only when mass is enabled',
    async (t) => {
      for (const coupled of [false, true]) {
        const frame = single(backend, 'box', [0, 0, 11.2], coupled)
        const world = await openPhysics(frame)
        t.after(() => world.free())
        world.step()
        const report = world.strandState().brush.solidContact!
        assert.equal(report.peak?.t, 1, JSON.stringify(report))
        const body = world.motion('shoe').velocityMmS[2]
        const tip = world.strandNodes('brush')[0].tip
        const v = (tip.positionMm[2] - tip.previousMm[2]) / world.dt
        assert.ok(Math.abs(body - (coupled ? -30 : -60)) < 1e-4, String(body))
        assert.ok(Math.abs((report.impulseKgMmS?.shoe[2] ?? 0) - (body + 60)) < 1e-4)
        assert.ok(Math.abs(body - v) < 1e-4, String(v))
        world.reset('shoe')
        assert.equal(world.strandState().brush.solidContact!.peak, undefined)
        world.enable('shoe', false)
        world.step()
        assert.equal(world.strandState().brush.solidContact!.corrections, 0)
      }
    },
  )
}

function single(backend: 'native' | 'rapier', shape: string, position: number[], mass = false) {
  const scene = pressScene(true, backend)
  const frame = evaluate({
    ...scene,
    animation: undefined,
    parts: {
      pad: { ...scene.parts.pad, position: [0, 0, 0] },
      shoe: { ...scene.parts.shoe, shape, dimensions: [2, 2, 2], position },
    },
    fibers: { brush: { ...scene.fibers.brush, count: 1 } },
    physics: {
      backend,
      dt: 1 / 120,
      gravity: [0, 0, 0],
      ...(mass ? { strandNodeMassKg: 1 } : {}),
      bodies: { shoe: { type: 'dynamic', shape, mass: 1, velocity: [0, 0, -60] } },
    },
  })
  const ring = (z: number) => [1, 0, z, -0.5, 1, z, -0.5, -1, z]
  frame.model.meshes[frame.model.objects.brush.mesh].positions = [...ring(0), ...ring(5), 0, 0, 10]
  return frame
}

for (const shape of ['sphere', 'box', 'cylinder'])
  test(shape + ' contacts inside a tapered link when both endpoints miss', async (t) => {
    const w = await openPhysics(single('native', shape, [1.02, 0, 7.5]))
    t.after(() => w.free())
    const result = w.strandState().brush.solidContact!.residual!
    assert.equal(result.link, 1)
    assert.ok(result.t > 0.2 && result.t < 0.8, JSON.stringify(result))
    assert.ok(result.depthMm > 0)
    w.step()
    const { peak, residual } = w.strandState().brush.solidContact!
    assert.equal(peak?.link, 1)
    assert.ok((residual?.depthMm ?? 0) < 1e-6)
  })

test('unknown, duplicated and visually compressed solid targets are rejected at authoring', () => {
  const scene = pressScene(true)
  for (const names of [['unknown'], ['shoe', 'shoe']])
    assert.throws(() =>
      evaluate({
        ...scene,
        fibers: {
          brush: {
            ...scene.fibers.brush,
            dynamics: { frequencyHz: 10, damping: 10, solidContacts: names },
          },
        },
      }),
    )
  assert.throws(
    () => evaluate({ ...scene, fibers: { brush: { ...scene.fibers.brush, compressAgainst: 'shoe' } } }),
    /visual compression/,
  )
})
test('strandSolid breakpoints agree in simulation and sandbox replay across sparse samples', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const press = pressScene(true)
  press.fibers.brush.count = 120
  const scene = evaluate({
    ...press,
    parts: {
      ...press.parts,
      ball: { material: 'rim', shape: 'sphere', dimensions: [2, 2, 2], position: [80, 0, 100] },
    },
    physics: {
      ...press.physics,
      bodies: { ...press.physics!.bodies, ball: { type: 'dynamic', shape: 'sphere' } },
    },
    game: { mode: 'sandbox', player: 'ball', instructions: 'Press', goal: 1, entities: {}, rules: [] },
  }).scene
  const { revision } = await studio.call('replace', { base: 1, scene, label: 'Press' })
  const stop = { kind: 'strandSolid' as const, entity: 'brush', body: 'shoe' }
  const sim = await studio.call('simulate', { revision, steps: 60, stride: 60, stop })
  const game = await studio.call('trace_game', {
    revision,
    inputs: [{ x: 0, y: 0, ticks: 60 }],
    stride: 60,
    watch: ['brush'],
    stop,
  })
  assert.deepEqual(sim.breakpoint, { ...stop, tick: 40 })
  assert.deepEqual(game.breakpoint, sim.breakpoint)
  assert.deepEqual(game.samples.at(-1)!.objects.brush.strands, sim.frames.at(-1)!.strands!.brush)
  await assert.rejects(
    studio.call('simulate', { revision, steps: 60, stop: { ...stop, body: 'ball' } }),
    /solidContacts/,
  )
})

test('solid contact covers the wide lower ring and reports a trapped pin', async (t) => {
  const w = await openPhysics(single('native', 'sphere', [1.19, 0, 2.5]))
  const trapped = await openPhysics(single('native', 'sphere', [0, 0, 0.5]))
  t.after(() => {
    w.free()
    trapped.free()
  })
  const hit = w.strandState().brush.solidContact!.residual!
  assert.equal(hit.link, 0)
  assert.ok(hit.depthMm > 0.04 && hit.depthMm < 0.05, JSON.stringify(hit))
  w.step()
  assert.ok((w.strandState().brush.solidContact!.residual?.depthMm ?? 0) < 1e-6)
  trapped.step()
  const current = trapped.strandState().brush.solidContact!
  assert.ok(current.residual!.depthMm > 1)
  current.bodies.length = 0
  current.peak!.depthMm = 0
  const replay = trapped.strandState().brush.solidContact!
  assert.ok(replay.peak!.depthMm > 1)
  assert.deepEqual(replay.bodies, ['shoe'])
})
