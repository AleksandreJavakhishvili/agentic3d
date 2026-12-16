import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Box3, AnimationMixer, LoopOnce, Mesh, Vector3, Matrix4, Euler } from 'three'
import { rigidWasmFile } from '../src/portable/files.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
  auditGlbSupport,
  auditGlbVisibility,
  auditGlbGaps,
  auditGlbTrajectory,
  optimizeMotion,
  fitContacts,
  retimeAnimation,
  playbackTime,
  openStudio,
  auditGlbMotion,
  evaluate,
  skinSampler,
  glb,
  motionFrames,
} from '../src/sdk.js'
import { frameSampler } from '../src/scene.js'
import { auditSkin } from '../src/characters/audit.js'
import { skinAuditSampler } from '../src/characters/skin.js'
import mesh from '../examples/mesh.json' with { type: 'json' }
import { KHRLightsPunctual } from '@gltf-transform/extensions'
import { NodeIO } from '@gltf-transform/core'

const target = [4, -2.5, -3]
const input = {
  ...mesh,
  parts: {
    front: { ...mesh.parts.front, parent: 'back', position: [0, 0, 0] },
    back: { ...mesh.parts.back, position: [0, 0, 0], rotation: [0, 0, 0] },
  },
  rigs: {
    front: {
      root: [-7, -2.5, -3],
      joint: [0, -2.5, -3],
      tip: [7, -2.5, -3],
      target,
      targetSpace: 'world',
      pole: [0, -6, 0],
      blend: 1,
    },
  },
  animation: {
    duration: 1,
    tracks: [
      {
        target: 'parts.back.position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [2, 0, 1] },
        ],
      },
      {
        target: 'parts.back.rotation',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [0, 0, 35] },
        ],
      },
    ],
  },
}
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
test('world targets pin the actual mesh tip through parent motion and random seeks', async () => {
  const rest = evaluate(input)
  const sample = frameSampler(rest)
  const rig = rest.scene.rigs!.front
  const source = rest.model.meshes['asset-wedge'].positions
  const web = skinSampler(source, [14, 5, 6], wasm)
  const measure = skinAuditSampler(source, [14, 5, 6], wasm)
  assert.throws(() => web(rig), /matrix/)
  for (const t of [0, 1, 0.25, 0.5, 0.125, 1]) {
    const f = sample(t)
    const m = f.model.objects.front.matrix
    const actual = f.model.meshes['rig-front'].positions
    assert.deepEqual(actual, web(rig, m))
    const tip = new Vector3().fromArray(actual, 3).applyMatrix4(new Matrix4().fromArray(m))
    assert.ok(tip.distanceTo(new Vector3(...target)) < 1e-10)
    const audit = await auditSkin(rest, { name: 'front', times: [t] })
    assert.ok(Math.abs(audit.results[0].minimum - measure(rig, m).minimum) < 1e-10)
  }
  const doc = await new NodeIO()
    .registerExtensions([KHRLightsPunctual])
    .readBinary(await glb(rest, { motion: { fps: 4 } }))
  const part = doc
    .getRoot()
    .listNodes()
    .find((n) => n.getName() === 'front')!
  const prim = part.getMesh()!.listPrimitives()[0]
  assert.equal(prim.listTargets().length, 4)
  const base = prim.getAttribute('POSITION')!.getElement(1, [])
  for (const [i, morph] of prim.listTargets().entries()) {
    const delta = morph.getAttribute('POSITION')!.getElement(1, [])
    const f = sample((i + 1) / 4)
    const v = new Vector3().fromArray(base).add(new Vector3().fromArray(delta))
    assert.ok(
      v
        .applyMatrix4(new Matrix4().fromArray(f.model.objects.front.matrix))
        .distanceTo(new Vector3(...target)) < 1e-5,
    )
  }
})

test('the audit and playback both reject unreachable planted targets', async () => {
  const scene = structuredClone(input)
  scene.animation.tracks[0].keys[1].value = [40, 0, 0]
  const frame = evaluate(scene)
  await assert.rejects(
    () => auditSkin(frame, { name: 'front', times: [0, 1] }),
    /at 1 s: Target outside/,
  )
  assert.throws(() => frameSampler(frame)(1), /outside reachable/)
})

