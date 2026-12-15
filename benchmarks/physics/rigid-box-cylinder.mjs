// Optional baseline is a trusted pre-migration checkout with dependencies installed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Vector3, Quaternion } from 'three'
import { boxCylinder } from '../../src/physics/box-contact.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'
import { fixedBatch } from '../../src/physics/rigid-runtime.ts'
import { seededRandom } from '../../src/random.ts'
import { measure, pointShift } from './contact-metrics.mjs'
const prior = process.argv[2]
  ? (await import(pathToFileURL(resolve(process.argv[2], 'src/physics/box-cylinder.ts')).href))
      .boxCylinder
  : undefined
const wasm = fixedBatch('boxes_v1', 82, new WebAssembly.Module(readFileSync(rigidWasmFile)))
const random = seededRandom(3576)
const vec = () => new Vector3(random() - 0.5, random() - 0.5, random() - 0.5)
const body = () => ({
  position: vec().multiplyScalar(3),
  orientation: new Quaternion().setFromAxisAngle(vec().normalize(), random() * 6),
  instance: { half: vec().addScalar(0.8) },
})
function check(a, b, hit) {
  const row = wasm.packet
  row[0] = 5
  for (const [shape, i] of [
    [a, 2],
    [b, 12],
  ]) {
    shape.position.toArray(row, i)
    shape.orientation.toArray(row, i + 3)
    shape.instance.half.toArray(row, i + 7)
  }
  assert.equal(wasm.run(), hit ? 1 + hit.points.length : 0)
  if (!hit) return
  assert.deepEqual(new Vector3().fromArray(wasm.packet, 22), hit.n)
  assert.equal(wasm.packet[25], hit.overlap)
  assert.ok(hit.overlap >= 0 && Math.abs(hit.n.length() - 1) < 1e-10)
  assert.ok(hit.points.length >= 1 && hit.points.length <= 4)
  // Each support must lie inside both the cylinder and the separated box.
  const moved = a.position.clone().addScaledVector(hit.n, hit.overlap)
  for (const [i, p] of hit.points.entries()) {
    assert.deepEqual(new Vector3().fromArray(wasm.packet, 26 + 3 * i), p)
    const c = p.clone().sub(b.position).applyQuaternion(b.orientation.clone().invert())
    assert.ok(
      Math.hypot(c.x, c.y) <= b.instance.half.x + 1e-8 && Math.abs(c.z) <= b.instance.half.z + 1e-8,
    )
    const local = p.clone().sub(moved).applyQuaternion(a.orientation.clone().invert())
    assert.ok(local.toArray().every((q, j) => Math.abs(q) <= a.instance.half.getComponent(j) + 1e-8))
  }
}
for (const kind of ['floor', 'mixed']) {
  const pairs = []
  let hits = 0,
    maxError = 0,
    maxShift = 0,
    reordered = 0
  for (let i = 0; i < 2000; i++) {
    const a = body(),
      b = body()
    b.instance.half.y = b.instance.half.x
    if (kind === 'floor') {
      a.instance.half.set(5, 5, 0.5)
      a.orientation.identity()
      b.orientation.setFromAxisAngle(new Vector3(1, 0, 0), i % 2 ? 0 : Math.PI / 2)
      b.position.copy(a.position).z += 0.5 + (i % 2 ? b.instance.half.z : b.instance.half.x) - 0.01
    }
    const hit = boxCylinder(a, b)
    check(a, b, hit)
    if (hit) hits++
    if (prior) {
      const old = prior(a, b)
      assert.equal(!!hit, !!old)
      if (hit) {
        assert.equal(hit.points.length, old.points.length)
        const shift = pointShift(hit, old)
        maxShift = Math.max(maxShift, shift)
        if (hit.points.some((p, j) => p.distanceTo(old.points[j]) > shift + 1e-12)) reordered++
        maxError = Math.max(maxError, Math.abs(hit.overlap - old.overlap), hit.n.distanceTo(old.n))
      }
    }
    pairs.push([a, b])
  }
  assert.ok(maxError < 1e-9, String(maxError))
  assert.ok(maxShift < 1e-8, String(maxShift))
  console.log({
    kind,
    hits,
    queries: pairs.length,
    ...(prior ? { maxError, maxShift, reordered } : {}),
    ...measure(pairs, boxCylinder, prior),
  })
}
