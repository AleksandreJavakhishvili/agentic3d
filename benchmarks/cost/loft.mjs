// Count only the edit. Independently compare the saved shape and exported solid.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { binary } from '../native-cli.mjs'
import { recordCalls, withMcp } from './client.mjs'

const taper = {
  kind: 'loft',
  rounding: 1,
  sections: [
    {
      z: 0,
      profile: [
        [-6, -4],
        [6, -4],
        [6, 4],
        [-6, 4],
      ],
    },
    {
      z: 9,
      profile: [
        [-4, -2],
        [4, -2],
        [4, 2],
        [-4, 2],
      ],
    },
  ],
}
const placement = { position: [0, 0, 4.5], dimensions: [12, 8, 9] }
const messages = {}
let reference
for (const [mode, transform] of Object.entries({ explicit: placement, derived: {} })) {
  await withMcp(
    [],
    async (client) => {
      const housing = { shape: 'procedural', asset: 'taper', material: 'base', ...transform }
      const edit = recordCalls(client)
      const { revision } = await edit.call('edit', {
        base: 1,
        label: 'Housing',
        select: [],
        changes: { shapes: { taper }, parts: { housing } },
      })
      messages[mode] = edit.messages
      const { call } = recordCalls(client)
      const { scene } = await call('inspect', { revision })
      assert.deepEqual(scene.parts.housing, { ...housing, ...placement })
      scene.parts = { housing: scene.parts.housing }
      const saved = await call('replace', { base: revision, label: 'Isolate', scene, select: [] })
      for (const format of ['step', 'stl']) {
        const model = await call('export_cad', { revision: saved.revision, format })
        assert.equal(model.solids, 1)
        assert.equal(model.triangles, 40)
        if (format === 'stl') {
          const mesh = readFileSync(model.path).subarray(80)
          if (reference) assert.deepEqual(mesh, reference)
          reference = mesh
        }
      }
    },
    process.env.TEST_NATIVE || binary,
  )
}
console.log(JSON.stringify(messages))
