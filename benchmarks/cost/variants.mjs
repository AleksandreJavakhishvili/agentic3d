import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
const { variants, changes, ...settings } = example('band-variants')
const report = {}
await withMcp([], async (client) => {
  const { revision } = await recordCalls(client).call('replace', {
    base: 1, label: 'Ring', scene: example('allegra'), select: [],
  })
  const request = { ...settings, revision, width: 192, height: 128, samples: 8, inline: false }
  const timings = { separate: [], batch: [] }
  async function measure(mode) {
    const run = recordCalls(client)
    const start = performance.now()
    let shots = []
    if (mode === 'batch') {
      const result = await run.call('render', { ...request, changes, variants })
      assert.equal(result.bvhBuilds, 1)
      assert.equal(result.nativeTraces, variants.length)
      shots = result.shots
    } else {
      for (const patch of variants) {
        const stone = { ...changes.materials.stone, ...patch.materials?.stone }
        shots.push(await run.call('render', { ...request, changes: { materials: { stone } } }))
      }
    }
    timings[mode].push(performance.now() - start)
    report[mode] = normalize(run.messages)
    return shots.map(({ png, metrics }) => ({ image: readFileSync(png), metrics }))
  }
  for (let i = 0; i < 4; i++) {
    const first = await measure(i % 2 ? 'batch' : 'separate')
    assert.deepEqual(first, await measure(i % 2 ? 'separate' : 'batch'))
  }
  console.error(JSON.stringify(timings))
}, binary)
console.log(JSON.stringify(report))
