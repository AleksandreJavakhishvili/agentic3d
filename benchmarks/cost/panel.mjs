// Given one known panel ID and recording, inspect, lower a station and deliver a playable revision.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { binary } from '../native-cli.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const { solara } = await tsImport('../../examples/solara.ts', import.meta.url)
const scene = solara()
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const { inputs } = read(join(cwd, 'examples/replays/canal-sprint.json'))
const player = join(cwd, 'native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm')
const root = '/shapes/part4/sections'
const path = root + '/2/z'
const results = {}
const deliveries = []
for (const method of ['sections', 'set']) {
  await withMcp(
    ['mcp', '--index', 'inspect', 'replace', 'edit', 'restore', 'replay_game', 'export_game'],
    async (client) => {
      const check = recordCalls(client, { indexed: true }).call
      const { revision: base } = await check('replace', { base: 1, label: 'Solara', scene, select: [] })
      const original = (await check('inspect', { revision: base })).scene
      const { messages, call } = recordCalls(client, { indexed: true })
      // Each section fits the field limit. Asking for the full array yields only a digest.
      const select = method === 'set' ? [path] : [0, 1, 2, 3].map((i) => root + '/' + i)
      const { fields } = await call('inspect', { revision: base, select })
      const rows = select.map((key) => fields[key].value)
      const before = method === 'set' ? rows[0] : rows[2].z
      assert.equal(before, 11.8)
      const after = before - 1
      let changes
      if (method === 'set') changes = { set: { [path]: after } }
      else {
        rows[2].z = after
        changes = { shapes: { part4: { sections: rows } } }
      }
      const receipt = await call('edit', {
        base,
        label: 'Lower glass station',
        changes,
        select: [path],
        deliver: { winningInputs: inputs },
      })
      results[method] = [
        JSON.stringify({ method: 'tools/list' }),
        JSON.stringify(await client.listTools()),
        ...normalize(messages),
      ]
      assert.equal(receipt.fields[path].value, after)
      assert.equal(receipt.revision, base + 1)
      const project = read(receipt.project)
      const expected = structuredClone(original)
      expected.shapes.part4.sections[2].z = after
      assert.deepEqual(project, expected)
      assert.deepEqual(read(receipt.replay), { inputs })
      assert.deepEqual(receipt.frame, { status: 'won', ticks: 264, score: 2 })
      const replay = await check('replay_game', { scene: project, inputs })
      for (const key of ['status', 'score', 'ticks']) assert.equal(replay[key], receipt.frame[key])
      const png = readFileSync(receipt.png)
      if (method === 'set') {
        const exportRevision = (changes) =>
          check('export_game', { revision: base, changes, winningInputs: inputs, inline: false })
        const baseline = await exportRevision()
        assert.ok(!readFileSync(baseline.png).equals(png), 'Expected visible panel change')
        const preview = await exportRevision(changes)
        assert.ok(readFileSync(preview.png).equals(png), 'Preview differed from delivery')
      }
      deliveries.push([readFileSync(receipt.asset), png])
      await check('restore', { base: receipt.revision, revision: base, label: 'Undo', select: [] })
      assert.deepEqual((await check('inspect', {})).scene, original)
    },
    process.env.TEST_NATIVE || binary,
    { AGENTIC3D_WEB_PLAYER: player },
  )
}
for (const i of [0, 1]) assert.ok(deliveries[0][i].equals(deliveries[1][i]))
console.log(JSON.stringify(results))
