// Optional argument is a trusted earlier studio checkout with dependencies installed.
import { Vector3, Quaternion } from 'three'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../../src/portable/files.ts'
import { fixedBatch } from '../../src/physics/rigid-runtime.ts'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { seededRandom } from '../../src/random.ts'
import * as current from '../../src/physics/cylinder-pair.ts'
const wasm = fixedBatch('cylinders_v1', 30, new WebAssembly.Module(readFileSync(rigidWasmFile)))
// Compare the browser kernel with the native adapter including point order.
// The snapshot also has to survive reuse of the native scratch buffer.
function compareWasm(a, b, hit, gap, dir) {
  const row = wasm.packet
  row[0] = 0
  a.position.clone().sub(b.position).toArray(row, 1)
  for (const [body, offset] of [
    [a, 4],
    [b, 9],
  ]) {
    new Vector3(0, 0, 1).applyQuaternion(body.orientation).toArray(row, offset)
    row[offset + 3] = body.instance.half.x
    row[offset + 4] = body.instance.half.z
  }
  assert.equal(wasm.run(), hit?.points.length ?? 0)
  if (hit) {
    assert.deepEqual(new Vector3().fromArray(wasm.packet, 14), hit.n)
    assert.equal(wasm.packet[17], hit.overlap)
    for (const [i, p] of hit.points.entries())
      assert.deepEqual(new Vector3().fromArray(wasm.packet, 18 + 3 * i).add(b.position), p)
  }
  wasm.packet[0] = 1
  assert.equal(wasm.run(), 1)
  assert.equal(wasm.packet[17], gap.gap)
  assert.deepEqual(new Vector3().fromArray(wasm.packet, 14), gap.n)
  wasm.packet[0] = 2
  dir.toArray(wasm.packet, 1)
  assert.equal(wasm.run(), 1)
  current.cylinderGap(b, a)
  assert.equal(wasm.packet[17], gap.support(dir))
}
const prior = process.argv[2]
  ? await import(pathToFileURL(resolve(process.argv[2], 'src/physics/cylinder-pair.ts')).href)
  : undefined
const random = seededRandom(9812)
const vec = () => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5)
function body() {
  const r = 0.25 + random()
  return {
    position: vec().multiplyScalar(3),
    orientation: new Quaternion().setFromAxisAngle(vec().normalize(), 6 * random()),
    instance: { half: new Vector3(r, r, 0.25 + random()) },
  }
}
const x = new Vector3(1, 0, 0)
for (const kind of ['parallel', 'skew']) {
  const pairs = []
  const recovered = []
  let maxPointShift = 0,
    reordered = 0
  let hits = 0,
    points = 0,
    maxError = 0
  for (let i = 0; i < 2000; i++) {
    const a = body(),
      b = body()
    if (kind === 'parallel')
      b.orientation
        .copy(a.orientation)
        .multiply(new Quaternion().setFromAxisAngle(x, i % 2 ? Math.PI : 0))
    else if (i % 10 === 0)
      b.orientation.copy(a.orientation).multiply(new Quaternion().setFromAxisAngle(x, 1.1e-8))
    const hit = current.cylinderPair(a, b)
    const gap = current.cylinderGap(a, b)
    const dir = vec().normalize()
    compareWasm(a, b, hit, gap, dir)
    assert.equal(!!hit, gap.gap <= 2e-8)
    if (hit) {
      hits++
      points += hit.points.length
      assert.ok(Math.abs(hit.overlap + gap.gap) < 2.1e-8)
      assert.ok(Math.abs(hit.n.length() - 1) < 1e-10)
    }
    if (prior) {
      const old = prior.cylinderPair(a, b)
      const reference = prior.cylinderGap(a, b)
      if (hit && !old) {
        assert.ok(reference.gap < 0)
        recovered.push(i)
      } else assert.equal(!!hit, !!old)
      maxError = Math.max(
        maxError,
        Math.abs(gap.gap - reference.gap),
        Math.abs(gap.support(dir) - reference.support(dir)),
      )
      if (hit && old) {
        assert.equal(hit.points.length, old.points.length)
        // Equidistant supports may swap. Check both directions and track
        // order changes separately because they can affect solver iteration.
        const directed = (ps, qs) =>
          Math.max(...ps.map((p) => Math.min(...qs.map((q) => p.distanceTo(q)))))
        const shift = Math.max(directed(hit.points, old.points), directed(old.points, hit.points))
        maxPointShift = Math.max(maxPointShift, shift)
        if (hit.points.some((p, j) => p.distanceTo(old.points[j]) > shift + 1e-12)) reordered++
        maxError = Math.max(maxError, hit.n.distanceTo(old.n), Math.abs(hit.overlap - old.overlap))
      }
    }
    pairs.push([a, b])
  }
  assert.ok(maxError < 2e-8, String(maxError))
  assert.ok(maxPointShift <= 16 * 2e-8, String(maxPointShift))
  const hosts = prior ? { current, prior } : { current }
  const times = { current: [], prior: [] }
  for (let i = 0; i < 9; i++) {
    const order = Object.entries(hosts)
    for (const [name, host] of i % 2 ? order.reverse() : order) {
      const start = performance.now()
      for (const [a, b] of pairs) host.cylinderPair(a, b)
      if (i >= 2) times[name].push(performance.now() - start)
    }
  }
  const median = (xs) => xs.sort((a, b) => a - b)[3]
  console.log({
    kind,
    queries: pairs.length,
    hits,
    points,
    maxPointShift: prior ? maxPointShift : undefined,
    reordered: prior ? reordered : undefined,
    recovered: prior ? recovered : undefined,
    maxError: prior ? maxError : undefined,
    currentMs: median(times.current),
    priorMs: median(times.prior),
  })
}
