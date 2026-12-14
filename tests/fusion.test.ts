import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import {
  editableFusion,
  fuseParts,
  motionFrames,
  evaluate,
  openStudio,
  type Geometry,
} from '../src/sdk.js'
import { surfaceGap } from '../src/surface-gap.js'
import { patch, compileFusion } from '../src/scene.js'
import gesture from '../examples/gesture.json' with { type: 'json' }
import mesh from '../examples/mesh.json' with { type: 'json' }

const cube = { shape: 'box', material: 'clay', dimensions: [4, 4, 4], position: [0, 0, 0] }
const fixture = { ...mesh, parts: { a: cube, b: { ...cube, position: [2, 0, 0] } } }
const args = { parts: ['a', 'b'], name: 'joined', smooth: 0, resolution: 48 }
function volume({ positions, indices }: Geometry) {
  const at = (i: number) => new Vector3().fromArray(positions, 3 * indices[i])
  let total = 0
  for (let i = 0; i < indices.length; i += 3) total += at(i).dot(at(i + 1).cross(at(i + 2))) / 6
  return total
}

test('fusion welds primitive seams, removes internal faces and preserves world volume', () => {
  const r = fuseParts(evaluate(fixture), args)
  assert.equal(r.components, 1)
  assert.deepEqual(r.audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  assert.ok(Math.abs(volume(r.changes.assets.joined) - 96) < 1)
  r.part.dimensions.forEach((v, i) => assert.ok(Math.abs(v - [6, 4, 4][i]) < 0.01))
  assert.ok(Math.abs(r.part.position[0] - 1) < 0.01)
  const nested = fuseParts(
    evaluate({ ...fixture, parts: { a: cube, b: { ...cube, shape: 'sphere', dimensions: [2, 2, 2] } } }),
    args,
  )
  assert.equal(nested.components, 1)
  assert.ok(Math.abs(volume(nested.changes.assets.joined) - 64) < 1)
})

test('fusion tracks separate shells and rotated child placements', () => {
  const scene = {
    ...fixture,
    parts: { a: { ...cube, rotation: [0, 0, 90] }, b: { ...cube, parent: 'a', position: [8, 0, 0] } },
  }
  const r = fuseParts(evaluate(scene), args)
  assert.equal(r.components, 2)
  assert.ok(Math.abs(r.part.position[1] - 4) < 0.01)
  assert.ok(Math.abs(r.part.dimensions[1] - 12) < 0.01)
  assert.throws(() => fuseParts(evaluate(scene), { ...args, parts: ['a', 'missing'] }), /child/)
})

test('fusion rejects open sheets, name collisions, mixed materials and excessive grids', () => {
  const sheet = { positions: [0, 0, 0, 1, 0, 0, 1, 1, 0], indices: [0, 1, 2] }
  const open = evaluate({
    ...fixture,
    assets: { sheet },
    parts: { a: cube, b: { ...cube, shape: 'mesh', asset: 'sheet' } },
  })
  assert.throws(() => fuseParts(open, args), /closed/)
  const frame = evaluate(fixture)
  for (const name of ['a', 'wedge']) assert.throws(() => fuseParts(frame, { ...args, name }), /unused/)
  assert.throws(() => fuseParts(frame, { ...args, parts: ['a', 'a'] }), /Duplicate/)
  assert.throws(() => fuseParts(frame, { ...args, smooth: 1.5, resolution: 160 }), /grid/)
  const mixed = evaluate({ ...fixture, parts: { a: cube, b: { ...cube, material: 'slate' } } })
  assert.throws(() => fuseParts(mixed, args), /material/)
  assert.equal(fuseParts(mixed, { ...args, material: 'clay' }).part.material, 'clay')
})

test('six curved sweeps fuse into one continuous asset, with revision conflicts and restore', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Parts',
    scene: JSON.parse(JSON.stringify(gesture)),
  })
  const request = {
    base,
    label: 'Fuse',
    name: 'glove',
    parts: ['hand', 'thumb', 'index', 'middle', 'ring', 'little'],
    smooth: 2.8,
    resolution: 104,
  }
  const report = await studio.call('fuse_parts', request)
  assert.equal(report.components, 1)
  assert.equal(report.audit.normals?.opposingTriangles, 0)
  assert.equal(report.audit.degenerate, 0)
  const { scene } = await studio.call('inspect', {})
  assert.equal(scene.parts?.hand, undefined)
  assert.equal(scene.parts?.glove.material, 'ivory')
  assert.ok(scene.parts?.pedestal)
  assert.ok(scene.assets?.glove)
  await assert.rejects(studio.call('fuse_parts', { ...request, resolution: 32 }), /conflict/)
  const restored = await studio.call('restore', {
    base: report.revision,
    revision: base,
    label: 'Restore',
  })
  assert.deepEqual(restored.scene, evaluate(gesture).scene)
})

