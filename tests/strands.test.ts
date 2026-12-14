import './isolated.js'
import { pairedBrush } from '../examples/paired-brush.js'
import { simulate } from '../src/physics.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { brushScene } from '../examples/brush.js'
import { evaluate, openPhysics, freezeMotion, glb, motionFrames, openStudio } from '../src/sdk.js'
import { worldMesh } from '../src/world-geometry.js'
import { previewClip } from '../src/motion.js'
import { createSession } from '../src/game/session.js'
import { gameFrames } from '../src/game/capture.js'

function brush(backend: 'rapier' | 'native' = 'native') {
  const scene = brushScene(backend)
  scene.fibers!.pile.count = 16
  return scene
}
function lengths(x: number[], i: number) {
  const ring = (j: number) =>
    new Vector3()
      .fromArray(x, j)
      .add(new Vector3().fromArray(x, j + 3))
      .add(new Vector3().fromArray(x, j + 6))
      .divideScalar(3)
  const base = ring(i),
    middle = ring(i + 9),
    tip = new Vector3().fromArray(x, i + 18)
  return [base.distanceTo(middle), middle.distanceTo(tip)]
}
for (const backend of ['native', 'rapier'] as const)
  test(
    backend + ' preserves strand length and roots while the tips lag, overshoot and settle',
    async (t) => {
      const scene = brush(backend)
      scene.physics!.gravity = [0, 0, 0]
      const world = await openPhysics(evaluate(scene))
      t.after(() => world.free())
      const rest = world.strandGeometry('pile').positions
      for (let tick = 1; tick <= 144; tick++) {
        world.step()
        const p = world.strandGeometry('pile').positions
        for (let i = 0; i < p.length; i += 21) {
          assert.deepEqual(p.slice(i, i + 9), rest.slice(i, i + 9))
          const original = lengths(rest, i)
          lengths(p, i).forEach((d, j) => assert.ok(Math.abs(d - original[j]) < 1e-7))
          if (tick === 20) assert.ok(p[i + 18] < rest[i + 18] - 1)
          if (tick === 37) assert.ok(p[i + 18] > rest[i + 18] + 1)
        }
      }
      assert.ok(world.strandState().pile.maxTipDisplacementMm < 0.05)
    },
  )

test('world gravity bends horizontal strands in a body-free scene', async (t) => {
  const scene = brush()
  delete scene.animation
  scene.physics!.bodies = {}
  scene.parts!.carriage.rotation = [0, 90, 0]
  const w = await openPhysics(evaluate(scene))
  t.after(() => w.free())
  const rest = w.strandGeometry('pile').positions
  for (let i = 0; i < 40; i++) w.step()
  const moved = w.strandGeometry('pile').positions
  assert.ok(moved[18] > rest[18] + 1)
  assert.ok(w.strandState().pile.maxTipDisplacementMm > 1)
})

