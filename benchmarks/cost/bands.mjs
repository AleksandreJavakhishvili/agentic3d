// Measure two complete MCP replacements, excluding independent validation calls.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { binary } from '../native-cli.mjs'
import { recordCalls, withMcp } from './client.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'

const messages = {}
for (const name of ['agentic3d', 'agentic3d-edit']) {
  const original = JSON.parse(readFileSync(new URL('../lamp/' + name + '/scene.json', import.meta.url)))
  const compact = structuredClone(original)
  for (const part of Object.values(compact.parts))
    if (part.sweepSpans) {
      delete part.position
      delete part.dimensions
    }
  const trials = []
  for (const [mode, scene] of Object.entries({ explicit: original, derived: compact })) {
    await withMcp(
      [],
      async (client) => {
        const measured = recordCalls(client, { includeSetup: true })
        const { revision } = await measured.call('replace', { base: 1, scene, label: name, select: [] })
        messages[name + '-' + mode] = measured.messages
        const { call } = recordCalls(client)
        const saved = (await call('inspect', { revision })).scene
        for (const [id, part] of Object.entries(original.parts)) {
          for (const field of ['position', 'dimensions']) {
            for (const [axis, v] of part[field].entries())
              assert.ok(Math.abs(saved.parts[id][field][axis] - v) < 1e-9, id + ' ' + field)
          }
        }
        const { asset } = await call('export_glb', { revision })
        const model = await loadGlb(asset)
        model.scene.updateMatrixWorld(true)
        const shot = await call('render', {
          revision,
          width: 192,
          height: 128,
          samples: 4,
          inline: false,
        })
        trials.push({ model, png: readFileSync(shot.png) })
      },
      process.env.TEST_NATIVE || binary,
    )
  }
  const [a, b] = trials
  assert.ok(a.png.equals(b.png), name + ' rendered pixels changed')
  a.model.scene.traverse((mesh) => {
    if (!mesh.isMesh) return
    const other = b.model.scene.getObjectByName(mesh.name)
    assert.deepEqual(mesh.geometry.index.array, other.geometry.index.array)
    for (const field of ['position', 'normal'])
      assert.deepEqual(mesh.geometry.attributes[field].array, other.geometry.attributes[field].array)
    mesh.matrixWorld.elements.forEach((x, i) =>
      assert.ok(Math.abs(x - other.matrixWorld.elements[i]) < 1e-10),
    )
  })
}
console.log(JSON.stringify(messages))
