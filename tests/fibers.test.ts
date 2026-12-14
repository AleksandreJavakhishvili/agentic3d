import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Vector3 } from 'three'
import {
  evaluate,
  openStudio,
  growFibers,
  sceneSchema,
  glb,
  freezeMotion,
  motionFrames,
} from '../src/sdk.js'
import { auditMesh } from '../src/mesh.js'
import { worldMesh } from '../src/world-geometry.js'
import { patch } from '../src/scene.js'
import example from '../examples/physics.json' with { type: 'json' }

const source = 'tile',
  name = 'pile'
const scene = sceneSchema.parse({
  ...example,
  physics: undefined,
  parts: {
    tile: {
      shape: 'box',
      position: [10, 0, 0],
      dimensions: [20, 10, 2],
      material: 'slate',
      rotation: [0, 90, 0],
    },
  },
})
const request = { source, name, count: 640, length: 2, radius: 0.05, material: 'rim', seed: 7 }
const top = {
  ...request,
  spread: 0,
  variation: 0,
  mask: { axis: [0, 0, 1] as [number, number, number], minDot: 1 },
}
test('area sampling after scale gives uniform density across unequal faces', () => {
  const frame = evaluate(scene)
  const all = growFibers(frame, request)
  assert.equal(all.areaMm2, 520)
  const asset = all.changes.assets.pile
  const measured = auditMesh(asset)
  assert.equal(measured.degenerate, 0)
  assert.deepEqual(measured.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  assert.equal(measured.triangles, 6400)
  assert.deepEqual(growFibers(frame, request), all)
  assert.notDeepEqual(
    growFibers(frame, { ...request, seed: 8 }).changes.assets.pile.positions.slice(0, 3),
    asset.positions.slice(0, 3),
  )
  const counts = [0, 0, 0]
  for (let k = 0; k < request.count; k++) {
    const p = (i: number) => new Vector3().fromArray(asset.positions, 21 * k + 3 * i)
    const normal = p(1)
      .sub(p(0))
      .cross(p(2).sub(p(0)))
      .normalize()
    counts[normal.toArray().findIndex((v) => Math.abs(v) > 0.99)]++
  }
  counts.forEach((value, i) => assert.ok(Math.abs(value - ([40, 80, 400][i] * 640) / 520) < 3))
})
test('masked bristles attach to a rotated animated parent and export as valid GLB', async () => {
  const { changes, areaMm2 } = growFibers(evaluate(scene), top)
  assert.equal(areaMm2, 200)
  const animated = sceneSchema.parse({
    ...patch(scene, changes),
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.tile.position',
          keys: [
            { time: 0, value: [10, 0, 0] },
            { time: 1, value: [14, 0, 0] },
          ],
        },
      ],
    },
  })
  let step = 0
  for await (const f of motionFrames(animated, [0, 0.5])) {
    const { points } = worldMesh(f.model, name)
    for (let i = 6; i < points.length; i += 7) assert.ok(Math.abs(points[i].x - 13 - step * 2) < 1e-6)
    step++
  }
  const validator = createRequire(import.meta.url)('gltf-validator')
  assert.equal((await validator.validateBytes(await glb(evaluate(animated)))).issues.numErrors, 0)
})
test('growing fibers is atomic and returns a small receipt', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', { base: 1, label: 'tile', scene, select: [] })
  const args = { ...top, base, label: 'bristles' }
  await assert.rejects(
    studio.call('grow_fibers', { ...args, mask: { axis: [1, 1, 1], minDot: 0.9 } }),
    /No surface/,
  )
  await assert.rejects(studio.call('grow_fibers', { ...args, count: 15000 }))
  const receipt = await studio.call('grow_fibers', args)
  assert.deepEqual(receipt, { revision: base + 1, name, count: 640, areaMm2: 200, triangles: 6400 })
  await assert.rejects(studio.call('grow_fibers', args), /conflict/)
  await assert.rejects(studio.call('grow_fibers', { ...args, base: receipt.revision }), /already in use/)
  const saved = await studio.call('inspect', { select: ['/parts/pile/parent', '/parts/pile/material'] })
  assert.deepEqual(saved.fields['/parts/pile/parent'], { value: source })
  assert.deepEqual(saved.fields['/parts/pile/material'], { value: 'rim' })
})