test('constant translation carries the groom, an impulse disturbs it and reset restores it', async (t) => {
  const scene = brush()
  delete scene.animation
  const frame = evaluate({
    ...scene,
    physics: {
      ...scene.physics,
      gravity: [0, 0, 0],
      bodies: { carriage: { type: 'dynamic', shape: 'box', mass: 1, velocity: [100, 0, 0] } },
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  for (let i = 0; i < 12; i++) w.step()
  assert.ok(w.strandState().pile.maxTipDisplacementMm < 1e-8)
  w.impulse('carriage', [-150, 0, 0])
  w.step()
  assert.ok(w.strandState().pile.maxTipDisplacementMm > 0.5)
  w.reset('carriage')
  w.step()
  assert.ok(w.strandState().pile.maxTipDisplacementMm < 1e-8)
})
test('sparse samples, previews, frozen geometry and GLB follow the same simulation', async () => {
  const scene = brush()
  const time = 0.3
  const frames: ReturnType<typeof evaluate>[] = []
  for await (const frame of motionFrames(scene, [0, 0.1, time, time])) frames.push(frame)
  const coords = (f: (typeof frames)[number]) => f.model.meshes[f.model.objects.pile.mesh].positions
  const expected = coords(frames[2])
  assert.notDeepEqual(expected, coords(frames[0]))
  assert.deepEqual(expected, coords(frames[3]))
  for await (const f of motionFrames(scene, [time])) assert.deepEqual(coords(f), expected)
  const clip = await previewClip(scene, () => false)
  assert.deepEqual(clip!.poses[9].positions!.pile, expected)
  const frozen = evaluate(await freezeMotion(scene, time))
  assert.ok(!frozen.scene.fibers?.pile)
  const baked = worldMesh(frozen.model, 'pile').points
  assert.ok(worldMesh(frames[2].model, 'pile').points.every((p, i) => p.distanceTo(baked[i]) < 1e-6))
  const bytes = await glb(evaluate(scene), { motion: { fps: 10 } })
  const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
  assert.ok(
    doc.animations[0].channels.some(
      ({ target }: { target: { node: number; path: string } }) =>
        target.path === 'weights' && doc.nodes[target.node].name === 'pile',
    ),
  )
})

function brushGame(base: ReturnType<typeof brush>) {
  return evaluate({
    ...base,
    parts: {
      ...base.parts,
      ball: { shape: 'sphere', dimensions: [2, 2, 2], position: [40, 0, 100], material: 'rim' },
    },
    physics: {
      ...base.physics,
      bodies: { ...base.physics!.bodies, ball: { shape: 'sphere', type: 'dynamic' } },
    },
    game: {
      mode: 'sandbox',
      player: 'ball',
      instructions: 'Watch the brush',
      goal: 1,
      entities: {},
      rules: [],
    },
  })
}
test('replay and agent motion summaries advance even without visual samples', async (t) => {
  const frame = brushGame(brush())
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', { scene: frame.scene, base: 1, label: 'Brush' })
  const inputs = [{ x: 0, y: 0, ticks: 20 }]
  const trace = await studio.call('trace_game', { revision, inputs, watch: ['pile'], stride: 20 })
  const run = await createSession(frame)
  t.after(() => run.free())
  for (let i = 0; i < 20; i++) run.step({ x: 0, y: 0 })
  const snapshot = run.visualSnapshot()
  assert.deepEqual(trace.samples.at(-1)!.objects.pile.strands, snapshot.strands!.pile)
  assert.ok(snapshot.strands!.pile.maxTipDisplacementMm > 1)
  for await (const f of gameFrames(frame.scene, { inputs }, [20]))
    assert.deepEqual(f.model.meshes[f.model.objects.pile.mesh].positions, snapshot.positions!.pile)
})

test('sampled contact compression acts on moving strands and releases without changing their roots', async () => {
  const scene = brush()
  const f = evaluate({
    ...scene,
    parts: {
      ...scene.parts,
      plate: { shape: 'box', dimensions: [80, 40, 1], position: [0, 0, 9], material: 'brass' },
    },
    fibers: { pile: { ...scene.fibers!.pile, compressAgainst: 'plate' } },
  })
  for await (const frame of motionFrames(f.scene, [0.15, 0.3, 0.6])) {
    const pts = worldMesh(frame.model, 'pile').points
    assert.ok(pts.every((p) => p.z <= 8.5 + 1e-6))
    assert.ok(pts.some((p) => p.z > 8.49))
  }
})
test('dynamic layers require an explicit clock and reject incompatible plane constraints', () => {
  const scene = brush()
  assert.throws(() => evaluate({ ...scene, physics: undefined }), /scene.physics/)
  scene.fibers!.pile.supportPlane = { normal: [0, 0, 1], offsetMm: -2 }
  assert.throws(() => evaluate(scene), /support plane/)
})

test('rotating strands match a single-strand solve across full and partial batches', async (t) => {
  const scene = brush()
  scene.fibers!.pile.count = 65
  scene.animation!.tracks.push({
    target: 'parts.carriage.rotation',
    interpolation: 'linear',
    keys: [
      { time: 0, value: [0, 0, 0] },
      { time: 0.3, value: [55, 23, 110] },
    ],
  })
  const frame = evaluate(scene)
  const mesh = frame.model.objects.pile.mesh
  const rest = frame.model.meshes[mesh]
  const all = await openPhysics(frame)
  t.after(() => all.free())
  const controls = await Promise.all(
    [0, 31, 32, 63, 64].map(async (index) => {
      // Preserve the exact sampled root, scatter and taper. Changing count
      // before evaluation would resample the surface distribution.
      const one = structuredClone(frame)
      one.scene.fibers!.pile.count = 1
      one.model.meshes[mesh] = {
        positions: rest.positions.slice(index * 21, index * 21 + 21),
        indices: rest.indices.slice(0, 30),
      }
      const w = await openPhysics(one)
      t.after(() => w.free())
      return { index, w }
    }),
  )
  for (let tick = 1; tick <= 48; tick++) {
    all.step()
    const positions = all.strandGeometry('pile').positions
    for (const { index, w } of controls) {
      w.step()
      if (tick % 4 === 0)
        assert.deepEqual(
          positions.slice(index * 21, index * 21 + 21),
          w.strandGeometry('pile').positions,
        )
    }
    // Reading or editing a snapshot must not feed back into integration.
    positions.fill(NaN)
  }
})

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' separates crossing strands across batches and preserves pinned roots', async (t) => {
    const scene = brush(backend)
    scene.physics!.bodies = {}
    scene.physics!.gravity = [0, 0, 0]
    scene.physics!.substeps = 1
    const layer = scene.fibers!.pile
    layer.count = 33
    layer.dynamics!.selfCollision = true
    const frame = evaluate(scene)
    const xyz = frame.model.meshes[frame.model.objects.pile.mesh].positions
    function ring(x: number, z: number, r: number) {
      return [x + r, 0, z, x - r / 2, r, z, x - r / 2, -r, z]
    }
    for (let i = 0; i < 33; i++) {
      const sign = i === 0 ? -1 : 1
      const x = i === 0 || i === 32 ? 0 : i * 10
      xyz.splice(
        i * 21,
        21,
        ...ring(x + 2 * sign, 0, layer.radius),
        ...ring(x + sign, 4, layer.radius * 0.6),
        x - sign,
        0,
        8,
      )
    }
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const rest = w.strandGeometry('pile').positions
    w.step()
    const p = w.strandGeometry('pile').positions
    assert.equal(w.strandState().pile.contactingStrands, 2)
    const crossing = (i: number) =>
      new Vector3()
        .fromArray(p, i + 9)
        .add(new Vector3().fromArray(p, i + 12))
        .add(new Vector3().fromArray(p, i + 15))
        .divideScalar(3)
        .lerp(new Vector3().fromArray(p, i + 18), 0.5)
    assert.ok(crossing(0).distanceTo(crossing(32 * 21)) >= layer.radius * 0.6 - 1e-6)
    for (let i = 0; i < p.length; i += 21) {
      assert.deepEqual(p.slice(i, i + 9), rest.slice(i, i + 9))
      lengths(p, i).forEach((d, k) => assert.ok(Math.abs(d - lengths(rest, i)[k]) < 1e-8))
    }
    assert.ok(
      Math.abs(
        w.strandState().pile.maxTipDisplacementMm -
          new Vector3().fromArray(p, 18).distanceTo(new Vector3().fromArray(rest, 18)),
      ) < 1e-7,
    )
  })

test('parallel overlapping fibers separate without gaining launch velocity', async (t) => {
  const scene = brush()
  delete scene.animation
  scene.physics!.bodies = {}
  scene.physics!.gravity = [0, 0, 0]
  scene.physics!.substeps = 1
  const layer = scene.fibers!.pile
  layer.count = 2
  layer.spread = 0
  layer.variation = 0
  layer.dynamics = { frequencyHz: 1e-6, damping: 0, selfCollision: true }
  const frame = evaluate(scene)
  const xyz = frame.model.meshes[frame.model.objects.pile.mesh].positions
  for (let k = 0; k < 21; k++) xyz[k + 21] = xyz[k] + (k % 3 === 0 ? 0.12 : 0)
  const w = await openPhysics(frame)
  t.after(() => w.free())
  w.step()
  const p = w.strandGeometry('pile').positions
  assert.ok(p[30] - p[9] > layer.radius * 1.19)
  for (let i = 0; i < 30; i++) w.step()
  const end = w.strandGeometry('pile').positions
  assert.ok(end.every((x, i) => Math.abs(x - p[i]) < 1e-6))
})

test('strand overlap stops simulation and game replay between sparse samples', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const base = brush()
  // Reproduce the original flexible pile that overlaps on tick seven.
  delete base.fibers!.pile.dynamics!.bendHz
  base.fibers!.pile.count = 128
  base.fibers!.pile.dynamics!.selfCollision = true
  const frame = brushGame(base)
  const { revision } = await studio.call('replace', {
    scene: frame.scene,
    base: (await studio.call('inspect', {})).revision,
    label: 'Dense brush',
  })
  const stop = { kind: 'strandOverlap' as const, entity: 'pile', atLeastMm2: 0.001 }
  const sim = await studio.call('simulate', { revision, steps: 12, stride: 12, stop })
  const game = await studio.call('trace_game', {
    revision,
    inputs: [{ x: 0, y: 0, ticks: 12 }],
    watch: ['pile'],
    stride: 12,
    stop,
  })
  assert.deepEqual(game.breakpoint, sim.breakpoint)
  assert.equal(sim.breakpoint?.tick, 7)
  const state = sim.frames.at(-1)!.strands!.pile
  assert.deepEqual(game.samples.at(-1)!.objects.pile.strands, state)
  assert.equal(sim.breakpoint?.kind, 'strandOverlap')
  if (sim.breakpoint?.kind === 'strandOverlap')
    assert.equal(sim.breakpoint.value, state.maxSquaredDeficitMm2)
  assert.ok(state.overlappingLinks! > 0)
  assert.equal(state.collisionPasses, 4)
  await assert.rejects(
    studio.call('simulate', { revision, steps: 1, stop: { ...stop, entity: 'ball' } }),
    /selfCollision/,
  )
})

test('strand inspection is read-only and reports a reproducible geometric witness', async (t) => {
  const scene = brush()
  scene.fibers!.pile.count = 128
  scene.fibers!.pile.dynamics!.selfCollision = true
  const frame = evaluate(scene)
  const w = await openPhysics(frame),
    control = await openPhysics(frame)
  t.after(() => {
    w.free()
    control.free()
  })
  for (let i = 0; i < 8; i++) {
    const report = w.strandState('pile').pile
    const witness = report.worstOverlap
    if (witness) {
      const positions = w.strandGeometry('pile').positions
      function point(link: number, u: number) {
        const i = (link >> 1) * 21
        const ring = (j: number) =>
          [0, 3, 6]
            .reduce((sum, k) => sum.add(new Vector3().fromArray(positions, i + j + k)), new Vector3())
            .divideScalar(3)
        return ring(9).lerp(link % 2 ? new Vector3().fromArray(positions, i + 18) : ring(0), u)
      }
      const { firstLink, secondLink, s, t } = witness
      const d = point(firstLink, s).distanceTo(point(secondLink, t))
      const width = scene.fibers!.pile.radius * 0.6 * (2 - s - t)
      assert.ok(Math.abs(width - d - witness.depthMm) < 1e-10)
      assert.ok(Math.abs(width ** 2 - d ** 2 - report.maxSquaredDeficitMm2!) < 1e-10)
      witness.s = -1
      assert.equal(w.strandState().pile.worstOverlap!.s, s)
    }
    w.step()
    control.step()
  }
  assert.deepEqual(w.strandGeometry('pile'), control.strandGeometry('pile'))
})

test('a larger iteration budget reduces the first dense brush residual', async (t) => {
  const scene = brushScene()
  const dynamics = scene.fibers!.pile.dynamics!
  dynamics.selfCollision = true
  async function first(iterations: number) {
    dynamics.collisionIterations = iterations
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    w.step()
    const r = w.strandState().pile
    assert.equal(r.collisionPasses, iterations)
    return r
  }
  const standard = await first(4),
    refined = await first(12)
  assert.ok(refined.maxSquaredDeficitMm2! < standard.maxSquaredDeficitMm2! * 0.02)
  assert.ok(refined.overlappingLinks! < standard.overlappingLinks!)
  dynamics.collisionIterations = 33
  assert.throws(() => evaluate(scene))
})

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' resolves unequal tapered links across opposite moving brush frames', async (t) => {
    const scene = pairedBrush(backend)
    const open = async () => {
      const w = await openPhysics(evaluate(scene))
      t.after(() => w.free())
      return w
    }
    const world = await open()
    const { fine, coarse } = scene.fibers!
    scene.fibers = { fine, coarse }
    const reversed = await open()
    fine.dynamics!.collisionGroup = 'isolated'
    const isolated = await open()
    assert.equal(world.strandState().coarse.overlappingLinks, 0)
    for (let tick = 1; tick <= 60; tick++) {
      for (const w of [world, reversed, isolated]) w.step()
      if (tick !== 30 && tick !== 60) continue
      const state = world.strandState()
      assert.deepEqual(state, reversed.strandState())
      assert.equal(state.coarse.overlappingLinks, state.fine.overlappingLinks)
      assert.equal(state.coarse.overlappingLinks, state.coarse.crossLayerLinks)
      assert.equal(state.coarse.maxSquaredDeficitMm2, state.fine.maxSquaredDeficitMm2)
      for (const name of ['fine', 'coarse']) {
        const xyz = world.strandGeometry(name).positions
        const control = isolated.strandGeometry(name).positions
        assert.deepEqual(xyz, reversed.strandGeometry(name).positions)
        assert.equal(isolated.strandState()[name].contactingStrands, 0)
        if (tick === 30) {
          assert.ok(state[name].contactingStrands! > 0)
          assert.equal(state[name].worstOverlap!.secondLayer, name === 'fine' ? 'coarse' : 'fine')
          assert.ok(xyz.some((value, i) => Math.abs(value - control[i]) > 1e-4))
        } else {
          assert.equal(state[name].contactingStrands, 0)
          assert.equal(state[name].overlappingLinks, 0)
        }
        for (let i = 0; i < xyz.length; i += 21) {
          assert.deepEqual(xyz.slice(i, i + 9), control.slice(i, i + 9))
          const expected = lengths(control, i)
          lengths(xyz, i).forEach((length, j) => assert.ok(Math.abs(length - expected[j]) < 1e-8))
        }
      }
    }
  })

