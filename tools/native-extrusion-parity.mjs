// From studio: node --import tsx tools/native-extrusion-parity.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PNG } from 'pngjs'
import { Box3, Matrix3, Ray, Vector3 } from 'three'
import { cornerFans, topology } from '../src/mesh.ts'
import { evaluate, glb } from '../src/sdk.ts'
import { loadGlb } from './load-verified-glb.mjs'

const openwork = JSON.parse(readFileSync('examples/openwork.json'))
const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
function cli(home, tool, args) {
  return JSON.parse(
    execFileSync(bin, [tool, '-'], {
      input: JSON.stringify(args),
      env: { ...process.env, AGENTIC3D_HOME: home, PATH: '' },
    }),
  )
}

const polygon = [
  [0, 0],
  [16, 0],
  [16, 10],
  [10, 10],
  [10, 6],
  [6, 6],
  [6, 10],
  [0, 10],
]
const holes = [
  [
    [1, 1],
    [4, 1],
    [4, 4],
    [1, 4],
  ],
  [
    [11, 3],
    [13, 1.5],
    [15, 3],
    [13, 5],
  ],
  [
    [2, 6],
    [5, 7],
    [2, 9],
  ],
]
function plate(name, reverse, bevel, creaseAngle) {
  const [outline, ...cuts] = [polygon, ...holes].map((ring, i) =>
    reverse.includes(i) ? ring.slice().reverse() : ring,
  )
  return {
    ...openwork,
    name,
    shapes: { plate: { kind: 'extrude', polygon: outline, holes: cuts, depth: 3, bevel, creaseAngle } },
    parts: {
      plate: {
        shape: 'procedural',
        asset: 'plate',
        dimensions: [16, 10, 3],
        position: [3, -2, 2],
        material: 'gold',
      },
    },
  }
}

function checkSolid(shape, points, indices, normals, bounds, label) {
  // All fixtures are unrotated. Undo instance sizing for the source-space crease
  // test. In glTF the project's XY plane is X,-Z and depth runs along +Y.
  const xs = shape.polygon.map((p) => p[0]),
    ys = shape.polygon.map((p) => p[1])
  const extent = new Vector3(
    Math.max(...xs) - Math.min(...xs),
    shape.depth,
    Math.max(...ys) - Math.min(...ys),
  )
  const scale = bounds.getSize(new Vector3()).divide(extent)
  const positions = points.flatMap((p) => p.clone().sub(bounds.min).divide(scale).toArray())
  const data = topology({ positions, indices })
  assert.equal(data.degenerate, 0, label + ' degenerate faces')
  const adjacent = Array.from(points, () => [])
  for (const { uses, first, second } of data.edges.values()) {
    assert.equal(uses, 2, label + ' edge incidence')
    const a = indices[first],
      b = indices[second]
    assert.notEqual(a, b, label + ' inconsistent winding')
    adjacent[a].push(b)
    adjacent[b].push(a)
  }
  const reached = new Set([0])
  for (const a of reached) for (const b of adjacent[a]) reached.add(b)
  assert.equal(reached.size, points.length, label + ' disconnected shell')
  const fans = cornerFans(indices, data, 180)
  assert.equal(new Set(indices.map((_, i) => fans(i))).size, points.length, label + ' pinched vertex')
  const chi = points.length - data.edges.size + indices.length / 3
  assert.equal(chi, 2 - 2 * shape.holes.length, label + ' Euler characteristic')

  // Each hole in these fixtures contains its vertex mean. Cast through both
  // caps to distinguish a through hole from an unrelated handle elsewhere.
  const hit = new Vector3()
  for (const [i, ring] of shape.holes.entries()) {
    const center = new Vector3()
    for (const [x, y] of ring) center.add(new Vector3(x, 0, -y))
    center
      .divideScalar(ring.length)
      .sub(new Vector3(Math.min(...xs), 0, -Math.max(...ys)))
      .multiply(scale)
      .add(bounds.min)
    const ray = new Ray(center.setY(bounds.min.y - 1), new Vector3(0, 1, 0))
    for (let j = 0; j < indices.length; j += 3) {
      assert(
        !ray.intersectTriangle(
          points[indices[j]],
          points[indices[j + 1]],
          points[indices[j + 2]],
          false,
          hit,
        ),
        label + ' blocked hole ' + i,
      )
    }
  }

  // Area weighting depends on the chosen diagonals. Reconstruct the SDK's
  // smoothing groups on this export's own welded triangles, retaining the
  // decoded split normal at each corner for comparison.
  const group = cornerFans(indices, data, shape.creaseAngle)
  const sums = new Map()
  for (let i = 0; i < indices.length; i++) {
    const id = group(i)
    if (!sums.has(id)) sums.set(id, new Vector3())
    sums.get(id).add(new Vector3().fromArray(data.faces, i - (i % 3)))
  }
  for (const n of sums.values()) n.divide(scale).normalize()
  for (const [i, n] of normals.entries()) {
    const error = n.distanceTo(sums.get(group(i)))
    assert(error < 0.002, label + ' crease normal at corner ' + i + ' error ' + error)
  }
}

