import './isolated.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'
import allegra from '../examples/allegra.json' with { type: 'json' }
import terrain from '../examples/terrain.json' with { type: 'json' }
import assembly from '../examples/assembly.json' with { type: 'json' }
import wedges from '../examples/mesh.json' with { type: 'json' }
import form from '../examples/form.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { inventory } from '../src/inspect.js'
import type { Frame } from '../src/types.js'

import { exportCad } from '../src/cad.js'
function bounds(frame: Frame, material?: string) {
  const { objects } = inventory(frame.model, 0, Infinity, material)
  return ['min', 'max'].flatMap((key) =>
    [0, 1, 2].map((i) => {
      const values = objects.map((o) => (key === 'min' ? o.bounds.min[i] : o.bounds.max[i]))
      return key === 'min' ? Math.min(...values) : Math.max(...values)
    }),
  )
}

function close(actual: number[], expected: number[]) {
  assert.equal(actual.length, 6)
  actual.forEach((value, i) =>
    assert.ok(Math.abs(value - expected[i]) < 1e-5, JSON.stringify({ actual, expected })),
  )
}

function readStep(path: string) {
  const stdout = execFileSync(
    '../.venv/bin/python',
    [
      '-c',
      `
import json, sys
from OCP.STEPControl import STEPControl_Reader
from OCP.IFSelect import IFSelect_RetDone
from OCP.TopAbs import TopAbs_SOLID, TopAbs_FACE
from OCP.TopExp import TopExp_Explorer
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.Bnd import Bnd_Box
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
reader=STEPControl_Reader()
assert reader.ReadFile(sys.argv[1]) == IFSelect_RetDone
assert reader.TransferRoots()
shape=reader.OneShape()
volume=GProp_GProps()
def count(kind):
    explorer=TopExp_Explorer(shape,kind)
    n=0
    while explorer.More():
        if kind == TopAbs_SOLID:
            assert BRepCheck_Analyzer(explorer.Current()).IsValid()
            props=GProp_GProps()
            BRepGProp.VolumeProperties_s(explorer.Current(),props)
            volume.Add(props)
        n+=1
        explorer.Next()
    return n
box=Bnd_Box()
BRepBndLib.AddOptimal_s(shape,box,False,False)
print(json.dumps(dict(bounds=box.CornerMin().Coord()+box.CornerMax().Coord(),
                      solids=count(TopAbs_SOLID),faces=count(TopAbs_FACE),volume=volume.Mass())),flush=True)
`,
      path,
    ],
    { encoding: 'utf8' },
  )
  return JSON.parse(
    stdout
      .trim()
      .split('\n')
      .find((line) => line.startsWith('{'))!,
  )
}

test('STEP round trips analytic solids in mm', async () => {
  for (const scene of [
    form,
    {
      ...assembly,
      parts: {
        ...assembly.parts,
        block: {
          shape: 'box',
          position: [10, 0, 0],
          dimensions: [2, 4, 1],
          rotation: [0, 0, 90],
          material: 'shell',
        },
      },
    },
  ]) {
    const frame = evaluate(scene)
    const file = await exportCad(frame, 7, 'step')
    const imported = readStep(file.path)
    assert.equal(imported.solids, Object.keys(frame.model.objects).length)
    assert.equal(file.solids, imported.solids)
    assert.equal(file.triangles, 0)
    close(imported.bounds, bounds(frame))
  }
})

test('STEP preserves through holes and beveled rims as planar solid faces', async () => {
  for (const bevel of [0, 0.5]) {
    const frame = evaluate({
      ...assembly,
      shapes: {
        plate: {
          kind: 'extrude',
          polygon: [
            [0, 0],
            [12, 0],
            [12, 8],
            [0, 8],
          ],
          holes: [
            [
              [2, 3],
              [4, 3],
              [4, 5],
              [2, 5],
            ],
            [
              [8, 3],
              [8, 5],
              [10, 5],
              [10, 3],
            ],
          ],
          depth: 4,
          bevel,
          creaseAngle: 15,
        },
      },
      parts: {
        plate: {
          shape: 'procedural',
          asset: 'plate',
          material: 'shell',
          dimensions: [18, 8, 4],
          position: [7, -2, 5],
          rotation: [23, 45, 17],
        },
      },
    })
    const file = await exportCad(frame, 9, 'step')
    assert.equal(file.solids, 1)
    assert.equal(file.surfaces, 0)
    assert.equal(file.triangles, 0)
    const imported = readStep(file.path)
    assert.equal(imported.solids, 1)
    assert.equal(imported.faces, 2 + 12 * (bevel ? 3 : 1))
    close(imported.bounds, bounds(frame))
    // At inset t the area is (12-2t)(8-2t) - 2(2+2t)^2.
    // Integrate both bevels and apply the part's 1.5x stretch along X.
    const expected = 1.5 * (88 * 4 - 56 * bevel ** 2 - (8 / 3) * bevel ** 3)
    assert.ok(Math.abs(imported.volume - expected) < 1e-6, String(imported.volume))
  }
})