test('group-only breakpoint samples both witnesses and respects the lower iteration cap', async () => {
  const scene = pairedBrush()
  scene.fibers!.coarse.dynamics!.collisionIterations = 1
  const frame = evaluate(scene)
  const sim = await simulate(frame, 60, 60, {
    stop: { kind: 'strandOverlap', entity: 'fine', atLeastMm2: 0.000001 },
  })
  assert.equal(sim.breakpoint?.kind, 'strandOverlap')
  const { coarse, fine } = sim.frames.at(-1)!.strands!
  assert.equal(coarse.collisionPasses, 1)
  assert.equal(fine.collisionPasses, 1)
  const a = coarse.worstOverlap!,
    b = fine.worstOverlap!
  assert.equal(a.firstLink, b.secondLink)
  assert.equal(a.secondLink, b.firstLink)
  assert.equal(a.s, b.t)
  assert.equal(a.t, b.s)
  assert.equal(a.depthMm, b.depthMm)
  assert.equal(a.secondLayer, 'fine')
  assert.equal(b.secondLayer, 'coarse')
})

test('resetting a moving carrier invalidates cached overlap reports for its partners', async (t) => {
  const scene = brush()
  delete scene.animation
  const layer = scene.fibers!.pile
  layer.count = 1
  layer.dynamics!.collisionGroup = 'coats'
  const frame = evaluate({
    ...scene,
    parts: { ...scene.parts, peer: { ...scene.parts!.carriage, position: [-9.9, 0, 1.05] } },
    fibers: { pile: { ...layer, source: 'carriage' }, other: { ...layer, source: 'peer' } },
    physics: {
      ...scene.physics,
      gravity: [0, 0, 0],
      bodies: {
        carriage: { type: 'dynamic', shape: 'box', velocity: [-120, 0, 0], collidesWith: [] },
        peer: { type: 'fixed', shape: 'box' },
      },
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  const initial = w.strandState().other
  assert.ok(initial.overlappingLinks! > 0)
  w.step()
  assert.equal(w.strandState().other.overlappingLinks, 0)
  w.reset('carriage')
  const after = w.strandState().other
  assert.equal(after.overlappingLinks, initial.overlappingLinks)
  assert.deepEqual(after.worstOverlap, initial.worstOverlap)
})

test('large strand groups retain direct sweep order across full and partial mask blocks', async (t) => {
  const scene = pairedBrush()
  scene.fibers!.coarse.count = 513
  scene.fibers!.fine.count = 510
  const direct = await openPhysics(evaluate(scene))
  t.after(() => direct.free())
  // Two distant strands cross the 2,048-link threshold without changing
  // the order of the original links or the axis of greatest spread.
  const padded = await openPhysics(
    evaluate({
      ...scene,
      parts: { ...scene.parts, distant: { ...scene.parts!.lower, position: [500, 0, 0] } },
      fibers: { ...scene.fibers, unused: { ...scene.fibers!.coarse, count: 2, source: 'distant' } },
    }),
  )
  t.after(() => padded.free())
  let corrected = 0
  for (let i = 0; i < 32; i++) {
    direct.step()
    padded.step()
    const state = direct.strandState()
    for (const name of ['fine', 'coarse']) {
      const masked = padded.strandState(name)[name]
      assert.deepEqual(masked, state[name])
      corrected += masked.contactingStrands!
    }
  }
  assert.ok(corrected > 0)
  for (const name of ['fine', 'coarse'])
    assert.deepEqual(padded.strandGeometry(name), direct.strandGeometry(name))
})

function crossing(
  backend: 'native' | 'rapier',
  ccd: boolean,
  offset = 0,
  substeps = 1,
  masses = [1, 1],
  rootHit?: { kg?: number; animated?: boolean },
) {
  const scene = pairedBrush(backend)
  delete scene.animation
  if (rootHit?.animated) {
    scene.parts!.slider = { ...scene.parts!.lower, parent: 'lower', position: [0, 0, 0] }
    scene.fibers!.coarse.source = 'slider'
    scene.fibers!.coarse.dynamics!.frequencyHz = 1000
    scene.animation = {
      duration: 1,
      tracks: [
        {
          target: 'parts.slider.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [120, 0, 0] },
          ],
        },
      ],
    }
  }
  const parts = {
    ...scene.parts,
    lower: { ...scene.parts!.lower, position: [-0.5, 0, 0] },
    upper: rootHit
      ? { ...scene.parts!.upper, position: [0.5, -0.5, 2.5], rotation: [-90, 0, 0] }
      : { ...scene.parts!.upper, position: [0.5, offset, 10] },
  }
  const body = (v: number) => ({ type: 'dynamic', shape: 'box', velocity: [v, 0, 0], collidesWith: [] })
  for (const layer of Object.values(scene.fibers!)) {
    layer.count = 1
    layer.radius = 0.25
  }
  scene.fibers!.coarse.dynamics!.relativeMass = masses[0]
  scene.fibers!.fine.dynamics!.relativeMass = masses[1]
  scene.fibers!.coarse.dynamics!.ccd = ccd
  const frame = evaluate({
    ...scene,
    parts,
    physics: {
      ...scene.physics,
      strandNodeMassKg: rootHit?.kg,
      substeps,
      bodies: { lower: body(rootHit?.animated ? 0 : 120), upper: body(-120) },
    },
  })
  function ring(z: number, r: number) {
    return [r, 0, z, -r / 2, r, z, -r / 2, -r, z]
  }
  for (const name of ['coarse', 'fine'])
    frame.model.meshes[frame.model.objects[name].mesh].positions = [
      ...ring(0, 0.25),
      ...ring(5, 0.15),
      0,
      0,
      9,
    ]
  if (rootHit) {
    const xyz = frame.model.meshes[frame.model.objects.coarse.mesh].positions
    for (let i = 1; i < xyz.length; i += 3) xyz[i] += 2
  }
  return frame
}

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' swept strands catch an exchange of sides with clear endpoints', async (t) => {
    for (const ccd of [false, true]) {
      const w = await openPhysics(crossing(backend, ccd))
      t.after(() => w.free())
      const before = w.strandGeometry('coarse').positions
      assert.equal(w.strandState().fine.overlappingLinks, 0)
      w.step()
      const { coarse, fine } = w.strandState()
      const after = w.strandGeometry('coarse').positions
      const x = after[9] - 0.15 + w.motion('lower').centerMm[0]
      const y = w.strandGeometry('fine').positions[9] - 0.15 + w.motion('upper').centerMm[0]
      assert.deepEqual(before.slice(0, 9), after.slice(0, 9))
      lengths(after, 0).forEach((d, i) => assert.ok(Math.abs(d - lengths(before, 0)[i]) < 1e-9))
      if (ccd) {
        assert.ok(y - x >= 0.3 - 1e-8)
        assert.ok(Math.abs(coarse.firstSweepFraction! - 0.35) < 1e-7)
        assert.equal(coarse.firstSweepFraction, fine.firstSweepFraction)
        assert.equal(coarse.sweepLimitHits, 0)
        assert.ok(fine.sweptCorrections! > 0)
        w.reset('lower')
        assert.equal(w.strandState().fine.firstSweepFraction, null)
      } else {
        assert.ok(x - y > 0.99)
        assert.equal(coarse.contactingStrands, 0)
      }
    }
  })

test('sweep timing spans substeps and ignores a near miss', async () => {
  const stop = { kind: 'strandSweep' as const, entity: 'fine' }
  const hit = await simulate(crossing('native', true, 0, 4), 10, 10, { stop })
  assert.equal(hit.breakpoint?.kind, 'strandSweep')
  if (hit.breakpoint?.kind === 'strandSweep') {
    assert.equal(hit.breakpoint.tick, 1)
    assert.ok(Math.abs(hit.breakpoint.fraction - 0.35) < 1e-7)
  }
  const miss = await simulate(crossing('native', true, 0.301), 1, 1, { stop })
  assert.equal(miss.breakpoint, null)
  assert.equal(miss.frames[1].strands!.fine.sweptCorrections, 0)
  await assert.rejects(simulate(crossing('native', false), 1, 1, { stop }), /strand CCD/)
})

test('swept strand stops agree in sparse agent replay and simulation', async (t) => {
  const scene = pairedBrush()
  scene.fibers!.coarse.dynamics!.ccd = true
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: brushGame(scene).scene,
    label: 'Bristle sweep',
  })
  const stop = { kind: 'strandSweep' as const, entity: 'fine' }
  const sim = await studio.call('simulate', { revision, steps: 60, stride: 60, stop, capture: true })
  const trace = await studio.call('trace_game', {
    revision,
    stride: 60,
    stop,
    watch: ['fine'],
    inputs: [{ x: 0, y: 0, ticks: 60 }],
  })
  assert.ok(sim.breakpoint && sim.breakpoint.tick < 60)
  assert.equal(sim.capture!.simulation.tick, sim.breakpoint.tick)
  assert.deepEqual(trace.breakpoint, sim.breakpoint)
  assert.deepEqual(trace.samples.at(-1)!.objects.fine.strands, sim.frames.at(-1)!.strands!.fine)
})

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' heavier fibers yield less at the same swept contact', async (t) => {
    async function joint(masses: number[]) {
      const w = await openPhysics(crossing(backend, true, 0, 1, masses))
      t.after(() => w.free())
      w.step()
      assert.ok(Math.abs(w.strandState().coarse.firstSweepFraction! - 0.35) < 1e-7)
      return w.strandGeometry('coarse').positions[9] - 0.15 + w.motion('lower').centerMm[0]
    }
    const equal = await joint([1, 1])
    const heavy = await joint([4, 1])
    assert.ok(heavy > equal + 0.1)
    assert.ok((await joint([1, 4])) < equal - 0.1)
    assert.equal(heavy, await joint([16, 4]))
  })