test('a world target uses the simulated parent pose', async () => {
  const frame = evaluate({
    ...input,
    rigs: { front: { ...input.rigs.front, root: [-13, -2.5, -3], joint: [-6, -2.5, -3], blend: 5 } },
    animation: undefined,
    physics: {
      backend: 'native',
      gravity: [0, 0, -2],
      dt: 1 / 60,
      bodies: { back: { type: 'dynamic', shape: 'box', mass: 1 } },
    },
  })
  const measure = skinAuditSampler(frame.model.meshes['asset-wedge'].positions, [14, 5, 6], wasm)
  const minima: number[] = []
  for await (const f of motionFrames(frame.scene, [0, 1])) {
    minima.push(measure(frame.scene.rigs!.front, f.model.objects.front.matrix).minimum)
    const tip = new Vector3()
      .fromArray(f.model.meshes['rig-front'].positions, 3)
      .applyMatrix4(new Matrix4().fromArray(f.model.objects.front.matrix))
    assert.ok(tip.distanceTo(new Vector3(...target)) < 1e-9)
  }
  assert.notEqual(minima[0], minima[1])
  const final = await auditSkin(frame, { name: 'front', times: [1] })
  assert.equal(final.results[0].minimum, minima[1])
  const audit = await auditSkin(frame, { name: 'front', times: [1, 0] })
  assert.equal(audit.results[0].minimum, Math.min(...minima))
})

test('one target track transfers across different limb proportions without length scaling', () => {
  for (const [upper, lower] of [
    [5, 9],
    [7, 7],
    [9, 5],
  ]) {
    const scene = structuredClone(input)
    scene.rigs.front.joint[0] = upper - 7
    scene.animation.tracks.push({
      target: 'rigs.front.target',
      keys: [
        { time: 0, value: target },
        { time: 1, value: [2, -1, -2] },
      ],
    })
    const rest = evaluate(scene)
    const sample = frameSampler(rest)
    for (let i = 0; i <= 24; i++) {
      const f = sample(i / 24)
      const r = f.scene.rigs!.front
      const points = skinSampler(
        [...r.root, ...r.joint, ...r.tip],
        [1, 1, 1],
        wasm,
      )(r, f.model.objects.front.matrix)
      const [root, joint, tip] = [0, 3, 6].map((j) => new Vector3().fromArray(points, j))
      assert.ok(Math.abs(root.distanceTo(joint) - upper) < 1e-10)
      assert.ok(Math.abs(joint.distanceTo(tip) - lower) < 1e-10)
      tip.applyMatrix4(
        new Matrix4().fromArray(f.model.objects.front.matrix).scale(new Vector3(1 / 14, 1 / 5, 1 / 6)),
      )
      assert.ok(tip.distanceTo(new Vector3(...r.target)) < 1e-10)
    }
  }
})

test('the oriented end follows XYZ rotation through a moving parent even across the angle seam', () => {
  const scene = structuredClone(input)
  scene.animation.tracks.push({
    target: 'rigs.front.tipRotation',
    keys: [
      { time: 0, value: [10, 15, 170] },
      { time: 1, value: [10, 15, -170] },
    ],
  })
  const rest = evaluate(scene)
  const sample = frameSampler(rest)
  for (const t of [0.5, 1, 0, 0.25]) {
    const f = sample(t)
    const r = f.scene.rigs!.front
    const m = new Matrix4().fromArray(f.model.objects.front.matrix)
    const rotation = new Euler(
      ...([10, 15, 170 + 20 * t].map((x) => (x * Math.PI) / 180) as [number, number, number]),
    )
    const points = f.model.meshes['rig-front'].positions
    for (const i of [1, 2, 4, 5]) {
      const original = new Vector3()
        .fromArray(rest.model.meshes['asset-wedge'].positions, i * 3)
        .multiply(new Vector3(14, 5, 6))
      const expected = original
        .sub(new Vector3(...r.tip))
        .applyEuler(rotation)
        .add(new Vector3(...target))
      assert.ok(
        new Vector3()
          .fromArray(points, i * 3)
          .applyMatrix4(m)
          .distanceTo(expected) < 1e-10,
      )
    }
  }
})

