// From studio: node --import tsx tools/native-detail-parity.mjs
// Set TEST_NATIVE=native-agent/target/debug/agentic3d to use a debug build.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Box3, Vector3 } from 'three'
import { run } from '../benchmarks/native-cli.mjs'
import { rigidWasmFile } from '../src/portable/files.ts'
import { productSelection } from '../src/product.ts'
import { compose, evaluate, glb } from '../src/sdk.ts'
import { loadGlb } from './load-verified-glb.mjs'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const c = compose('Grid detail')
const finish = c.mat('trim', '#fedcba')
const anchor = c.add('box', finish, [0, 0, 0], [2, 2, 20])
const path = Array.from({ length: 32 }, (_, i) => {
  const angle = (i * Math.PI) / 16
  return [5 * Math.cos(angle), 5 * Math.sin(angle), 0]
})
const loop = c.tube(finish, [...path, path[0]], 1)
const line = Array.from({ length: 49 }, (_, i) => [i, 8, 0])
const tube = c.tube(finish, line, 0.5, ['round', 'flat'])
const accent = c.mat('stripe', '#015b6e')
const bands = c.bandedTube(
  line.slice(1).map((_, i) => (i >= 16 && i < 32 ? accent : finish)),
  line,
  0.5,
  ['round', 'round'],
)
const loopBands = c.bandedTube(
  path.map((_, i) => (i < 16 ? finish : accent)),
  [...path, path[0]],
  1,
)
const spatial = c.tube(
  finish,
  [
    [0, 0, 0],
    [10, 0, 0],
    [10, 10, 4],
    [0, 7, 0],
    [0, 0, 0],
  ],
  0.4,
)
const tapered = c.add(
  {
    kind: 'sweep',
    path: [
      [0, 0, 0],
      [0, 0, 20],
      [5, 0, 26],
    ],
    radius: [
      [1, 2],
      [1, 3],
      [2, 2],
    ],
    caps: ['round', 'flat'],
    segments: 17,
  },
  finish,
  [0, 0, 0],
  [5, 6, 12],
)
c.light([0, 0, 40], 4, 500)
const scene = c.scene([0, -40, 10], [0, 0, 0], 30)

const ring = scene.parts[loop]
scene.parts.copy = { ...ring, position: [-15, 0, 0] }
scene.parts.large = {
  ...ring,
  position: [80, 0, 0],
  dimensions: ring.dimensions.map((v, i) => (i === 2 ? v : 10 * v)),
}
const source = JSON.stringify(scene)
const frame = evaluate(JSON.parse(source))
const cases = [
  ['shared loop', { include: [anchor, loop, 'copy'], heightMm: 40, maxDeviationMm: 0.3 }, [loop]],
  ['scaled tolerance', { include: [anchor, loop], heightMm: 400, maxDeviationMm: 0.3 }, []],
  ['height lock', { include: [loop], maxDeviationMm: 0.15 }, []],
  ['large instance', { include: [anchor, loop, 'large'], maxDeviationMm: 0.15 }, []],
  ['open caps', { include: [anchor, tube], maxDeviationMm: 0.001 }, [tube]],
  ['spatial loop and elliptic cap', { include: [spatial, tapered], maxDeviationMm: 1e-8 }, []],
  ['round bands', { include: [anchor, ...bands], maxDeviationMm: 0.001 }, bands],
  ['closed seam', { include: loopBands, maxDeviationMm: 0.001 }, []],
  [
    'mixed',
    { exclude: ['large', spatial, tapered, ...bands, ...loopBands], maxDeviationMm: 0.15 },
    [loop, tube],
  ],
]

function near(actual, expected, tolerance, label) {
  assert.ok(Number.isFinite(actual), label + ' expected a finite number')
  assert.ok(Math.abs(actual - expected) <= tolerance, label + ': ' + actual + ' vs ' + expected)
}

async function geometry(asset, report, label) {
  const { scene } = await loadGlb(asset)
  scene.updateMatrixWorld(true)
  const meshes = new Map()
  let triangles = 0
  scene.traverse((node) => {
    if (!node.isMesh) return
    assert.ok(!meshes.has(node.name), label + ' duplicate ' + node.name)
    meshes.set(node.name, node)
    triangles += node.geometry.index.count / 3
  })
  assert.equal(triangles, report.detail.triangles, label + ' triangles')
  const bounds = new Box3().setFromObject(scene, true)
  near(
    (bounds.max.y - bounds.min.y) * 1000,
    report.heightMm ?? report.sourceHeightMm,
    1e-4,
    label + ' height mm',
  )
  return meshes
}

function compare(actual, expected, label) {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), label + ' instances')
  for (const [id, ref] of expected) {
    const mesh = actual.get(id)
    const at = label + ' ' + id
    assert.deepEqual([...mesh.geometry.index.array], [...ref.geometry.index.array], at + ' indices')
    for (const key of ['position', 'normal']) {
      const a = mesh.geometry.getAttribute(key)
      const b = ref.geometry.getAttribute(key)
      assert.equal(a.count, b.count, at + ' ' + key)
      const x = new Vector3(),
        y = new Vector3()
      for (let i = 0; i < a.count; i++) {
        x.fromBufferAttribute(a, i)
        y.fromBufferAttribute(b, i)
        if (key === 'position') {
          x.applyMatrix4(mesh.matrixWorld).multiplyScalar(1000)
          y.applyMatrix4(ref.matrixWorld).multiplyScalar(1000)
        }
        near(x.distanceTo(y), 0, key === 'position' ? 1e-4 : 1e-6, at + ' ' + key + ' ' + i)
      }
    }
  }
}

const home = mkdtempSync(join(tmpdir(), 'native-detail-'))
const cli = (tool, args) => run(home, tool, args, process.env.TEST_NATIVE || undefined)
try {
  const { revision } = cli('replace', { base: 1, label: scene.name, scene, select: [] })
  for (const [name, product, reduced] of cases) {
    const selection = productSelection(frame.model, product)
    assert.deepEqual(productSelection(frame.model, product, wasm), selection, name + ' WASM')
    assert.deepEqual(
      new Set(selection.reduced.keys()),
      new Set(reduced.map((id) => frame.model.objects[id].mesh)),
      name,
    )
    const { report } = selection
    const asset = join(home, 'sdk.glb')
    writeFileSync(asset, await glb(frame, { product }))
    const expected = await geometry(asset, report, name + ' SDK')
    for (const [tool, args] of [
      ['export_glb', { revision, product }],
      ['compile_glb', { source, shot: false, product }],
    ]) {
      const label = name + ' ' + tool
      const receipt = cli(tool, args)
      const detail = receipt.product?.detail
      assert.ok(detail, label + ' missing product.detail')
      for (const key of ['sourceTriangles', 'triangles', 'reducedMeshes'])
        assert.equal(detail[key], report.detail[key], label + ' ' + key)
      near(detail.worstDeviationMm, report.detail.worstDeviationMm, 1e-7, label + ' worstDeviationMm')
      assert.ok(detail.worstDeviationMm >= 0 && detail.worstDeviationMm <= product.maxDeviationMm, label)
      compare(await geometry(receipt.asset, report, label), expected, label)
    }
    console.log(name, report.detail)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
