import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { bindParts, evaluate, openStudio } from '../src/sdk.js'
import { frameSampler, patch } from '../src/scene.js'
import { captureVertices, vertexDrift } from '../src/mesh-packet.js'
import example from '../examples/animation.json' with { type: 'json' }

const scene = {
  ...example,
  parts: {
    ...example.parts,
    base: { ...example.parts.base, rotation: [-10, 33, 21] },
    trim: { ...example.parts.vane, parent: 'base', position: [6, 3, -2], rotation: [23, 12, 15] },
    stud: { ...example.parts.base, parent: 'trim', position: [2, 0, 0], rotation: [0, 90, 0] },
    tip: { ...example.parts.base, parent: 'stud', position: [0, 0, 2] },
  },
}
test('binding preserves world placement through nested rotated parents and detachment', () => {
  const frame = evaluate(scene)
  const objects = ['trim', 'stud', 'tip']
  const ref = captureVertices(frame.model, objects)
  for (const module of [undefined, new WebAssembly.Module(readFileSync(rigidWasmFile))]) {
    const result = bindParts(frame, { parent: 'vane', children: ['trim', 'stud'] }, module)
    assert.ok(result.driftMm < 1e-8)
    const attached = evaluate(patch(frame.scene, result.changes))
    assert.ok(vertexDrift(attached.model, objects, ref) < 1e-8)
    assert.ok(vertexDrift(frameSampler(attached)(1).model, objects, ref) > 1)
    const detached = bindParts(attached, { parent: null, children: ['stud', 'trim'] }, module)
    const free = evaluate(patch(attached.scene, detached.changes))
    assert.ok(vertexDrift(frameSampler(free)(1).model, objects, ref) < 1e-8)
  }
  assert.equal(frame.scene.parts!.trim.parent, 'base')
})
test('bind_parts is revision safe and rejects cycles, conflicting keys and malformed selections', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Nested',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const bind = (parent: string | null, children: string[]) =>
    studio.call('bind_parts', { revision, parent, children })
  await assert.rejects(bind('tip', ['base']), /cycle/)
  await assert.rejects(bind(null, ['vane']), /keyed/)
  await assert.rejects(bind('base', ['missing']), /Missing/)
  await assert.rejects(bind('base', ['stud', 'stud']), /distinct/)
  const result = await bind('vane', ['trim'])
  assert.equal(result.revision, revision)
  assert.equal(result.changes.parts.trim.parent, 'vane')
  const edited = await studio.call('edit', { base: revision, label: 'Attach', changes: result.changes })
  assert.notEqual(edited.revision, revision)
})
test('binding a near vertical part retains the small rotation components', () => {
  for (const y of [-90, -89.999, 89.999, 90]) {
    const frame = evaluate({
      ...example,
      parts: { ...example.parts, base: { ...example.parts.base, rotation: [27, y, 55] } },
    })
    assert.ok(bindParts(frame, { parent: 'vane', children: ['base'] }).driftMm < 1e-8)
  }
})