test('world orientation compensates half turns, part dimensions and oblique rotations on both bindings', () => {
  const points = [0.5, 0, 0, 0.5, 0.5, 0, 0.5, 0, 0.5, 0.35, 0.2, 0.25]
  const dims: [number, number, number] = [14, 6, 4]
  const native = skinSampler(points, dims)
  const web = skinSampler(points, dims, wasm)
  for (const angles of [
    [0, 0, 0],
    [Math.PI, 0, 0],
    [0, Math.PI, 0],
    [0, 0, Math.PI],
    [2, 1, -2],
    [1, 2, 2],
  ]) {
    const matrix = new Matrix4().makeRotationFromEuler(new Euler(...angles)).setPosition(50, 24, -16)
    const goal = new Vector3(4, 0, 0).applyMatrix4(matrix)
    matrix.scale(new Vector3(...dims))
    const rig = {
      root: [-7, 0, 0],
      joint: [0, 0, 0],
      tip: [7, 0, 0],
      target: goal.toArray(),
      pole: [0, 8, 0],
      blend: 2,
      tipBlend: 3,
      targetSpace: 'world',
      tipRotation: [0, 0, 0],
    } as Parameters<typeof native>[0]
    const result = native(rig, matrix.elements)
    assert.deepEqual(result, web(rig, matrix.elements))
    for (const [i, offset] of [
      [0, [0, 0, 0]],
      [1, [0, 3, 0]],
      [2, [0, 0, 2]],
    ] as const) {
      const actual = new Vector3().fromArray(result, i * 3).applyMatrix4(matrix)
      assert.ok(actual.distanceTo(goal.clone().add(new Vector3(...offset))) < 1e-10)
    }
    assert.throws(() => native({ ...rig, tipBlend: 8 }, matrix.elements), /tipBlend/)
  }
})

test('local rotation works at rest and clearing it restores lower-segment motion', () => {
  const sample = skinSampler([0.5, 0.5, 0], [2, 2, 2])
  const rig: Parameters<typeof sample>[0] = {
    root: [-1, 0, 0],
    joint: [0, 0, 0],
    tip: [1, 0, 0],
    target: [1, 0, 0],
    pole: [0, 1, 0],
    blend: 0.5,
    tipRotation: [90, 0, 0],
  }
  const result = sample(rig)
  assert.ok(new Vector3(...result).distanceTo(new Vector3(0.5, 0, 0.5)) < 1e-10)
  assert.deepEqual(sample({ ...rig, tipRotation: null }), [0.5, 0.5, 0])
})

test('four morph weights follow independent playback between baked parent poses', async () => {
  const frame = evaluate(input)
  const sample = frameSampler(frame)
  const trajectory = { objects: ['front'], hz: 32, toleranceMm: 0.01 }
  for (const interpolation of ['LINEAR', 'STEP'] as const) {
    const bytes = await glb(frame, { motion: { fps: 4, interpolation } })
    const result = await auditGlbTrajectory(frame, bytes, trajectory)
    assert.deepEqual(result, await auditGlbTrajectory(frame, bytes, trajectory, wasm))
    await assert.rejects(auditGlbMotion(bytes, { loop: ['front'] }), /rigid/)
    const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
    const mixer = new AnimationMixer(scene)
    const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    const front = scene.getObjectByName('front') as Mesh
    let peak = 0,
      worstTime = 0
    for (let i = 0; i <= 32; i++) {
      const time = i / 32
      mixer.setTime(time)
      scene.updateMatrixWorld(true)
      const { model } = sample(time)
      const positions = model.meshes['rig-front'].positions
      const matrix = new Matrix4().fromArray(model.objects.front.matrix)
      for (let k = 0; k < positions.length; k += 3) {
        const v = front.getVertexPosition(k / 3, new Vector3()).applyMatrix4(front.matrixWorld)
        const source = new Vector3().fromArray(positions, k).applyMatrix4(matrix)
        const distance = source.distanceTo(new Vector3(v.x, -v.z, v.y).multiplyScalar(1000))
        if (distance > peak) {
          peak = distance
          worstTime = time
        }
      }
    }
    assert.ok(peak > 0.01)
    assert.ok(Math.abs(result.results[0].maxErrorMm - peak) < 1e-5, JSON.stringify({ peak, result }))
    assert.equal(result.results[0].worstTime, worstTime)
  }
  const search = await optimizeMotion(frame, { candidates: [1, 4, 16, 32], trajectory })
  assert.equal(search.selected?.options.motion.fps, 16)
  assert.deepEqual(
    search.results.map((r) => r.passed),
    [false, false, true, true],
  )
  const rigid = evaluate({ ...input, rigs: {} })
  const dropped = await glb(rigid, { motion: { fps: 32 } })
  assert.equal((await auditGlbTrajectory(frame, dropped, trajectory)).passed, false)
  const added = await glb(frame, { motion: { fps: 32 } })
  assert.equal((await auditGlbTrajectory(rigid, added, trajectory)).passed, false)
})