for (const backend of ['native', 'rapier'] as const)
  test(
    backend + ' off-center swept root impulses include angular inertia and physical node mass',
    async (t) => {
      // Perpendicular 5 mm root links cross halfway along each axis.
      // Minimize their squared gap for a linear taper of 0.15 / 5.
      const slope = 0.03
      const nx = Math.sqrt(1 - 2 * slope * slope)
      const width = 0.15 / (nx * nx)
      const pin = 0.5 - (slope * width) / 5
      const n = new Vector3(-nx, -slope, slope)
      const ix = 122 / 12,
        iz = 521 / 12
      for (const [a, b, kg] of [
        [1, 1, 0],
        [2, 2, 0.05],
        [1, 4, 0.1],
      ]) {
        const w = await openPhysics(crossing(backend, true, 0, 1, [a, b], { kg: kg || undefined }))
        t.after(() => w.free())
        w.step()
        const state = w.strandState().coarse
        assert.equal(state.sweptCorrections, 1)
        assert.ok(Math.abs(state.firstSweepFraction! - (1 - width * nx) / 2) < 1e-6)
        const lower = w.motion('lower'),
          upper = w.motion('upper')
        const inv =
          (1 - pin) ** 2 * (1 / a + 1 / b) +
          kg * pin ** 2 * (2 + (4 * slope ** 2) / ix + (4 * nx ** 2) / iz)
        const j = (kg * 240 * nx) / inv
        const kick = n.clone().multiplyScalar(pin * j)
        if (kg) {
          const load = state.carrierLoad!
          assert.equal(load.body, 'lower')
          const force = kick.clone().multiplyScalar(0.001 / w.dt)
          assert.ok(new Vector3(...load.newtons).distanceTo(force) < 1e-5)
          assert.ok(new Vector3(...load.torqueNmm).distanceTo(new Vector3(0, 2, 0).cross(force)) < 1e-5)
          assert.ok(Math.abs(load.peakForceN.value - force.length()) < 1e-5)
          assert.ok(Math.hypot(...state.attachmentLoad!.newtons) < 1e-6)
          load.peakForceN.vector.fill(0)
          assert.ok(Math.hypot(...w.strandLoad('coarse')!.peakForceN.vector) > 0)
          w.reset('lower')
          assert.equal(w.strandLoad('coarse')!.peakForceN.value, 0)
        } else assert.equal(state.carrierLoad, undefined)
        const measured = new Vector3(...lower.velocityMmS).sub(new Vector3(120, 0, 0))
        assert.ok(measured.distanceTo(kick) < 0.0001, JSON.stringify({ measured, kick }))
        assert.ok(
          new Vector3(...upper.velocityMmS)
            .add(new Vector3(120, 0, 0))
            .add(kick)
            .length() < 0.0001,
        )
        assert.ok(
          new Vector3(...lower.spinRadS).distanceTo(
            new Vector3((2 * kick.z) / ix, 0, (-2 * kick.x) / iz),
          ) < 0.00001,
        )
        assert.ok(new Vector3(...upper.spinRadS).length() < 0.00001)
      }
    },
  )

