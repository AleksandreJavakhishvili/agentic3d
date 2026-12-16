import './isolated.js'
import { Document, NodeIO } from '@gltf-transform/core'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { auditGlbSelfContact } from '../src/sdk.js'

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0]
const lift = (z: number) => triangle.map((x, i) => (i % 3 === 2 ? z : x))
async function clip(start: number[], end: number[], step = false, singular = false) {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const vec = (values: number[]) =>
    doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(new Float32Array(values))
  const scalar = (values: number[]) =>
    doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(new Float32Array(values))
  const indices = doc
    .createAccessor()
    .setType('SCALAR')
    .setBuffer(buffer)
    .setArray(Uint16Array.from({ length: start.length / 3 }, (_, i) => i))
  const delta = end.map((x, i) => x - start[i])
  const target = doc.createPrimitiveTarget().setAttribute('POSITION', vec(delta))
  const primitive = doc
    .createPrimitive()
    .setAttribute('POSITION', vec(start))
    .setIndices(indices)
    .addTarget(target)
  const mesh = doc.createMesh().addPrimitive(primitive).setWeights([0])
  const node = doc.createNode('skin').setMesh(mesh)
  doc.createScene().addChild(node)
  const animation = doc.createAnimation()
  const times = scalar([0, 1])
  const sampler = doc
    .createAnimationSampler()
    .setInput(times)
    .setOutput(scalar([0, 1]))
    .setInterpolation(step ? 'STEP' : 'LINEAR')
  animation
    .addSampler(sampler)
    .addChannel(
      doc.createAnimationChannel().setTargetNode(node).setTargetPath('weights').setSampler(sampler),
    )
  if (singular) {
    const scale = doc
      .createAnimationSampler()
      .setInput(times)
      .setOutput(vec([1, 1, 1, 1, -1, 1]))
    animation
      .addSampler(scale)
      .addChannel(
        doc.createAnimationChannel().setTargetNode(node).setTargetPath('scale').setSampler(scale),
      )
  }
  return new NodeIO().writeBinary(doc)
}
const options = { objects: ['skin'] }
test('two separated endpoint poses intersect only at half time, while STEP remains clear', async () => {
  const start = [...triangle, ...lift(1)],
    end = [...triangle, ...lift(-1)]
  const bytes = await clip(start, end)
  const report = await auditGlbSelfContact(bytes, options)
  assert.deepEqual(await auditGlbSelfContact(bytes, options, wasm), report)
  assert.equal(report.passed, false)
  assert.deepEqual(report.results, [
    { object: 'skin', status: 'contact', faces: [0, 1], sample: 0.5, interval: [0, 1] },
  ])
  assert.equal((await auditGlbSelfContact(await clip(start, end, true), options)).passed, true)
  const final = await auditGlbSelfContact(await clip(start, [...triangle, ...triangle], true), options)
  assert.equal(final.results[0].sample, 1)
  assert.equal(final.passed, false)
})
test('collapse, unresolved grazing contact and singular placement cannot pass', async () => {
  const reversed = [0, 0, 0, 0, 1, 0, 1, 0, 0]
  const collapsed = await auditGlbSelfContact(await clip(triangle, reversed), options)
  assert.equal(collapsed.results[0].status, 'collapse')
  assert.equal(collapsed.results[0].sample, 0.5)
  const grazing = await clip([...triangle, ...lift(1)], [...triangle, ...lift(-2)])
  const limited = await auditGlbSelfContact(grazing, { ...options, maxDepth: 4 })
  assert.equal(limited.passed, false)
  assert.equal(limited.results[0].status, 'unresolved')
  assert.equal(limited.results[0].sample, undefined)
  const [a, b] = limited.results[0].interval!
  assert.ok(a < 1 / 3 && b > 1 / 3 && b - a <= 1 / 16)
  await assert.rejects(
    auditGlbSelfContact(await clip(triangle, triangle, false, true), options),
    /invertible/,
  )
})
test('overlapping swept bounds do not imply simultaneous contact', async () => {
  const bytes = await clip([...triangle, ...lift(1)], [...lift(-2), ...lift(-1)])
  const report = await auditGlbSelfContact(bytes, { ...options, maxDepth: 0 })
  assert.equal(report.passed, true)
})