test('pinning a deforming tip distinguishes baked slip from source drift', async () => {
  const frame = evaluate(input)
  const pin = { object: 'front', vertex: 1, start: 0, end: 1, toleranceMm: 0.003 }
  const trajectory = { objects: ['front'], hz: 64, toleranceMm: 1, pins: [pin] }
  const coarse = await glb(frame, { motion: { fps: 4 } })
  const report = await auditGlbTrajectory(frame, coarse, trajectory)
  assert.deepEqual(report, await auditGlbTrajectory(frame, coarse, trajectory, wasm))
  assert.equal(report.results[0].failures, 0)
  assert.ok(report.contacts[0].source.driftMm < 1e-10)
  assert.equal(report.contacts[0].sourceAtSample?.passed, true)
  assert.ok(report.contacts[0].sourceAtSample!.errorMm < 1e-10)
  assert.equal(report.contacts[0].delivered.passed, false)
  assert.equal(report.passed, false)
  const result = await optimizeMotion(frame, { trajectory, candidates: [4, 16, 32] })
  assert.equal(result.selected?.options.motion.fps, 16)
  assert.ok(Math.abs(report.contacts[0].delivered.slideMm - 0.028531) < 1e-6)
  assert.equal(result.results[0].passed, false)
})

function frontAnchors() {
  return [1, 2, 4, 5].map((vertex) => ({
    vertex,
    anchorMm: [4, vertex === 2 || vertex === 5 ? 2.5 : -2.5, vertex >= 4 ? 3 : -3] as [
      number,
      number,
      number,
    ],
  }))
}

test('contact fit recovers the end pose, verifies export and only edits on request', async (t) => {
  const frame = evaluate(input)
  const anchors = frontAnchors()
  const group = { object: 'front', anchors }
  const options = { groups: [group], motion: { fps: 16 }, hz: 32, contactToleranceMm: 0.01 }
  const fit = await fitContacts(frame, options)
  assert.equal(fit.status, 'corrected', JSON.stringify(fit))
  assert.deepEqual(await fitContacts(frame, options, wasm), fit)
  assert.ok(fit.before.source.driftMm > 1)
  assert.ok(fit.after.delivered.driftMm < 0.01)
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Sliding',
    scene: frame.scene,
  })
  const preview = await studio.call('fit_contacts', { revision, ...options })
  assert.deepEqual(preview.changes, fit.changes)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const saved = await studio.call('edit', { base: revision, label: 'Plant', changes: fit.changes })
  const stable = await studio.call('fit_contacts', { revision: saved.revision, ...options })
  assert.equal(stable.status, 'stable')
  assert.equal(stable.changes, null)
  const invalid = structuredClone(options)
  invalid.groups[0].anchors[3].anchorMm[0] += 1
  const failure = await fitContacts(frame, invalid)
  assert.equal(failure.status, 'inconsistent')
  assert.equal(failure.changes, null)
  await assert.rejects(
    fitContacts(frame, { ...options, groups: [{ ...group, anchors: Array(3).fill(anchors[0]) }] }),
    /noncollinear/,
  )
  const coarse = await fitContacts(frame, { ...options, motion: { fps: 1 } })
  assert.equal(coarse.status, 'failed')
  assert.equal(coarse.changes, null)
})