test('live layers regenerate on resize and preserve baked world geometry', async () => {
  const { name, ...recipe } = top
  const live = evaluate({ ...scene, fibers: { [name]: recipe } })
  assert.equal(live.scene.assets, undefined)
  assert.equal(live.scene.parts?.pile, undefined)
  for (const width of [20, 40]) {
    const changed = evaluate(patch(live.scene, { parts: { tile: { dimensions: [width, 10, 2] } } }))
    const baked = evaluate(
      patch(changed.scene, {
        fibers: { pile: null },
        ...growFibers(changed, { ...top, name: 'copy' }).changes,
      }),
    )
    const a = worldMesh(changed.model, name),
      b = worldMesh(baked.model, 'copy')
    assert.deepEqual(a.indices, b.indices)
    assert.ok(a.points.every((p, i) => p.distanceTo(b.points[i]) < 1e-8))
  }
  const validator = createRequire(import.meta.url)('gltf-validator')
  assert.equal((await validator.validateBytes(await glb(live))).issues.numErrors, 0)
  assert.throws(() => evaluate({ ...scene, fibers: { tile: recipe } }), /already in use/)
  assert.throws(() => evaluate(patch(live.scene, { parts: { tile: null } })), /source part/)
})
test('live layer edits preserve styling and history without saving generated assets', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('inspect', { select: [] })
  const { name, ...recipe } = top
  const { revision: base } = await studio.call('replace', {
    base: revision,
    label: 'tile',
    scene,
    select: [],
  })
  const layer = await studio.call('edit', {
    base,
    label: 'pile',
    changes: { fibers: { [name]: { ...recipe, bend: 1.2 } } },
    select: [],
  })
  const edited = await studio.call('edit', {
    base: layer.revision,
    label: 'trim',
    changes: { fibers: { pile: { length: 1 } } },
  })
  assert.deepEqual(edited.scene.fibers?.pile, { ...recipe, length: 1, bend: 1.2 })
  const removed = await studio.call('edit', {
    base: edited.revision,
    label: 'remove',
    changes: { fibers: { pile: null } },
  })
  assert.equal(evaluate(removed.scene).model.objects.pile, undefined)
  const old = await studio.call('inspect', { revision: layer.revision })
  assert.equal(old.scene.fibers?.pile.length, 2)
  assert.equal(old.scene.assets, undefined)
})
test('freezing simulation keeps the layer attached and editable', async () => {
  const live = sceneSchema.parse({
    ...example,
    fibers: { pile: { source: 'marble', count: 12, length: 1, radius: 0.1 } },
  })
  const frozen = await freezeMotion(live, 0.05)
  assert.deepEqual(frozen.fibers, live.fibers)
  assert.equal(frozen.parts?.pile, undefined)
  const after = worldMesh(evaluate(frozen).model, name)
  for await (const frame of motionFrames(live, [0.05])) {
    const before = worldMesh(frame.model, name)
    assert.ok(before.points.every((p, i) => p.distanceTo(after.points[i]) < 1e-5))
  }
})

test('a local support plane compresses bristles without folding or detaching them', () => {
  const { name, ...recipe } = top
  const supportPlane = { normal: [0, 0, -1], offsetMm: -2 }
  const frame = evaluate({ ...scene, fibers: { pile: { ...recipe, supportPlane } } })
  const mesh = frame.model.meshes[frame.model.objects.pile.mesh]
  const stats = auditMesh(mesh)
  assert.equal(stats.degenerate, 0)
  assert.equal(stats.edges.windingConflicts, 0)
  const points = worldMesh(frame.model, name).points
  assert.ok(points.every((p, i) => (i % 7 === 6 ? Math.abs(p.x - 12) < 1e-9 : p.x < 12)))
  assert.throws(
    () =>
      evaluate({
        ...scene,
        fibers: { pile: { ...recipe, supportPlane: { ...supportPlane, offsetMm: 0 } } },
      }),
    /root/,
  )
})
