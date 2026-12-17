// Compare the same one-field change with and without sending the complete shape.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, recordCalls, withMcp } from './client.mjs'

const report = {}
for (const [example, shape, field, value] of [
  ['openwork', 'tracery', 'bevel', 0.15],
  ['flange', 'part1', 'bevel', 0.2],
  ['orchard', 'tile', 'radius', 1.1],
]) {
  const scene = JSON.parse(readFileSync(join(cwd, 'examples', example + '.json')))
  let reference
  for (const mode of ['Full', 'Patch']) {
    await withMcp(
      [],
      async (client) => {
        const { call } = recordCalls(client)
        const saved = await call('replace', { base: 1, label: 'Original', scene })
        const expected = structuredClone(saved.scene)
        const fields = expected.shapes[shape]
        assert.notEqual(fields[field], value)
        fields[field] = value
        const edit = recordCalls(client)
        const path = '/shapes/' + shape + '/' + field
        const result = await edit.call('edit', {
          base: saved.revision,
          label: 'Revise',
          changes: { shapes: { [shape]: mode === 'Full' ? fields : { [field]: value } } },
          select: [path],
        })
        assert.equal(result.fields[path].value, value)
        report[example + mode] = edit.messages
        const { revision } = result
        assert.deepEqual((await call('inspect', { revision })).scene, expected)
        const asset = readFileSync((await call('export_glb', { revision })).asset)
        reference ??= asset
        assert.deepEqual(asset, reference)
        const restored = await call('restore', {
          base: revision,
          revision: saved.revision,
          label: 'Undo',
        })
        assert.deepEqual(restored.scene, saved.scene)
      },
      binary,
    )
  }
}
console.log(JSON.stringify(report))
