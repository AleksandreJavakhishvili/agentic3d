// Read delivered assets with an independent glTF library. Compare alternate
// revision paths from the same original, never add the two revisions together.
import { NodeIO, getBounds } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { scenarios } from '../../tools/agent-cost.mjs'
import { PNG } from 'pngjs'
const path = (name) => fileURLToPath(new URL(name, import.meta.url))
const read = (name) => JSON.parse(readFileSync(path(name + '.json'), 'utf8'))
const original = read('usage')
const ids = ['full', 'subject', 'blender']
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
async function audit(prefix, id) {
  const folder = prefix + '-' + id + '/'
  const glb = path(folder + 'product.glb')
  const png = PNG.sync.read(readFileSync(path(folder + 'result.png')))
  assert.equal(png.width, 1024)
  assert.equal(png.height, 1024)
  assert.ok(statSync(path(folder + (id === 'blender' ? 'scene.blend' : 'scene.json'))).size)
  const bytes = readFileSync(glb)
  const raw = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  assert.ok(!raw.extensionsUsed?.includes('KHR_lights_punctual'))
  assert.ok(!raw.cameras?.length)
  const root = (await io.readBinary(bytes)).getRoot()
  assert.equal(root.listScenes().length, 1)
  const { min, max } = getBounds(root.listScenes()[0])
  const dimensionsMm = max.map((v, i) => (v - min[i]) * 1000)
  assert.ok(Math.abs(dimensionsMm[1] - 200) <= 2)
  const gaps = [Infinity, Infinity]
  const nodes = root.listNodes().filter((n) => n.getMesh())
  for (const n of nodes) {
    for (const p of n.getMesh().listPrimitives()) assert.ok(p.getMaterial())
    const bounds = getBounds(n)
    const side = Number(bounds.max[0] + bounds.min[0] > 0)
    gaps[side] = Math.min(gaps[side], bounds.min[1] * 1000)
  }
  assert.ok(
    gaps.every((g) => Math.abs(g) < 0.002),
    JSON.stringify(gaps),
  )
  assert.ok(!root.listMaterials().some((m) => /warm (grey|stone)/i.test(m.getName())))
  assert.ok(dimensionsMm[0] < 300 && dimensionsMm[2] < 300)
  return {
    dimensionsMm,
    gaps,
    instances: nodes.length,
    materials: root.listMaterials().length,
    bytes: bytes.length,
  }
}
const report = {}
for (const phase of ['revision', 'repeat']) {
  const revision = read(phase)
  assert.deepEqual(original.rates, revision.rates)
  const rows = []
  for (const id of ids) {
    const a = original[id],
      b = revision[id]
    assert.equal(a.model, b.model)
    const combined = Object.fromEntries(
      ['elapsedMs', 'calls', 'input', 'cached', 'uncached', 'output', 'total'].map((k) => [
        k,
        a[k] + b[k],
      ]),
    )
    rows.push({
      id,
      ...combined,
      revisionTokens: b.total,
      revisionMs: b.elapsedMs,
      asset: await audit(phase, id),
    })
  }
  report[phase] = { rows, costs: scenarios(rows, original.rates) }
}
console.log(JSON.stringify(report, null, 2))
