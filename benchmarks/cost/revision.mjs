// Measure an agent revising an existing project, including delivery and undo.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cwd, recordCalls, withMcp } from './client.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'

const bin = join(
  cwd,
  'native-agent/target/release',
  process.platform === 'win32' ? 'agentic3d.exe' : 'agentic3d',
)
const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
async function revise(name, material, color, selected) {
  const scene = example(name)
  const path = '/materials/' + material + '/color'
  const projection = selected ? { select: [path] } : {}
  const value = (result) =>
    selected ? result.fields[path].value : result.scene.materials[material].color
  return withMcp(
    [],
    async (client) => {
      const { call, messages } = recordCalls(client)
      const initial = await call('replace', { base: 1, label: scene.name, scene, select: [] })
      const before = await call('inspect', projection)
      assert.equal(before.revision, initial.revision)
      assert.equal(value(before), scene.materials[material].color)
      assert.notEqual(value(before), color)
      const edited = await call('edit', {
        base: before.revision,
        label: 'Recolor',
        changes: { materials: { [material]: { color } } },
        ...projection,
      })
      assert.equal(value(edited), color)
      const { asset } = await call('export_glb', { revision: edited.revision })
      const glb = await loadGlb(asset)
      let editedMeshes = 0
      glb.scene.traverse((node) => {
        if (node.isMesh && node.material.name === material) {
          assert.equal('#' + node.material.color.getHexString(), color)
          editedMeshes++
        }
      })
      assert.ok(editedMeshes > 0, material)
      if (scene.game) {
        const replay = await call('replay_game', {
          revision: edited.revision,
          inputs: example('replays/' + name).inputs,
        })
        assert.equal(replay.status, 'won')
      }
      const restored = await call('restore', {
        base: edited.revision,
        revision: initial.revision,
        label: 'Undo',
        ...projection,
      })
      assert.equal(value(restored), value(before))
      assert.equal(restored.revision, edited.revision + 1)
      return {
        digest: createHash('sha256').update(readFileSync(asset)).digest('hex'),
        messages: messages.map((m) => m.replaceAll(asset, 'output.glb')),
      }
    },
    bin,
  )
}

const report = {}
for (const [name, material, color] of [
  ['allegra', 'stone', '#c5e5ff'],
  ['beacon-steps', 'coral', '#ff9a44'],
  ['porter', 'cargo', '#db524e'],
]) {
  const full = await revise(name, material, color, false)
  const selected = await revise(name, material, color, true)
  assert.equal(full.digest, selected.digest)
  report[name + 'Full'] = full.messages
  report[name + 'Selected'] = selected.messages
}
console.log(JSON.stringify(report))
