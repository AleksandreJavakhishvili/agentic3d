// Measure actual native MCP messages for the same six gameplay observations.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cwd, recordCalls, withMcp } from './client.mjs'

const bin = join(
  cwd,
  'native-agent/target/release',
  process.platform === 'win32' ? 'agentic3d.exe' : 'agentic3d',
)
const fixture = (path) => JSON.parse(readFileSync(join(cwd, 'examples', path + '.json'), 'utf8'))
function prefix(inputs, end) {
  const result = []
  for (const input of inputs) {
    const ticks = Math.min(end, input.ticks)
    result.push({ ...input, ticks })
    end -= ticks
    if (!end) return result
  }
  throw Error('Observation outside input recording')
}
const cases = {
  'cargo-push': [10, 29, 43, 90, 151, 165],
  'glide-relay': [61, 162, 273, 329, 401, 475],
  'lantern-run': [50, 137, 271, 411, 562, 630],
}
const messages = await withMcp(
  [],
  async (client) => {
    const output = {}
    let base = 1
    for (const [name, sampleTicks] of Object.entries(cases)) {
      const scene = fixture(name)
      const { inputs } = fixture('replays/' + name)
      const repeated = recordCalls(client)
      const single = recordCalls(client)
      const setup = recordCalls(client, { includeSetup: true })
      const saved = recordCalls(client)
      const { revision } = await setup.call('replace', { base, label: name, scene, select: [] })
      base = revision
      const reports = []
      for (const end of sampleTicks) {
        reports.push(await repeated.call('replay_game', { scene, inputs: prefix(inputs, end) }))
      }
      const result = await single.call('replay_game', { scene, inputs, trace: { sampleTicks } })
      const pinned = await saved.call('replay_game', { revision, inputs, trace: { sampleTicks } })
      assert.deepEqual(pinned, { ...result, revision })
      assert.deepEqual(
        result.samples.map((s) => s.tick),
        [0, ...sampleTicks],
      )
      for (const [i, report] of reports.entries()) {
        const s = result.samples[i + 1]
        const id = scene.game.player
        assert.equal(report.ticks, s.tick)
        assert.equal(report.score, s.score)
        assert.equal(report.status, s.status)
        assert.deepEqual(report.centersMm[id], s.objects[id].matrix.slice(12, 15))
        assert.deepEqual(report.camera, s.camera)
      }
      assert.equal(reports.at(-1).status, 'won')
      output[name + 'Repeated'] = repeated.messages
      output[name + 'Trace'] = single.messages
      output[name + 'Save'] = setup.messages
      output[name + 'SavedTrace'] = saved.messages
    }
    return output
  },
  bin,
)
console.log(JSON.stringify(messages))
