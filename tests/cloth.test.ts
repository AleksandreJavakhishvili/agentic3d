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

for (const backend of ['rapier', 'native'] as const) {
  function makeScene() {
    const scene = catchScene()
    scene.physics!.backend = backend
    return scene
  }
  test(backend + ' a pinned cloth catches the load and responds to its weight', async () => {
    const scene = makeScene()
    const loaded = await simulate(evaluate(scene), 240, 240)
    const end = loaded.frames[1]
    const bottom = end.cloth!.net.minMm[2]
    assert.ok(backend === 'native' ? bottom > 20 && bottom < 24 : bottom > 10 && bottom < 18)
    assert.deepEqual(end.contacts, [['marble', 'net']])
    const gap = await clearance(scene)
    assert.ok(gap.minimumMm >= -0.001, JSON.stringify(gap))
    assert.ok(gap.finalMm >= 0 && gap.finalMm <= scene.physics!.cloth!.net.radius + 1e-5)
    scene.physics!.cloth!.net.collidesWith = []
    const filtered = (await simulate(evaluate(scene), 240, 240)).frames[1]
    assert.deepEqual(filtered.contacts, [])
    assert.ok(filtered.transforms.marble[14] < -4000)
    scene.physics!.bodies = {}
    delete scene.physics!.cloth!.net.collidesWith
    const empty = (await simulate(evaluate(scene), 240, 240)).frames[1]
    assert.deepEqual(filtered.cloth, empty.cloth)
    assert.ok(empty.cloth!.net.minMm[2] - bottom > (backend === 'native' ? 2 : 8))
  })

  test(
    backend + ' cloth SDK samples independent world positions, keeps pins fixed and guards lifetime',
    async () => {
      const scene = makeScene()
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
    },
  )

  test(
    backend + ' shared mesh deformation survives preview, transforms, freeze and animated GLB',
    async () => {
      const scene = makeScene()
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
    },
  )

  test(backend + ' agent can stop on cloth contact and reload the same revision', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', { select: [] })).revision,
      scene: makeScene(),
      label: 'Catch',
    })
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

  test(
    backend + ' attachments carry the pinned edge with a driven support and reject conflicting pins',
    async () => {
      const scene = makeScene()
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
          assert.ok(
            Math.hypot(xyz[3 * i] - (x + 5 * i - 30), xyz[3 * i + 1] - y, xyz[3 * i + 2] - z) < 0.3,
          )
      } finally {
        world.free()
      }
    },
  )
}
test('invalid topology and conflicting owners fail before simulation', () => {
  const scene = catchScene()
  const physics = scene.physics!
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

test('native face contact transfers momentum even when every vertex misses the sphere', async (t) => {
  const scene = catchScene()
  const physics = scene.physics!
  const world = await openPhysics(
    evaluate({
      ...scene,
      assets: { weave: { positions: [-20, -20, 0, 20, -20, 0, 0, 20, 0], indices: [0, 1, 2] } },
      parts: {
        net: { ...scene.parts!.net, dimensions: [40, 40, 1], position: [0, 0, 0] },
        marble: { ...scene.parts!.marble, dimensions: [6, 6, 6], position: [0, 0, 4] },
      },
      physics: {
        ...physics,
        backend: 'native',
        gravity: [0, 0, 0],
        substeps: 1,
        bodies: { marble: { type: 'dynamic', shape: 'sphere', mass: 0.01, velocity: [0, 0, -100] } },
        cloth: { net: { mass: 0.04, radius: 0.5 } },
      },
    }),
  )
  t.after(() => world.free())
  const meanZ = () => {
    const p = world.clothPositions('net')
    return (p[2] + p[5] + p[8]) / 3
  }
  let touched = false
  for (let i = 0; i < 20; i++) {
    const z = meanZ()
    world.step()
    touched ||= world.contacts().length > 0
    const momentum = 0.01 * world.motion('marble').velocityMmS[2] + (0.04 * (meanZ() - z)) / physics.dt
    assert.ok(Math.abs(momentum + 1) < 1e-4, String(momentum))
  }
  assert.ok(touched)
  assert.ok(meanZ() < -0.1)
})

for (const shape of ['box', 'cylinder'])
  test('native cloth rests on a ' + shape, async () => {
    const scene = catchScene()
    const frame = evaluate({
      ...scene,
      physics: {
        ...scene.physics,
        backend: 'native',
        bodies: { floor: { shape, type: 'fixed' } },
        cloth: { net: { mass: 0.04, radius: 0.5 } },
      },
    })
    const end = (await simulate(frame, 100, 100)).frames[1]
    assert.deepEqual(end.contacts, [['floor', 'net']])
    for (const z of [end.cloth!.net.minMm[2], end.cloth!.net.maxMm[2]])
      assert.ok(Math.abs(z - 0.5) < 1e-5)
  })

test('native sphere stays outside the sheet with a single solver step per tick', async () => {
  const scene = catchScene()
  scene.physics!.backend = 'native'
  scene.physics!.substeps = 1
  const result = await clearance(scene)
  assert.ok(result.minimumMm > 0.49 && result.minimumMm <= 0.5)
})