function measure(mesh, shape, label) {
  const {
    index,
    attributes: { position, normal },
  } = mesh.geometry
  const extruded = shape?.kind === 'extrude'
  const matrix = new Matrix3().getNormalMatrix(mesh.matrixWorld)
  const bounds = new Box3()
  const points = [],
    indices = [],
    normals = [],
    welded = new Map()
  const count = index?.count ?? position.count
  assert(count > 0 && count % 3 === 0, label + ' triangle stream')
  for (let i = 0; i < count; i++) {
    const j = index ? index.getX(i) : i
    const p = new Vector3()
      .fromBufferAttribute(position, j)
      .applyMatrix4(mesh.matrixWorld)
      .multiplyScalar(1000)
    const key = p.toArray().join(',')
    if (!welded.has(key)) {
      welded.set(key, points.length)
      bounds.expandByPoint(p)
      points.push(p)
    }
    indices.push(welded.get(key))
    if (extruded) {
      assert(normal, label + ' missing normals')
      normals.push(new Vector3().fromBufferAttribute(normal, j).applyNormalMatrix(matrix))
    }
  }
  let area = 0,
    volume = 0
  const cross = new Vector3(),
    edge = new Vector3()
  for (let i = 0; i < count; i += 3) {
    const a = points[indices[i]],
      b = points[indices[i + 1]],
      c = points[indices[i + 2]]
    cross.subVectors(b, a).cross(edge.subVectors(c, a))
    area += cross.length() / 2
    volume += a.dot(cross) / 6
  }
  assert(area > 0 && volume > 0, label + ' expected positive area and signed volume')
  if (extruded) checkSolid(shape, points, indices, normals, bounds, label)
  return { area, volume, bounds }
}

async function decode(asset, project, label) {
  const { scene } = await loadGlb(asset)
  scene.updateMatrixWorld(true)
  const meshes = new Map()
  scene.traverse((node) => {
    if (!node.isMesh) return
    const part = project.parts[node.name]
    assert(part && !meshes.has(node.name), label + ' unexpected mesh ' + node.name)
    meshes.set(node.name, measure(node, project.shapes[part.asset], label + ' ' + node.name))
  })
  assert.deepEqual([...meshes.keys()].sort(), Object.keys(project.parts).sort(), label + ' parts')
  return meshes
}

function compare(actual, expected, label) {
  for (const [name, ref] of expected) {
    const got = actual.get(name)
    for (const key of ['area', 'volume']) {
      assert(
        Math.abs(got[key] - ref[key]) <= 2e-5 * ref[key],
        label + ' ' + name + ' ' + key + ' ' + got[key] + ' vs ' + ref[key],
      )
    }
    for (const key of ['min', 'max']) {
      const error = got.bounds[key].distanceTo(ref.bounds[key])
      assert(error < 0.0001, label + ' ' + name + ' ' + key + ' error ' + error + ' mm')
    }
  }
}

async function bundle(home, revision, expected) {
  const { manifest } = cli(home, 'render', {
    revision,
    backend: 'cpu',
    width: 96,
    height: 96,
    samples: 8,
    bundle: true,
  })
  const info = JSON.parse(readFileSync(manifest))
  assert.equal(info.revision, revision)
  const file = (name) => join(dirname(manifest), name)
  for (const name of ['scene.json', 'render.png', 'model.glb']) {
    assert.equal(
      createHash('sha256')
        .update(readFileSync(file(name)))
        .digest('hex'),
      info.sha256[name],
      name,
    )
  }
  const png = PNG.sync.read(readFileSync(file('render.png')))
  assert.deepEqual([png.width, png.height], [96, 96])
  assert(
    new Set(new Uint32Array(png.data.buffer, png.data.byteOffset, png.width * png.height)).size > 1,
    'blank render',
  )
  const scene = JSON.parse(readFileSync(file('scene.json')))
  // JSON.stringify sends the example's negative zero coordinates as zero.
  const submitted = JSON.parse(JSON.stringify(openwork))
  assert.deepEqual(evaluate(scene).scene, evaluate(submitted).scene, 'editable source')
  compare(await decode(file('model.glb'), scene, 'bundle'), expected, 'bundle')
  const fresh = join(home, 'reopened')
  const saved = cli(fresh, 'replace', { base: 1, label: 'Reopen', scene })
  const replay = cli(fresh, 'render', { ...info.request, revision: saved.revision, bundle: true })
  const copy = JSON.parse(readFileSync(replay.manifest))
  assert.deepEqual(copy.sha256, info.sha256)
  const { asset } = cli(fresh, 'export_glb', { revision: saved.revision })
  compare(await decode(asset, scene, 'reopened'), expected, 'reopened')
  console.log('Openwork bundle rendered and reopened')
}

const cases = [
  ['openwork', openwork],
  ['sharp', plate('Sharp', [], 0, 30)],
  ['sharp reversed', plate('Reversed', [0, 1, 2, 3], 0, 30)],
  ['bevel', plate('Bevel', [1, 2, 3], 0.25, 52)],
  ['bevel mixed', plate('Mixed', [0, 2], 0.25, 52)],
  ['hard bevel', plate('Hard bevel', [1, 3], 0.25, 25)],
]
const home = mkdtempSync(join(tmpdir(), 'native-extrusion-'))
try {
  let base = 1
  const reference = join(home, 'sdk.glb')
  for (const [label, scene] of cases) {
    writeFileSync(reference, await glb(evaluate(scene)))
    const expected = await decode(reference, scene, label + ' SDK')
    const { revision } = cli(home, 'replace', { base, label, scene })
    base = revision
    const { asset } = cli(home, 'export_glb', { revision })
    compare(await decode(asset, scene, label + ' Rust'), expected, label)
    console.log(label, expected.size, 'meshes passed')
    if (scene === openwork) await bundle(home, revision, expected)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
