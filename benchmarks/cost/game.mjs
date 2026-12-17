// Known patch and recording. Charge the same scoped listing in both arms.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const player = join(cwd, 'native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm')
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const results = {}
for (const name of ['orchard', 'glide-relay', 'porter']) {
  const scene = read(join(cwd, 'examples', name + '.json'))
  const { inputs } = read(join(cwd, 'examples/replays', name + '.json'))
  const key = Object.keys(scene.materials)[0]
  const changes = { materials: { [key]: { color: '#bc5398' } } }
  const outputs = []
  for (const indexed of [false, true])
    for (const fused of [false, true]) {
      await withMcp(
        [
          'mcp',
          indexed ? '--index' : '--compact',
          'replace',
          'inspect',
          'edit',
          'export_game',
          'restore',
          'replay_game',
        ],
        async (client) => {
          const check = recordCalls(client, { indexed }).call
          const { revision: base } = await check('replace', { base: 1, label: name, scene, select: [] })
          const initial = (await check('inspect', { revision: base })).scene
          const { messages, call } = recordCalls(client, { indexed })
          const listing = [
            JSON.stringify({ method: 'tools/list' }),
            JSON.stringify(await client.listTools()),
          ]
          const edit = { base, changes, select: [], label: 'Recolor' }
          const deliver = { winningInputs: inputs }
          const saved = await call('edit', fused ? { ...edit, deliver } : edit)
          const receipt = fused
            ? saved
            : await call('export_game', { revision: saved.revision, ...deliver, inline: false })
          results[name + (indexed ? 'Index' : 'Compact') + (fused ? 'Together' : 'Separate')] = [
            ...listing,
            ...normalize(messages),
          ]
          assert.equal(receipt.revision, base + 1)
          assert.equal(receipt.frame.status, 'won')
          const project = read(receipt.project)
          const expected = structuredClone(initial)
          expected.materials[key].color = changes.materials[key].color
          assert.deepEqual(project, expected)
          assert.deepEqual((await check('inspect', {})).scene, expected)
          assert.deepEqual(read(receipt.replay), { inputs })
          const replay = await check('replay_game', { scene: project, ...read(receipt.replay) })
          for (const field of ['status', 'ticks', 'score'])
            assert.equal(replay[field], receipt.frame[field])
          outputs.push([readFileSync(receipt.asset), readFileSync(receipt.png)])
          await check('restore', { base: saved.revision, revision: base, label: 'Undo', select: [] })
          assert.deepEqual((await check('inspect', {})).scene, initial)
        },
        binary,
        { AGENTIC3D_WEB_PLAYER: player },
      )
    }
  for (const output of outputs.slice(1)) assert.deepEqual(outputs[0], output)
}
console.log(JSON.stringify(results))
