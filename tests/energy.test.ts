import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { coastingBrush, pairedBrush } from '../examples/paired-brush.js'
import base from '../examples/physics.json' with { type: 'json' }

const stop = { kind: 'energyGain', metric: 'substep', atLeastJ: 1e-9 } as const
for (const backend of ['native', 'rapier'] as const)
  test(backend + ' sustained fiber contact keeps substep gain below one nanojoule', async () => {
    const scene = coastingBrush(backend, 1e-6)
    scene.physics!.substeps = 8
    const frame = evaluate(scene)
    const sim = await simulate(frame, 16, 16, { stop })
    assert.ok(!sim.breakpoint)
    const e = sim.frames.at(-1)!.energy!
    assert.equal(e.samples, 128)
    assert.ok(Math.abs(e.initialJ - 66.4576e-6) < 1e-10)
    assert.ok(e.residualJ < 0)
    assert.ok(e.peakRise.valueJ < stop.atLeastJ)
    const plain = await simulate(frame, 16, 16)
    assert.deepEqual(
      sim.frames.map(({ energy, ...rest }) => rest),
      plain.frames,
    )
  })

test('external work accounts for offset force, torque and discrete impulse', async () => {
  const frame = evaluate({
    ...base,
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      dt: 0.01,
      substeps: 1,
      bodies: { marble: { type: 'dynamic', shape: 'sphere', mass: 2 } },
      forces: [{ target: 'marble', start: 1, end: 1, newtons: [1, 0, 0], at: { local: [0, 1, 0] } }],
      impulses: [{ target: 'marble', step: 2, vector: [10, 0, 0] }],
    },
  })
  const sim = await simulate(frame, 2, 1, { energy: true })
  const e = sim.frames.at(-1)!.energy!
  assert.ok(Math.abs(e.forceWorkJ - 25e-6) < 1e-14)
  assert.ok(Math.abs(e.torqueWorkJ - (50 / 28.8) * 1e-6) < 1e-14)
  assert.ok(Math.abs(e.inputJ - 75e-6) < 1e-14)
  assert.ok(Math.abs(e.residualJ) < 1e-14)
})

test('overlapping stationary fibers trigger the same unsampled energy breakpoint in replay', async (t) => {
  const s = coastingBrush('native', 1e-6)
  const coarse = s.fibers!.coarse
  coarse.count = 4
  coarse.dynamics!.ccd = false
  const scene = evaluate({
    ...s,
    fibers: { coarse, fine: structuredClone(coarse) },
    parts: {
      ...s.parts,
      ball: { shape: 'sphere', dimensions: [2, 2, 2], position: [40, 0, 100], material: 'rim' },
    },
    physics: {
      ...s.physics,
      bodies: {
        lower: { ...s.physics!.bodies.lower, velocity: [0, 0, 0] },
        ball: { shape: 'sphere', type: 'dynamic' },
      },
    },
    game: { mode: 'sandbox', player: 'ball', instructions: 'Watch', goal: 1, entities: {}, rules: [] },
  }).scene
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'Overlap',
  })
  const args = { revision, stride: 10, stop }
  const sim = await studio.call('simulate', { ...args, steps: 10 })
  const trace = await studio.call('trace_game', {
    ...args,
    watch: ['coarse'],
    inputs: [{ x: 0, y: 0, ticks: 10 }],
  })
  assert.equal(sim.breakpoint?.tick, 1)
  assert.deepEqual(sim.breakpoint, trace.breakpoint)
  const e = sim.frames.at(-1)!.energy!
  assert.deepEqual(e, trace.samples.at(-1)!.energy)
  const p = e.peakRise
  assert.ok(p.contactPotentialJ > 0)
  assert.ok(
    Math.abs(p.valueJ - p.rigidJ - p.attachmentJ - p.contactKineticJ - p.contactPotentialJ) < 1e-15,
  )
})

test('incomplete energy budgets fail explicitly', async () => {
  await assert.rejects(openPhysics(evaluate(pairedBrush()), { energy: true }), /undriven/)
  await assert.rejects(
    openPhysics(evaluate(coastingBrush('native')), { energy: true }),
    /strandNodeMassKg/,
  )
})

test('gravity, compressed springs and removing a body balance in joules', async () => {
  for (const tensionOnly of [false, true]) {
    const frame = evaluate({
      ...base,
      parts: { ...base.parts, marble: { ...base.parts.marble, position: [0, 0, 10] } },
      physics: {
        backend: 'native',
        gravity: [0, 0, -1000],
        bodies: {
          tray: { shape: 'box', type: 'fixed' },
          marble: { shape: 'sphere', type: 'dynamic', mass: 2 },
        },
        springs: { s: { a: 'tray', b: 'marble', stiffness: 100, restLength: 15, tensionOnly } },
      },
    })
    const w = await openPhysics(frame, { energy: true })
    try {
      const start = w.energy()!
      assert.ok(Math.abs(start.gravityJ - 0.02) < 1e-14)
      assert.ok(Math.abs(start.springJ - (tensionOnly ? 0 : 0.0002)) < 1e-14)
      w.enable('marble', false)
      assert.equal(w.energy()!.inputJ, -start.totalJ)
      w.enable('marble', true)
      assert.equal(w.energy()!.inputJ, 0)
    } finally {
      w.free()
    }
  }
})

test('SDK observers get independent snapshots in substep order', async (t) => {
  const scene = coastingBrush('native', 1e-6)
  scene.physics!.substeps = 4
  const counts: number[] = []
  const w = await openPhysics(evaluate(scene), {
    onEnergy: (r) => {
      counts.push(r.samples)
      r.peakGain.valueJ = 10
      r.totalJ = 10
    },
  })
  t.after(() => w.free())
  w.step()
  w.step()
  assert.deepEqual(counts, [1, 2, 3, 4, 5, 6, 7, 8])
  assert.ok(w.energy()!.totalJ < 1e-4)
  assert.ok(w.energy()!.peakGain.valueJ < 1e-9)
})

test('strand node history preserves substep velocity and cannot mutate the solver', async (t) => {
  const scene = coastingBrush('native', 1e-6)
  scene.physics!.substeps = 8
  const w = await openPhysics(evaluate(scene))
  t.after(() => w.free())
  const nodes = w.strandNodes('coarse')
  assert.equal(nodes.length, 96)
  for (const { joint, tip } of nodes)
    for (const node of [joint, tip]) {
      assert.deepEqual(node.positionMm, node.targetMm)
      const vx = ((node.positionMm[0] - node.previousMm[0]) * 8) / w.dt
      assert.ok(Math.abs(vx - 80) < 1e-9)
    }
  const saved = structuredClone(nodes)
  nodes[0].joint.positionMm[1] = 500
  nodes[1].tip.previousMm[2] = -9
  nodes[2].joint.targetMm[0] = 20
  assert.deepEqual(w.strandNodes('coarse'), saved)
  assert.throws(() => w.strandNodes('missing'), /Unknown dynamic fiber/)
  w.step()
  assert.notDeepEqual(w.strandNodes('coarse'), saved)
})