test('alternating holds and swing lift survive export and reject a lost apex', async () => {
  const frame = evaluate(input)
  const anchors = frontAnchors()
  const next = anchors.map(({ vertex, anchorMm: [x, y, z] }) => ({
    vertex,
    anchorMm: [x - 0.5, y, z] as [number, number, number],
  }))
  const swings = [
    { release: 0.125, land: 0.375, liftMm: 1, anchors: next },
    { release: 0.625, land: 0.875, liftMm: 1, anchors },
  ]
  const group = { object: 'front', anchors, swings }
  const options = { groups: [group], motion: { fps: 64 }, hz: 128, contactToleranceMm: 0.01 }
  const fit = await fitContacts(frame, options)
  assert.equal(fit.status, 'corrected', JSON.stringify(fit))
  assert.deepEqual(await fitContacts(frame, options, wasm), fit)
  assert.equal(fit.after.swings?.length, 8)
  for (const point of fit.after.swings!) {
    assert.ok(point.delivered.riseMm >= 0.99)
    assert.ok(point.source.dropMm < 1e-8)
  }
  const lost = await fitContacts(frame, {
    ...options,
    motion: { fps: 8 },
    toleranceMm: 10,
    groups: [{ ...group, swings: [{ ...swings[0], land: 0.25 }] }],
  })
  assert.equal(lost.status, 'failed')
  assert.equal(lost.changes, null)
  assert.ok(lost.after.firstFailure?.minRiseMm)
  assert.equal(lost.after.firstFailure?.source.passed, true)
  assert.equal(lost.after.firstFailure?.delivered.passed, false)
  const bad = (swings: typeof group.swings) =>
    fitContacts(frame, { ...options, groups: [{ ...group, swings }] })
  await assert.rejects(bad(swings.toReversed()), /separated/)
  await assert.rejects(bad([{ ...swings[0], anchors: anchors.slice(1) }]), /same distinct/)
  await assert.rejects(bad([{ ...swings[0], land: 1 }]), /separated/)
})

test('GLB support uses the moving mesh and rejects fixed inertia on a morphing load', async () => {
  const frame = evaluate(input)
  const bytes = await glb(frame, { motion: { fps: 4 } })
  const options = {
    objects: ['front'],
    loads: [{ object: 'front', kg: 1 }],
    hz: 8,
    planeZ: -100,
    inertial: { gravityMmS2: [0, 0, -9810] as [number, number, number] },
  }
  const audit = await auditGlbSupport(bytes, options)
  assert.deepEqual(audit, await auditGlbSupport(bytes, options, wasm))
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const mixer = new AnimationMixer(scene)
  mixer.clipAction(animations[0]).play()
  const front = scene.getObjectByName('front') as Mesh
  for (const pose of audit.timeline) {
    mixer.setTime(pose.sample)
    scene.updateMatrixWorld(true)
    const box = new Box3()
    for (let i = 0; i < front.geometry.attributes.position.count; i++)
      box.expandByPoint(front.getVertexPosition(i, new Vector3()))
    const p = box.getCenter(new Vector3()).applyMatrix4(front.matrixWorld)
    const center = new Vector3(p.x, -p.z, p.y).multiplyScalar(1000)
    assert.ok(center.distanceTo(new Vector3(...pose.centerMm)) < 1e-5)
  }
  await assert.rejects(
    auditGlbSupport(bytes, {
      ...options,
      loads: [{ object: 'front', kg: 1, inertiaKgMm2: [1, 0, 0, 0, 1, 0, 0, 0, 1] }],
    }),
    /rigid mesh/,
  )
})

