import { home } from './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { compose, groundAssembly, openStudio, evaluate } from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import { measureSupport } from '../src/support.js'
import example from '../examples/mesh.json' with { type: 'json' }

const box = { shape: 'box', material: 'clay', dimensions: [2, 2, 2], position: [0, 0, 0] }
const stage = {
  ...example,
  parts: {
    floor: { ...box, dimensions: [100, 100, 4], position: [0, 0, -2] },
    hinge: { ...box, position: [0, 0, 4], rotation: [0, 90, 0] },
    pad: { ...box, parent: 'hinge', position: [5, 0, 0] },
    handle: { ...box, position: [4, 0, 10] },
  },
  prefabs: {
    foot: { parts: { mount: box, rubber: { ...box, parent: 'mount', position: [0, 0, -2] } } },
  },
  instances: {
    side_a: { prefab: 'foot', position: [-5, 0, 1] },
    side_b: { prefab: 'foot', position: [5, 0, 2] },
  },
}

test('grounding preserves assembly offsets and local transforms across native and wasm', () => {
  const frame = evaluate(stage)
  const before = structuredClone(frame.scene)
  const args = { floor: 'floor' }
  const result = groundAssembly(frame, args)
  const wasm = groundAssembly(frame, args, new WebAssembly.Module(readFileSync(rigidWasmFile)))
  assert.deepEqual(result.report, wasm.report)
  assert.deepEqual(result.changes, wasm.changes)
  assert.deepEqual(frame.scene, before)
  assert.equal(result.report.before.state, 'embedded')
  assert.equal(result.report.deltaZ, 2)
  assert.equal(result.report.verified.embedded, 0)
  assert.deepEqual(
    result.report.verified.lowest.map((p) => p.name),
    ['pad', 'side_a_rubber'],
  )
  assert.deepEqual(result.frame.scene.parts!.pad, before.parts!.pad)
  assert.deepEqual(result.frame.scene.prefabs, before.prefabs)
  assert.deepEqual(result.frame.scene.parts!.floor, before.parts!.floor)
  for (const [name, obj] of Object.entries(frame.model.objects)) {
    const expected = [...obj.matrix]
    if (name !== 'floor') expected[14] += 2
    assert.deepEqual(result.frame.model.objects[name].matrix, expected)
  }
  const check = measureSupport(result.frame, {
    objects: ['pad', 'side_a_rubber'],
    planeZ: 0,
    tolerance: 0.001,
  })
  assert.ok(check.allSeated)
  assert.deepEqual(groundAssembly(result.frame, args).changes, {})
})
test('explicit roots leave other assemblies alone and finite floors reject overhang', () => {
  const frame = evaluate(stage)
  const result = groundAssembly(frame, { instances: ['side_b'], planeZ: 3 })
  assert.equal(result.report.objects, 2)
  assert.deepEqual(result.changes, { instances: { side_b: { position: [5, 0, 6] } } })
  assert.equal(groundAssembly(frame, { parts: ['handle'], planeZ: 1 }).report.deltaZ, -8)
  assert.throws(() => groundAssembly(frame, { floor: 'floor', parts: ['pad'] }), /root part/)
  assert.throws(() => groundAssembly(frame, { floor: 'floor', parts: ['floor'] }), /root part/)
  assert.throws(() => groundAssembly(frame, { floor: 'floor', planeZ: 0 }), /exactly one/)
  assert.throws(() => groundAssembly(frame, { floor: 'hinge' }), /unrotated/)
  assert.throws(() => groundAssembly(frame, { floor: 'handle' }), /beyond floor/)
  assert.throws(() => groundAssembly(frame, { instances: ['missing'], planeZ: 1 }), /Unknown instance/)
})
test('ground_assembly previews, commits once, and rejects stale writes', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Setup',
    scene: evaluate(stage).scene,
  })
  const args = { base, label: 'Seat', floor: 'floor' }
  const preview = await studio.call('ground_assembly', { ...args, preview: true })
  assert.equal(preview.applied, false)
  assert.equal((await studio.call('inspect', {})).revision, base)
  const actual = await studio.call('ground_assembly', args)
  assert.equal(actual.applied, true)
  assert.deepEqual(actual.verified, preview.verified)
  assert.equal(actual.revision, base + 1)
  const repeat = await studio.call('ground_assembly', { ...args, base: actual.revision })
  assert.equal(repeat.revision, actual.revision)
  assert.equal(repeat.applied, false)
  await assert.rejects(studio.call('ground_assembly', args), /conflict/)
})
test(
  'Compose saves the verified pose without changing builder coordinates',
  { skip: !process.env.TEST_RENDER },
  async () => {
    const { save, add, mat, scene, light } = compose('Stand')
    const material = mat('clay', '#c79860')
    const floor = add('box', material, [0, 0, -1], [20, 20, 2])
    const block = add('box', material, [0, 0, 3], [2, 2, 2])
    light([0, -4, 5], 3, 100)
    const camera = [[0, -6, 4], [0, 0, 1], 6] as [
      [number, number, number],
      [number, number, number],
      number,
    ]
    const result = await save(
      ...camera,
      {
        ground: { floor },
        product: { exclude: [floor], heightMm: 200 },
        samples: 1,
        width: 64,
        height: 64,
        backend: 'cpu',
      },
      home,
    )
    assert.equal(result.ground?.deltaZ, -2)
    assert.equal(result.product?.scale, 100)
    assert.ok(readFileSync(join(home, 'product.glb')).length > 0)
    assert.equal(JSON.parse(readFileSync(join(home, 'scene.json'), 'utf8')).parts[block].position[2], 1)
    assert.equal(scene(...camera).parts![block].position[2], 3)
  },
)

test('grounded load uses all contact patches, even after the 16 displayed witnesses', () => {
  const parts = Object.fromEntries(
    Array.from({ length: 17 }, (_, i) => ['pad' + i, { ...box, position: [3 * i, 0, 5] }]),
  )
  const frame = evaluate({ ...example, parts })
  const args = { planeZ: 0, loadXY: [48, 0] as [number, number] }
  const result = groundAssembly(frame, args)
  const { verified, footprint } = result.report
  assert.equal(verified.lowest.length, 16)
  assert.equal(verified.lowestCount, 17)
  assert.equal(footprint?.areaMm2, 100)
  assert.equal(footprint?.marginMm, 1)
  assert.equal(footprint?.vertices, 4)
  assert.deepEqual(
    groundAssembly(frame, args, new WebAssembly.Module(readFileSync(rigidWasmFile))).report,
    result.report,
  )
  assert.equal(
    groundAssembly(result.frame, { planeZ: 0, loadXY: [50, 0] }).report.footprint?.marginMm,
    -1,
  )
  assert.ok(!('footprint' in groundAssembly(frame, { planeZ: 0 }).report))
})