test('STEP terrain retains the volume under both cell diagonals after shading splits', async () => {
  // Each triangle covers 1200 mm². Its mean height is the average of
  // the three vertex heights. The two triangles here have equal means.
  for (const [diagonal, mean] of [
    ['rising', 7],
    ['falling', 5],
  ] as const) {
    const frame = evaluate({
      ...terrain,
      shapes: {
        basin: {
          kind: 'heightfield',
          heights: [
            [0.75, 0.25],
            [0.25, 0.75],
          ],
          diagonal,
          creaseAngle: 0,
        },
      },
    })
    const file = await exportCad(frame, 9, 'step', 'stone')
    assert.equal(file.solids, 1)
    assert.equal(file.surfaces, 0)
    const imported = readStep(file.path)
    assert.equal(imported.solids, 1)
    close(imported.bounds, bounds(frame, 'stone'))
    assert.ok(Math.abs(imported.volume - 2400 * mean) < 1e-6, String(imported.volume))
  }
})

test('STEP preserves mixed solids and open mesh surfaces', async () => {
  const frame = evaluate(assembly)
  frame.model.meshes.sheet = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }
  frame.model.objects.sheet = {
    mesh: 'sheet',
    material: 'shell',
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 15, 0, 0, 1],
  }
  const file = await exportCad(frame, 8, 'step')
  const imported = readStep(file.path)
  assert.equal(imported.solids, 5)
  assert.equal(file.surfaces, 1)
  close(imported.bounds, bounds(frame))
})

test('STEP shares rotated mesh instances and facets elliptical cylinders', async () => {
  const frame = evaluate({
    ...wedges,
    parts: {
      ...wedges.parts,
      back: { ...wedges.parts.back, dimensions: wedges.parts.front.dimensions, rotation: [90, 0, 0] },
      oval: { shape: 'cylinder', material: 'slate', position: [20, 0, 0], dimensions: [4, 2, 3] },
    },
  })
  const file = await exportCad(frame, 3, 'step')
  const imported = readStep(file.path)
  assert.equal(file.surfaces, 3)
  assert.equal(imported.solids, 0)
  assert.equal(imported.faces, 16 + 256)
  assert.equal(readFileSync(file.path, 'utf8').match(/=REPRESENTATION_MAP/g)?.length, 2)
  close(imported.bounds, bounds(frame))
})

test('Allegra STEP shared instances round trip', { skip: !process.env.TEST_CAD_RING }, async () => {
  const frame = evaluate(allegra)
  for (const material of [undefined, 'metal']) {
    const file = await exportCad(frame, 4, 'step', material)
    const imported = readStep(file.path)
    assert.equal(imported.solids, 0)
    const objects = inventory(frame.model, 0, Infinity, material).objects
    assert.equal(
      imported.faces,
      objects.reduce((sum, o) => sum + o.triangles, 0),
    )
    close(imported.bounds, bounds(frame, material))
  }
})

test('binary STL filters by material and keeps exports separate', async () => {
  const frame = evaluate(allegra)
  await assert.rejects(exportCad(frame, 1, 'stl', 'missing'), /No objects/)
  const paths = new Set<string>()
  for (const material of [undefined, 'metal']) {
    const file = await exportCad(frame, 1, 'stl', material)
    paths.add(file.path)
    const bytes = readFileSync(file.path)
    const count = inventory(frame.model, 0, Infinity, material).objects.reduce(
      (sum, o) => sum + o.triangles,
      0,
    )
    assert.equal(bytes.readUInt32LE(80), count)
    assert.equal(bytes.length, 84 + 50 * count)
    const geometry = new STLLoader().parse(Uint8Array.from(bytes).buffer)
    geometry.computeBoundingBox()
    const box = geometry.boundingBox!
    close([...box.min.toArray(), ...box.max.toArray()], bounds(frame, material))
  }
  assert.equal(paths.size, 2)
})

for (const rounded of [false, true])
  test(
    'STEP joins a complete material sweep and leaves a selected band open ' +
      (rounded ? 'rounded' : 'flat'),
    async () => {
      const { compose } = await import('../src/compose.js')
      const { mat, bandedTube, scene } = compose('Sleeve')
      const [a, b] = [mat('blue', '#1255ee'), mat('red', '#ee3211')]
      bandedTube(
        [a, b],
        [
          [0, 0, 0],
          [0, 0, 2],
          [0, 0, 4],
        ],
        0.5,
        rounded ? ['round', 'flat'] : undefined,
      )
      const frame = evaluate(scene([4, -9, 5], [0, 0, 2], 6))
      const file = await exportCad(frame, 1, 'step')
      assert.equal(file.solids, 1)
      const imported = readStep(file.path)
      assert.equal(imported.solids, 1)
      close(imported.bounds, bounds(frame))
      const sleeve = await exportCad(frame, 1, 'step', a)
      assert.equal(sleeve.solids, 0)
      assert.equal(sleeve.surfaces, 1)
    },
  )

test('STEP loft preserves a tapered solid and split cap normals', async () => {
  const profile = [
    [-2, -2],
    [2, -2],
    [2, 2],
    [-2, 2],
  ]
  const frame = evaluate({
    ...terrain,
    shapes: {
      basin: {
        kind: 'loft',
        steps: 2,
        rounding: 1,
        creaseAngle: 30,
        sections: [
          { z: 0, profile },
          { z: 1, profile: profile.map((p) => p.map((x) => x / 2)) },
        ],
      },
    },
  })
  const file = await exportCad(frame, 9, 'step', 'stone')
  const imported = readStep(file.path)
  assert.equal(imported.solids, 1)
  const expected = bounds(frame, 'stone')
  close(imported.bounds, expected)
  const box = expected.slice(3).reduce((v, max, i) => v * (max - expected[i]), 1)
  assert.ok(Math.abs(imported.volume - (box * 7) / 12) < 1e-5)
})