test('moving child transmits a root impulse to its initially stationary parent', async (t) => {
  const kicks = []
  for (const animated of [false, true]) {
    // Small masses isolate the contact from the changed carrier speed.
    const w = await openPhysics(crossing('native', true, 0, 1, [1, 1], { kg: 0.0001, animated }))
    t.after(() => w.free())
    const before = w.motion('lower').velocityMmS[0]
    w.step()
    const { sweptCorrections, attachmentLoad } = w.strandState().coarse
    assert.equal(sweptCorrections, 1)
    const attachmentKick = attachmentLoad!.newtons[0] * 1000 * w.dt
    if (animated) assert.ok(Math.abs(attachmentKick + 0.024) < 0.0001)
    else assert.ok(Math.abs(attachmentKick) < 1e-9)
    kicks.push(w.motion('lower').velocityMmS[0] - before - attachmentKick)
  }
  // The stiff driven layer tracks the freely coasting reference to
  // within one percent despite its mobile nodes starting at rest.
  assert.ok(kicks[1] < 0 && Math.abs(kicks[1] / kicks[0] - 1) < 0.01, JSON.stringify(kicks))
})

test('sparse simulation and game replay catch a substep load hidden by the tick average', async (t) => {
  const scene = pairedBrush()
  scene.physics!.strandNodeMassKg = 1e-6
  scene.fibers!.coarse.dynamics!.ccd = true
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: brushGame(scene).scene,
    label: 'Brush reversal',
  })
  const stop = {
    kind: 'strandLoad' as const,
    entity: 'fine',
    metric: 'forceN' as const,
    atLeast: 0.0009,
  }
  const sim = await studio.call('simulate', { revision, steps: 100, stride: 100, stop, capture: true })
  const trace = await studio.call('trace_game', {
    revision,
    stride: 100,
    stop,
    watch: ['fine'],
    inputs: [{ x: 0, y: 0, ticks: 100 }],
  })
  assert.deepEqual(sim.breakpoint, trace.breakpoint)
  const hit = sim.breakpoint
  assert.ok(hit?.kind === 'strandLoad')
  assert.equal(hit.tick, 61)
  assert.equal(hit.substep, 2)
  assert.equal(hit.body, 'upper')
  assert.equal(sim.capture!.simulation.tick, 61)
  assert.equal(sim.frames.length, 2)
  const load = sim.frames.at(-1)!.strands!.fine.carrierLoad!
  assert.deepEqual(trace.samples.at(-1)!.objects.fine.strands!.carrierLoad, load)
  assert.ok(Math.hypot(...load.newtons) < stop.atLeast)
  assert.ok(hit.value >= stop.atLeast)
  assert.deepEqual(hit.vector, load.peakForceN.vector)
  assert.ok(Math.abs(hit.value - Math.hypot(...hit.vector)) < 1e-12)
})

