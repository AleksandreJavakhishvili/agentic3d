import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { clearance } from '../benchmarks/cloth/clearance.js'
import { catchScene } from '../examples/catch.js'
import { evaluate, freezeMotion, glb, motionFrames, openPhysics, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { previewClip } from '../src/motion.js'
import { worldMesh } from '../src/world-geometry.js'

test('a pinned cloth catches the load and responds to its weight', async () => {
  const scene = catchScene()
  const loaded = await simulate(evaluate(scene), 240, 240)
  const end = loaded.frames[1]
  const bottom = end.cloth!.net.minMm[2]
  assert.ok(bottom > 10 && bottom < 18)
  assert.deepEqual(end.contacts, [['marble', 'net']])
  const gap = await clearance(scene)
  assert.ok(gap.minimumMm >= -0.001, JSON.stringify(gap))
  assert.ok(gap.finalMm >= 0 && gap.finalMm <= scene.physics!.cloth!.net.radius)
  scene.physics!.cloth!.net.collidesWith = []
  const filtered = (await simulate(evaluate(scene), 240, 240)).frames[1]
  assert.deepEqual(filtered.contacts, [])
  assert.ok(filtered.transforms.marble[14] < -4000)
  scene.physics!.bodies = {}
  delete scene.physics!.cloth!.net.collidesWith
  const empty = (await simulate(evaluate(scene), 240, 240)).frames[1]
  assert.deepEqual(filtered.cloth, empty.cloth)
  assert.ok(empty.cloth!.net.minMm[2] - bottom > 8)
})

test('cloth SDK samples independent world positions, keeps pins fixed and guards lifetime', async () => {
  const scene = catchScene()
  const world = await openPhysics(evaluate(scene))
  try {
    const p = world.clothPositions('net')
    assert.throws(() => world.clothPositions('marble'), /Unknown cloth/)
    for (let i = 0; i < 36; i++) world.step()
    const q = world.clothPositions('net')
    assert.notDeepEqual(p, q)
    for (const i of scene.physics!.cloth!.net.pins)
      assert.deepEqual(p.slice(i * 3, i * 3 + 3), q.slice(i * 3, i * 3 + 3))
    q.fill(0)
    assert.notDeepEqual(q, world.clothPositions('net'))
  } finally {
    world.free()
  }
  assert.throws(() => world.clothPositions('net'), /freed/)
})

test('shared mesh deformation survives preview, transforms, freeze and animated GLB', async () => {
  const scene = catchScene()
  const part = scene.parts!.net
  part.rotation = [0, 0, 23]
  scene.parts!.spare = { ...part, position: [100, 100, 30] }
  const rest = evaluate(scene)
  const frames = []
  for await (const f of motionFrames(scene, [0, 0.1, 0.2])) frames.push(f)
  const points = worldMesh(frames[1].model, 'net').points
  assert.ok(points[84].z < 20)
  assert.deepEqual(worldMesh(frames[1].model, 'spare'), worldMesh(rest.model, 'spare'))
  const frozen = evaluate(await freezeMotion(scene, 0.1))
  assert.ok(worldMesh(frozen.model, 'net').points.every((p, i) => p.distanceTo(points[i]) < 1e-5))
  assert.deepEqual(frozen.scene.assets!.weave, scene.assets!.weave)
  const clip = await previewClip(
    {
      ...scene,
      animation: {
        duration: 0.2,
        tracks: [
          {
            target: 'exposure',
            interpolation: 'linear',
            keys: [
              { time: 0, value: 0 },
              { time: 0.2, value: 1 },
            ],
          },
        ],
      },
    },
    () => false,
  )
  assert.deepEqual(
    clip!.poses[3].positions!.net,
    frames[1].model.meshes[frames[1].model.objects.net.mesh].positions,
  )
  const bytes = await glb(rest, { motion: { fps: 10, duration: 0.2 } })
  const report = await createRequire(import.meta.url)('gltf-validator').validateBytes(bytes)
  assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues.messages))
  const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
  const node = doc.nodes.findIndex((n: { name: string }) => n.name === 'net')
  assert.ok(
    doc.animations[0].channels.some(
      ({ target }: { target: { node: number; path: string } }) =>
        target.node === node && target.path === 'weights',
    ),
  )
})

test('agent can stop on cloth contact and reload the same revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', { base: 1, scene: catchScene(), label: 'Catch' })
  const request = {
    revision,
    steps: 100,
    stride: 50,
    stop: {
      kind: 'contact' as const,
      pair: ['net', 'marble'] as [string, string],
      phase: 'begin' as const,
    },
  }
  const result = await studio.call('simulate', request)
  assert.ok(result.breakpoint!.tick < 50)
  assert.ok(result.frames.at(-1)!.cloth!.net.maxDisplacementMm > 0)
  assert.deepEqual((await studio.call('simulate', request)).frames, result.frames)
})

test('unsupported backends, invalid topology and conflicting owners fail before simulation', () => {
  const scene = catchScene()
  const physics = scene.physics!
  assert.throws(() => evaluate({ ...scene, physics: { ...physics, backend: 'native' } }), /Rapier/)
  for (const pins of [[169], [3, 3]])
    assert.throws(
      () =>
        evaluate({ ...scene, physics: { ...physics, cloth: { net: { ...physics.cloth!.net, pins } } } }),
      /pins/,
    )
  physics.bodies.net = { ...physics.bodies.marble }
  assert.throws(() => evaluate(scene), /rigid body/)
  delete physics.bodies.net
  scene.assets!.weave.indices.reverse()
  const idx = scene.assets!.weave.indices
  ;[idx[0], idx[1]] = [idx[1], idx[0]]
  assert.throws(() => evaluate(scene), /consistently wound/)
})

test('attachments carry the pinned edge with a driven support and reject conflicting pins', async () => {
  const scene = catchScene()
  const rail = 'rail'
  const config = scene.physics!
  const layer = config.cloth!.net
  const input = {
    ...scene,
    parts: {
      ...scene.parts,
      rail: { shape: 'box', dimensions: [60, 2, 2], position: [0, -30, 30], material: 'brass' },
    },
    physics: { ...config, bodies: { rail: { type: 'kinematic', shape: 'box', collidesWith: [] } } },
    animation: {
      duration: 0.5,
      tracks: [
        {
          target: 'parts.rail.position',
          keys: [
            { time: 0, value: [0, -30, 30] },
            { time: 0.5, value: [10, -30, 55] },
          ],
        },
      ],
    },
  }
  const row = Array.from({ length: 13 }, (_, i) => i)
  layer.attachments = { rail: row }
  assert.throws(() => evaluate(input), /disjoint/)
  layer.pins = []
  layer.attachments = { missing: row }
  assert.throws(() => evaluate(input), /attachment body/)
  layer.attachments = { rail: row }
  const world = await openPhysics(evaluate(input))
  try {
    for (let i = 0; i < 120; i++) world.step()
    const xyz = world.clothPositions('net')
    const [x, y, z] = world.transforms()[rail].slice(12, 15)
    for (const i of row)
      assert.ok(Math.hypot(xyz[3 * i] - (x + 5 * i - 30), xyz[3 * i + 1] - y, xyz[3 * i + 2] - z) < 0.3)
  } finally {
    world.free()
  }
})
