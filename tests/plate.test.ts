import './isolated.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { exportCad } from '../src/cad.js'
import { auditMesh } from '../src/mesh.js'
import { rigidWasmFile } from '../src/portable/files.js'
import { compose, evaluate, openStudio, plateLayout } from '../src/sdk.js'

type Options = Omit<Parameters<typeof plateLayout>[0], 'kind'>
const grid: Options = {
  size: [60, 36, 6],
  bevel: 0.35,
  bores: [{ diameter: 6, pattern: { columns: 5, rows: 3, pitch: [10, 10] } }],
}
const disk: Options = { ...grid, round: true, size: [60, 60, 6] }
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))

function layout(options: Options) {
  const shape = { kind: 'plate' as const, ...options }
  const native = plateLayout(shape)
  assert.deepEqual(plateLayout(shape, wasm), native)
  return native
}

function assembly(options: Options) {
  const { plate, mat, light, scene } = compose('Plate')
  const name = plate(mat('steel', '#808080'), [0, 0, 3], options, [0, 0, 90])
  light([0, -60, 80], 40, 500)
  return { name, scene: scene([0, -90, 80], [0, 0, 3], 100) }
}

for (const [label, options] of Object.entries({ rectangle: grid, disk })) {
  test(label + ' grid has identical native and wasm profiles and beveled web', () => {
    const result = layout(options)
    assert.ok(result.passed)
    assert.equal(result.holeCount, 15)
    assert.equal(result.profile.polygon.length, options.round ? 24 : 4)
    assert.equal(result.profile.depth, 6)
    assert.equal(result.profile.bevel, 0.35)
    assert.equal(result.profile.holes.length, 15)
    result.profile.holes.forEach((ring, i) => {
      assert.equal(ring.length, 24)
      assert.deepEqual(ring[0], [-20 + (i % 5) * 10 + 3, -10 + Math.floor(i / 5) * 10])
    })
    const web = 10 - 6 - (2 * 0.35) / Math.cos(Math.PI / 24)
    assert.ok(Math.abs(result.webLowerBoundMm - web) < 1e-12)
    assert.deepEqual([result.hole, result.neighbor], [0, 1])
  })

  test(label + ' compose preserves a closed mesh with 15 through holes', () => {
    const { scene, name } = assembly(options)
    const { model } = evaluate(JSON.parse(JSON.stringify(scene)))
    assert.equal(scene.shapes![name].kind, 'plate')
    assert.deepEqual(scene.parts![name].dimensions, options.size)
    assert.deepEqual(scene.parts![name].rotation, [0, 0, 90])
    const audit = auditMesh(model.meshes[model.objects[name].mesh])
    assert.equal(audit.degenerate, 0)
    assert.deepEqual(audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
    // For a closed triangle mesh E = 3F/2, so V - E + F = V - F/2.
    assert.equal(audit.vertices - audit.triangles / 2, 2 - 2 * 15)
  })

  test(label + ' STEP retains planar bevels and both cap openings for each bore', async () => {
    const file = await exportCad(evaluate(assembly(options).scene), 1, 'step')
    assert.equal(file.solids, 1)
    assert.equal(file.surfaces, 0)
    assert.equal(file.triangles, 0)
    const counts = execFileSync(
      '../.venv/bin/python',
      [
        '-c',
        `
import json, sys
from OCP.STEPControl import STEPControl_Reader
from OCP.IFSelect import IFSelect_RetDone
from OCP.TopAbs import TopAbs_SOLID, TopAbs_FACE, TopAbs_WIRE
from OCP.TopExp import TopExp_Explorer
from OCP.BRepCheck import BRepCheck_Analyzer

def children(shape, kind):
    it = TopExp_Explorer(shape, kind)
    while it.More():
        yield it.Current()
        it.Next()

reader = STEPControl_Reader()
assert reader.ReadFile(sys.argv[1]) == IFSelect_RetDone
assert reader.TransferRoots()
solid, = children(reader.OneShape(), TopAbs_SOLID)
assert BRepCheck_Analyzer(solid).IsValid()
print(json.dumps([len(list(children(face, TopAbs_WIRE))) for face in children(solid, TopAbs_FACE)]))
`,
        file.path,
      ],
      { encoding: 'utf8' },
    )
    const wires: number[] = JSON.parse(counts)
    assert.deepEqual(
      wires.filter((n) => n !== 1),
      [16, 16],
    )
    assert.equal(wires.length, 2 + 3 * ((options.round ? 24 : 4) + 15 * 24))
  })
}

test('single bore and offset bolt circle expand counterclockwise in both runtimes', () => {
  const result = layout({
    ...disk,
    bores: [
      { diameter: 6 },
      { diameter: 4, at: [1, 2], pattern: { count: 4, pitchDiameter: 30, startDegrees: 90 } },
    ],
  })
  assert.ok(result.passed)
  assert.deepEqual(
    result.profile.holes.map((ring) => ring[0].map((v) => Math.round(v))),
    [
      [3, 0],
      [3, 17],
      [-12, 2],
      [3, -13],
      [18, 2],
    ],
  )
})

test('layout distinguishes insufficient material from invalid input', () => {
  const edge = layout({ ...disk, bores: [{ diameter: 6, at: [27, 0] }] })
  assert.equal(edge.passed, false)
  assert.equal(edge.neighbor, 'boundary')
  assert.ok(edge.webLowerBoundMm < 0)
  const touching = layout({ ...grid, bevel: 0, bores: [{ diameter: 6 }, { diameter: 6, at: [6, 0] }] })
  assert.equal(touching.passed, false)
  assert.equal(touching.webLowerBoundMm, 0)
  assert.equal(touching.neighbor, 1)
  assert.throws(() => layout({ ...grid, round: true }), /equal width/)
  assert.throws(() => layout({ ...grid, bevel: 3 }), /half the thickness/)
  assert.throws(() => layout({ ...grid, segments: 10 }), /multiple/)
  assert.throws(() => layout({ ...grid, segments: 72 }), /1024 vertices/)
  assert.throws(
    () =>
      layout({ ...grid, bores: [{ diameter: 1, pattern: { columns: 11, rows: 3, pitch: [2, 2] } }] }),
    /32 holes/,
  )
  const { scene, name } = assembly(grid)
  scene.parts![name].dimensions = [60, 36, 7]
  assert.throws(() => evaluate(scene), /dimensions must match/)
  assert.throws(() => evaluate(assembly({ ...grid, minWeb: 4 }).scene), /web lower bound/)
})

test('add_plate rejects thin webs, previews by default and saves one editable revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base, scene } = await studio.call('inspect', {})
  const request = {
    ...grid,
    base,
    name: 'grid',
    material: Object.keys(scene.materials)[0],
    label: 'Grid',
    position: [0, 0, 3] as [number, number, number],
  }
  const failed = await studio.call('add_plate', { ...request, minWeb: 3.3, preview: false })
  assert.deepEqual(failed, { ...layout({ ...grid, minWeb: 3.3 }), committed: false, revision: base })
  assert.equal(failed.passed, false)
  const preview = await studio.call('add_plate', request)
  assert.ok(preview.passed)
  assert.equal(preview.committed, false)
  assert.equal(preview.revision, base)
  const unchanged = await studio.call('inspect', {})
  assert.equal(unchanged.revision, base)
  assert.deepEqual(unchanged.scene, scene)
  const saved = await studio.call('add_plate', { ...request, preview: false })
  assert.deepEqual(saved, { ...preview, committed: true, revision: base + 1 })
  const current = await studio.call('inspect', {})
  assert.equal(current.revision, base + 1)
  const expected = assembly(grid)
  assert.deepEqual(current.scene.shapes!.grid, expected.scene.shapes![expected.name])
  assert.deepEqual(current.scene.parts!.grid.position, request.position)
  const { model } = evaluate(current.scene)
  assert.equal(preview.triangles, auditMesh(model.meshes[model.objects.grid.mesh]).triangles)
  await assert.rejects(studio.call('add_plate', { ...request, base: saved.revision }), /already used/)
})