test('strand load stops require mass and a carrier but no collisions', async () => {
  const scene = brush()
  const stop = {
    kind: 'strandLoad' as const,
    metric: 'torqueNmm' as const,
    entity: 'pile',
    atLeast: 1e-8,
  }
  await assert.rejects(simulate(evaluate(scene), 4, 4, { stop }), /strandNodeMassKg/)
  scene.physics!.strandNodeMassKg = 1e-6
  await assert.rejects(
    simulate(evaluate(scene), 4, 4, { stop: { ...stop, entity: 'absent' } }),
    /attached to a physics body/,
  )
  const sim = await simulate(evaluate(scene), 4, 4, { stop })
  assert.ok(sim.breakpoint?.kind === 'strandLoad')
  assert.equal(sim.breakpoint.body, 'carriage')
  assert.deepEqual(
    sim.breakpoint.vector,
    sim.frames.at(-1)!.strands!.pile.carrierLoad!.peakTorqueNmm.vector,
  )
  const miss = await simulate(evaluate(scene), 4, 4, { stop: { ...stop, atLeast: 1e6 } })
  assert.equal(miss.breakpoint, null)
})

test('upright fiber deflection follows the small-displacement stiffness matrix under compression', async (t) => {
  const scene = brush()
  delete scene.animation
  const layer = scene.fibers!.pile
  Object.assign(layer, { count: 1, spread: 0, variation: 0, bend: 0, length: 10 })
  const a = 5.9,
    b = 4.5,
    r = a / (a + b),
    g = 9810
  const k = (2 * Math.PI * layer.dynamics!.frequencyHz) ** 2
  const bend = (2 * Math.PI * layer.dynamics!.bendHz!) ** 2
  // A unit node mass moves sideways at each of the two links. Gravity
  // contributes -g*(2*x²/a + (y-x)²/b)/2 to quadratic potential energy.
  const A = k + bend - (2 * g) / a - g / b,
    B = g / b - r * bend,
    D = k + r * r * bend - g / b
  const determinant = A * D - B * B
  assert.ok(A > 0 && determinant > 0)
  for (const side of [-0.1, 0.1]) {
    Object.assign(scene.physics!, { bodies: {}, gravity: [side, 0, -g], substeps: 4 })
    const world = await openPhysics(evaluate(scene))
    t.after(() => world.free())
    const start = world.strandPositions('pile')
    for (let i = 0; i < 240; i++) world.step()
    const finish = world.strandPositions('pile')
    const x = (side * (D - B)) / determinant,
      y = (side * (A - B)) / determinant
    assert.ok(Math.abs((finish[0] - start[0]) / x - 1) < 0.005)
    assert.ok(Math.abs((finish[3] - start[3]) / y - 1) < 0.005)
  }
})