test('rotated solids and indexed imports retain outward shading across tight joins', () => {
  const kinds = ['box', 'sphere', 'cone', 'cylinder', 'mesh']
  for (let i = 0; i < 60; i++) {
    const part = {
      ...cube,
      shape: kinds[i % 5],
      asset: 'wedge',
      dimensions: [2, 3, 4],
      rotation: [i * 13, i * 2, i * 11],
    }
    const frame = evaluate({ ...mesh, parts: { a: part, b: { ...part, position: [0.5, 0.5, 0.5] } } })
    const r = fuseParts(frame, { ...args, smooth: 0.25, resolution: 32 })
    assert.equal(r.audit.normals?.opposingTriangles, 0)
    assert.equal(r.components, 1)
  }
})

test('subtract cuts a through slot across grid boundaries on all three axes', () => {
  for (let axis = 0; axis < 3; axis++) {
    const dimensions = [40, 40, 40]
    dimensions[axis] = 1
    const frame = evaluate({
      ...fixture,
      parts: { a: cube, b: { ...cube, material: 'slate', dimensions } },
    })
    const r = fuseParts(frame, { ...args, parts: ['a'], subtract: { parts: ['b'], clearance: 0.25 } })
    assert.equal(r.components, 2)
    assert.ok(r.removedSamples! > 0)
    assert.equal(r.part.material, 'clay')
    assert.ok(!Object.hasOwn(r.changes.parts, 'b'))
    assert.ok(Math.abs(volume(r.changes.assets.joined) - 40) < 0.5)
    assert.deepEqual(r.audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
    assert.equal(r.audit.degenerate, 0)
  }
})
test('a fully enclosed cutter produces inward faces and the expected net volume', () => {
  const frame = evaluate({
    ...fixture,
    parts: { a: cube, b: { ...cube, dimensions: [2, 2, 2], rotation: [0, 0, 32] } },
  })
  const r = fuseParts(frame, { ...args, parts: ['a'], subtract: { parts: ['b'] } })
  assert.equal(r.components, 2)
  assert.ok(Math.abs(volume(r.changes.assets.joined) - 56) < 0.5)
  assert.equal(r.audit.normals?.opposingTriangles, 0)
})
test('two overlapping cutters preserve independent placements, failures preserve history', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = evaluate({
    ...fixture,
    parts: {
      a: cube,
      b: { ...cube, dimensions: [2, 12, 1] },
      c: { ...cube, dimensions: [1, 12, 2] },
      far: { ...cube, position: [20, 20, 20] },
      cover: { ...cube, dimensions: [20, 20, 20] },
    },
  }).scene
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', { select: [] })).revision,
    scene,
    label: 'Die',
  })
  const request = { ...args, base, label: 'Cut', parts: ['a'] }
  for (const parts of [['a'], ['b', 'b'], ['cover'], ['far'], ['missing']]) {
    await assert.rejects(studio.call('fuse_parts', { ...request, subtract: { parts } }))
  }
  await assert.rejects(studio.call('fuse_parts', request))
  await assert.rejects(
    studio.call('fuse_parts', { ...request, subtract: { parts: ['b'], clearance: -1 } }),
  )
  const result = await studio.call('fuse_parts', { ...request, subtract: { parts: ['b', 'c'] } })
  assert.equal(result.revision, base + 1)
  const saved = (await studio.call('inspect', {})).scene
  assert.equal(saved.parts?.a, undefined)
  for (const name of ['b', 'c']) assert.deepEqual(saved.parts![name], scene.parts![name])
  assert.ok(Math.abs(volume(saved.assets!.joined) - 52) < 0.5)
})