test('GLB clearance uses moving morph vertices on native and WebAssembly', async () => {
  const frame = evaluate({
    ...input,
    parts: {
      ...input.parts,
      probe: {
        shape: 'box',
        dimensions: [1, 100, 100],
        position: [20, -4, -3],
        material: input.parts.front.material,
      },
    },
  })
  const bytes = await glb(frame, { motion: { fps: 4 } })
  const options = { continuous: true, hz: 8, pairs: [{ first: 'front', second: 'probe', min: 0.1 }] }
  const report = await auditGlbGaps(bytes, options)
  assert.deepEqual(report, await auditGlbGaps(bytes, options, wasm))
  const { closest, farthest } = report.results[0]
  assert.ok(farthest!.distance - closest!.distance > 0.01)
  // The probe spans the whole moving mesh in Y and Z. Its near face
  // makes the true clearance a simple independent vertex extremum.
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  const mesh = scene.getObjectByName('front') as Mesh
  const distances = report.samples.map((time) => {
    mixer.setTime(time)
    scene.updateMatrixWorld(true)
    const point = new Vector3()
    let right = -Infinity
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld)
      right = Math.max(right, point.x)
    }
    return 19.5 - 1000 * right
  })
  assert.ok(Math.abs(Math.min(...distances) - closest!.distance) < 1e-5)
  assert.ok(Math.abs(Math.max(...distances) - farthest!.distance) < 1e-5)
})

test('a missing swing apex is restored even when lateral travel peaks at landing', async () => {
  const frame = evaluate({
    ...mesh,
    parts: { foot: { shape: 'box', material: 'clay', dimensions: [2, 2, 2], position: [0, 0, 0] } },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.foot.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 0.25, value: [4, 0, 1] },
            { time: 1, value: [16, 0, 0] },
          ],
        },
      ],
    },
  })
  const pin = { object: 'foot', vertex: 0, start: 0, end: 1, minRiseMm: 1, toleranceMm: 0.001 }
  const trajectory = { objects: ['foot'], pins: [pin], hz: 12, toleranceMm: 2 }
  const settings = { trajectory, candidates: [1], maxRefinements: 1 }
  const search = await optimizeMotion(frame, settings)
  assert.deepEqual(search.selected?.options.motion.extraTimes, [0.25])
  const initial = search.results[0]
  assert.ok('trajectory' in initial)
  const failure = initial.trajectory!.firstFailedPin!
  assert.equal(failure.source.worstTime, 1)
  assert.equal(failure.source.riseTime, 0.25)
  assert.equal(failure.source.passed, true)
  assert.equal(failure.delivered.passed, false)
  assert.deepEqual(await optimizeMotion(frame, settings, wasm), search)
  const impossible = await optimizeMotion(frame, {
    ...settings,
    trajectory: { ...trajectory, pins: [{ ...pin, minRiseMm: 2 }] },
  })
  assert.equal(impossible.selected, null)
  assert.equal(impossible.results.length, 1)
})

test('repair measured world-control slips inside a hold without replacing the surrounding animation', async (t) => {
  const hold = { start: 0.25, end: 0.75 }
  const anchors = frontAnchors()
  const group = { object: 'front', anchors, hold }
  const options = { groups: [group], motion: { fps: 32 }, hz: 32, contactToleranceMm: 0.01 }
  const times = [0, 0.25, 0.375, 0.5, 0.625, 0.75, 1]
  const frame = evaluate({
    ...input,
    animation: {
      ...input.animation,
      tracks: [
        ...input.animation.tracks,
        {
          target: 'rigs.front.target',
          interpolation: 'smoothstep',
          keys: times.map((time, i) => ({ time, value: [4 - [1, 0, 0.4, 0, 0, 0, 0.5][i], -2.5, -3] })),
        },
        {
          target: 'rigs.front.tipRotation',
          interpolation: 'linear',
          keys: times.map((time, i) => ({ time, value: [0, 0, [3, 0, 0, 0, 2, 0, 5][i]] })),
        },
      ],
    },
  })
  const original = structuredClone(frame.scene)
  const result = await fitContacts(frame, options)
  assert.equal(result.status, 'corrected', JSON.stringify(result).slice(0, 1600))
  assert.deepEqual(
    result.repairs?.map((r) => r.sample),
    [0.375, 0.625],
  )
  assert.ok(result.before.source.driftMm > 0.39)
  assert.ok(result.after.source.driftMm < 1e-10)
  assert.ok(result.after.delivered.driftMm < 0.01)
  assert.deepEqual(result, await fitContacts(frame, options, wasm))
  assert.deepEqual(frame.scene, original)
  const tracks = result.changes.animation!.tracks
  assert.deepEqual(tracks.slice(0, 2), original.animation!.tracks.slice(0, 2))
  for (const i of [2, 3]) {
    const track = original.animation!.tracks[i]
    assert.equal(tracks[i].interpolation, track.interpolation)
    for (const j of [0, 3, 6]) assert.deepEqual(tracks[i].keys[j], track.keys[j])
  }
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Moving hold',
    scene: frame.scene,
  })
  const preview = await studio.call('fit_contacts', { revision, ...options })
  assert.deepEqual(preview.changes, result.changes)
  const edited = await studio.call('edit', {
    base: revision,
    label: 'Repair hold',
    changes: result.changes,
  })
  const repeat = await studio.call('fit_contacts', { revision: edited.revision, ...options })
  assert.equal(repeat.status, 'stable')
  const coarse = await studio.call('fit_contacts', {
    revision: edited.revision,
    ...options,
    motion: { fps: 4 },
  })
  assert.equal(coarse.status, 'failed')
  assert.equal(coarse.changes, null)
  await assert.rejects(
    fitContacts(frame, { ...options, groups: [{ object: 'front', anchors }] }),
    /animated end control/,
  )
})

