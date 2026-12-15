// Re-export the measured scenes without modifying the artists' deliveries.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { evaluate, glb, productReview } from '../../src/sdk.js'
import { sha256 } from '../../src/digest.js'
const validator = createRequire(import.meta.url)('gltf-validator')
const out = process.argv[2]
if (!out) throw Error('Pass a separate output directory')
mkdirSync(out, { recursive: true })
// Compare every primitive by content, independent of accessor numbering.
function inspect(bytes: Buffer) {
  const size = bytes.readUInt32LE(12)
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + size))
  const { accessors, bufferViews, buffers, ...scene } = doc
  function unpack(id: number) {
    const { bufferView, ...metadata } = accessors[id]
    const { byteOffset, byteLength, target } = bufferViews[bufferView]
    const start = 28 + size + byteOffset
    assert.equal(metadata.byteOffset ?? 0, 0)
    assert.equal(start % 4, 0)
    assert.ok(start + byteLength <= bytes.length)
    return { ...metadata, target, bytes: bytes.subarray(start, start + byteLength) }
  }
  for (const mesh of scene.meshes)
    for (const p of mesh.primitives) {
      p.indices = unpack(p.indices)
      for (const k of Object.keys(p.attributes)) p.attributes[k] = unpack(p.attributes[k])
    }
  return { scene, streams: accessors.length }
}
const report = []
for (const [design, floor] of [
  ['full', 'part1'],
  ['subject', 'part219'],
]) {
  const read = (file: string) => readFileSync(new URL('repeat-' + design + '/' + file, import.meta.url))
  const frame = evaluate(JSON.parse(read('scene.json').toString()))
  const original = read('product.glb')
  const packed = await glb(frame, { product: { exclude: [floor], heightMm: 200 } })
  const a = inspect(original),
    b = inspect(packed)
  assert.deepEqual(b.scene, a.scene)
  const { issues } = await validator.validateBytes(packed)
  assert.equal(issues.numErrors, 0)
  assert.equal(issues.numWarnings, 0)
  writeFileSync(join(out, design + '.glb'), packed)
  writeFileSync(join(out, design + '-3d.html'), await productReview(packed))
  report.push({
    design,
    beforeBytes: original.length,
    afterBytes: packed.length,
    beforeStreams: a.streams,
    afterStreams: b.streams,
    sha256: sha256(packed),
  })
}
const blender = readFileSync(new URL('repeat-blender/product.glb', import.meta.url))
writeFileSync(join(out, 'blender-3d.html'), await productReview(blender))
console.log(JSON.stringify(report, null, 2))