test('editable fusion captures parent transforms, shares geometry and survives animation', async () => {
  const frame = evaluate({
    ...fixture,
    parts: {
      ...fixture.parts,
      parent: { ...cube, position: [3, 4, 5], rotation: [0, 0, 32] },
      a: { ...cube, parent: 'parent' },
      b: { ...fixture.parts.b, parent: 'parent' },
    },
  })
  const recipe = editableFusion(frame, args)
  const live = evaluate(patch(frame.scene, recipe.changes))
  const baked = evaluate(patch(frame.scene, fuseParts(frame, args).changes))
  assert.deepEqual(live.model, baked.model)
  assert.deepEqual(evaluate(JSON.parse(JSON.stringify(live.scene))).model, baked.model)
  assert.equal(live.scene.assets?.joined, undefined)
  const moving = evaluate({
    ...live.scene,
    parts: { ...live.scene.parts, second: { ...recipe.part, position: [0, 0, 0] } },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.second.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 6] },
          ],
        },
      ],
    },
  })
  assert.equal(moving.model.objects.second.mesh, moving.model.objects.joined.mesh)
  for await (const sample of motionFrames(moving.scene, [0.5])) {
    assert.equal(sample.model.objects.second.matrix[14], 3)
    assert.deepEqual(sample.model.objects.joined, live.model.objects.joined)
  }
  const changed = structuredClone(live.scene)
  changed.fusions!.joined.inputs.parent.rotation = [0, 0, 0]
  assert.notDeepEqual(evaluate(changed).model.meshes, live.model.meshes)
})
test('fusion cache isolates mutations and invalidates shared input geometry and settings', () => {
  const source = evaluate({
    ...fixture,
    parts: { a: { ...cube, shape: 'mesh', asset: 'wedge' }, b: fixture.parts.b },
  })
  const scene = patch(source.scene, editableFusion(source, { ...args, resolution: 32 }).changes)
  const baseline = compileFusion(scene, 'joined')
  const copy = compileFusion(scene, 'joined')
  copy.positions.fill(0)
  copy.indices.fill(0)
  copy.normals?.fill(0)
  assert.deepEqual(compileFusion(scene, 'joined'), baseline)
  const edited = structuredClone(scene)
  edited.assets!.wedge.positions[0] = 0.5
  assert.notDeepEqual(compileFusion(edited, 'joined').positions, baseline.positions)
  assert.notEqual(
    compileFusion(patch(scene, { fusions: { joined: { resolution: 48 } } }), 'joined').positions.length,
    baseline.positions.length,
  )
  const nested = structuredClone(scene)
  nested.fusions!.joined.inputs.a.asset = 'joined'
  assert.throws(() => evaluate(nested), /Missing mesh asset/)
  assert.throws(
    () => evaluate({ ...scene, assets: { ...scene.assets, joined: baseline } }),
    /Duplicate mesh asset/,
  )
})
test('agents edit, bake and restore a cutter recipe without changing previous revisions', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', { select: [] })).revision,
    scene: evaluate(fixture).scene,
    label: 'Parts',
    select: [],
  })
  const recipe = await studio.call('fuse_parts', {
    base,
    label: 'Recess',
    ...args,
    parts: ['a'],
    subtract: { parts: ['b'], clearance: 0.1 },
    smooth: 0.2,
    editable: true,
  })
  const old = (await studio.call('inspect', { revision: recipe.revision })).scene
  assert.equal(old.assets?.joined, undefined)
  assert.ok(old.parts!.b)
  const edited = await studio.call('edit', {
    base: recipe.revision,
    label: 'Clearance',
    changes: { fusions: { joined: { subtract: { parts: ['b'], clearance: 0.3 } } } },
  })
  const gap = (s: typeof old) => surfaceGap(evaluate(s).model, 'joined', 'b').distance
  assert.ok(Math.abs(gap(old) - 0.1) < 0.001)
  assert.ok(Math.abs(gap(edited.scene) - 0.3) < 0.001)
  const settings = edited.scene.fusions!.joined
  assert.equal(settings.resolution, 48)
  assert.equal(settings.smooth, 0.2)
  assert.equal(edited.scene.parts!.joined.dimensions[0], old.parts!.joined.dimensions[0])
  assert.notDeepEqual(
    compileFusion(edited.scene, 'joined').positions,
    compileFusion(old, 'joined').positions,
  )
  await assert.rejects(
    studio.call('bake_fusion', { name: 'joined', base: recipe.revision, label: 'Stale' }),
    /conflict/,
  )
  await assert.rejects(
    studio.call('edit', {
      base: edited.revision,
      label: 'Break',
      changes: { fusions: { joined: null } },
    }),
    /Missing mesh asset/,
  )
  const baked = await studio.call('bake_fusion', {
    base: edited.revision,
    name: 'joined',
    label: 'Bake',
  })
  const scene = (await studio.call('inspect', {})).scene
  assert.equal(scene.fusions?.joined, undefined)
  assert.equal(scene.assets!.joined.indices.length, 3 * baked.triangles)
  assert.deepEqual(evaluate(scene).model, evaluate(edited.scene).model)
  const restored = await studio.call('restore', {
    base: baked.revision,
    revision: recipe.revision,
    label: 'Restore',
  })
  assert.deepEqual(restored.scene, old)
})