test('retimed holds insert boundary keys in authored seconds and preserve free motion keys', async () => {
  const source = evaluate({
    ...input,
    rigs: { front: { ...input.rigs.front, tipRotation: [0, 0, 0] } },
    animation: {
      ...input.animation,
      tracks: [
        ...input.animation.tracks,
        {
          target: 'rigs.front.target',
          interpolation: 'linear',
          keys: [
            { time: 0, value: [3, -2.5, -3] },
            { time: 1, value: [3.5, -2.5, -3] },
          ],
        },
      ],
    },
  })
  const frame = evaluate(retimeAnimation(source.scene, 2, { start: 0, end: 0.5 }))
  const clock = frame.scene.animation!
  const hold = { start: playbackTime(clock, 0.25), end: playbackTime(clock, 0.75) }
  const options = {
    groups: [{ object: 'front', anchors: frontAnchors(), hold }],
    motion: { fps: 32 },
    hz: 32,
    contactToleranceMm: 0.01,
  }
  const result = await fitContacts(frame, options)
  assert.equal(result.status, 'corrected', JSON.stringify(result).slice(0, 1400))
  assert.deepEqual(
    result.repairs?.[0].authoredTimes.map((t) => playbackTime(clock, t)),
    [hold.start, hold.end],
  )
  const tracks = result.changes.animation!.tracks
  assert.equal(tracks.length, 3)
  assert.deepEqual(
    tracks[2].keys.map((k) => playbackTime(clock, k.time)),
    [0, hold.start, hold.end, clock.duration],
  )
  assert.deepEqual(tracks[2].keys[0], clock.tracks[2].keys[0])
  assert.deepEqual(tracks[2].keys.at(-1), clock.tracks[2].keys.at(-1))
  assert.deepEqual(result.changes.animation!.timing, clock.timing)
  assert.equal(result.after.selfContact.passed, true)
  assert.ok(result.after.delivered.driftMm < options.contactToleranceMm)
  await assert.rejects(
    fitContacts(frame, { ...options, motion: { fps: 32, duration: 1 } }),
    /full authored/,
  )
})

test('one repair handles three planted poses and verifies both authored swings', async () => {
  const at = (x: number) =>
    frontAnchors().map(({ vertex, anchorMm: [, y, z] }) => ({
      vertex,
      anchorMm: [x, y, z] as [number, number, number],
    }))
  const group = {
    object: 'front',
    hold: { start: 0, end: 1 },
    anchors: at(4),
    swings: [
      { release: 0.125, land: 0.375, liftMm: 0.8, anchors: at(3.5) },
      { release: 0.625, land: 0.875, liftMm: 0.8, anchors: at(4) },
    ],
  }
  const options = { groups: [group], motion: { fps: 64 }, hz: 64, contactToleranceMm: 0.01 }
  function walk(apex: number) {
    const keys = [
      [0, 4, 0],
      [0.0625, 3.8, 0],
      [0.125, 4, 0],
      [0.25, 3.75, apex],
      [0.375, 3.5, 0],
      [0.5, 3.7, 0],
      [0.625, 3.5, 0],
      [0.75, 3.75, 1],
      [0.875, 4, 0],
      [0.9375, 3.7, 0],
      [1, 4, 0],
    ].map(([time, x, z]) => ({ time, value: [x, -2.5, z - 3] }))
    return evaluate({
      ...input,
      rigs: { front: { ...input.rigs.front, tipRotation: [0, 0, 0] } },
      animation: {
        duration: 1,
        tracks: [...input.animation.tracks, { target: 'rigs.front.target', keys }],
      },
    })
  }
  const frame = walk(1)
  const repaired = await fitContacts(frame, options)
  assert.equal(repaired.status, 'corrected', JSON.stringify(repaired).slice(0, 900))
  assert.deepEqual(
    repaired.repairs?.map((r) => [r.hold.start, r.sample, r.hold.end]),
    [
      [0, 0.0625, 0.125],
      [0.375, 0.5, 0.625],
      [0.875, 0.9375, 1],
    ],
  )
  assert.deepEqual(repaired, await fitContacts(frame, options, wasm))
  const track = repaired.changes.animation!.tracks[2]
  for (const i of [3, 7]) assert.deepEqual(track.keys[i], frame.scene.animation!.tracks[2].keys[i])
  assert.equal(repaired.after.swings?.length, 8)
  for (const c of repaired.after.swings!) {
    assert.ok(c.source.riseMm > 0.99 && c.delivered.riseMm > 0.99)
    assert.equal(c.continuous.status, 'clear')
  }
  const stable = await fitContacts(
    evaluate({ ...frame.scene, animation: repaired.changes.animation }),
    options,
  )
  assert.equal(stable.status, 'stable')
  const strict = { ...options, kinematics: { maxAccelerationMmS2: 1 } }
  const abrupt = await fitContacts(frame, strict)
  assert.equal(abrupt.status, 'failed')
  assert.equal(abrupt.changes, null)
  assert.equal(abrupt.after.firstFailure, null)
  const rates = abrupt.after.geometry[0].kinematics!
  assert.equal(rates.passed, false)
  assert.equal(rates.accelerationMmS2.source.passed, false)
  assert.deepEqual(abrupt, await fitContacts(frame, strict, wasm))
  for (const apex of [0.2, -0.1]) {
    const blocked = await fitContacts(walk(apex), options)
    assert.equal(blocked.status, 'failed')
    assert.equal(blocked.changes, null)
    assert.equal(blocked.after.slips?.length, 0)
    assert.equal(blocked.after.firstFailure?.minRiseMm, 0.8)
    if (apex < 0) assert.equal(blocked.after.firstFailure?.continuous.status, 'violation')
  }
  await assert.rejects(
    fitContacts(frame, { ...options, groups: [{ ...group, hold: { start: 0.125, end: 1 } }] }),
    /separated/,
  )
  await assert.rejects(
    fitContacts(frame, { ...options, groups: [{ ...group, hold: { start: 0, end: 0.875 } }] }),
    /separated/,
  )
})

test('simultaneous views use each deformed pose and each camera zoom', async () => {
  const bytes = await glb(evaluate(input), { motion: { fps: 4 }, shot: false })
  const options = { subjects: ['front'], width: 80, height: 80, hz: 8, timeline: true }
  const cameras = [
    { eye: [0, -50, 10], target: [0, 0, 0], span: 24 },
    { eye: [0, 50, 10], target: [0, 0, 0], span: 36 },
  ] as { eye: [number, number, number]; target: [number, number, number]; span: number }[]
  const pair = await auditGlbVisibility(bytes, { ...options, cameras })
  assert.deepEqual(pair, await auditGlbVisibility(bytes, { ...options, cameras }, wasm))
  for (const [i, view] of cameras.entries()) {
    const single = await auditGlbVisibility(bytes, { ...options, cameras: [view] })
    assert.deepEqual(pair.results[i].timeline, single.results[0].timeline)
    assert.ok(new Set(pair.results[i].timeline!.map((t) => t.projected)).size > 1)
  }
})
