import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
const meters = [{}, { objects: 'auto' }, { targetLuma: 185 }, { targetLuma: 110 }]
const report = {}
for (const [name, pose] of [
  ['allegra', {}],
  ['animation', { time: 1.25 }],
  ['porter', { replay: example('replays/porter') }],
]) {
  await withMcp(
    [],
    async (client) => {
      const scene = example(name)
      const { revision } = await recordCalls(client).call('replace', {
        base: 1,
        label: scene.name,
        scene,
        select: [],
      })
      const request = {
        revision,
        ...pose,
        width: 384,
        height: 256,
        samples: 32,
        sampler: 'progressive',
        denoise: 'guided',
        toneMapping: 'filmic',
        inline: false,
      }
      const timings = { separate: [], study: [] }
      const measure = async (mode) => {
        const run = recordCalls(client)
        const start = performance.now()
        let shots = []
        if (mode === 'study') {
          const result = await run.call('render', { ...request, meters })
          assert.equal(result.nativeTraces, 1)
          shots = result.shots
        } else {
          for (const autoExposure of meters)
            shots.push(await run.call('render', { ...request, autoExposure }))
        }
        timings[mode].push(performance.now() - start)
        report[name + mode] = normalize(run.messages)
        return shots.map(({ png, metering }) => ({ image: readFileSync(png), metering }))
      }
      for (let trial = 0; trial < 4; trial++) {
        const first = trial % 2 ? 'study' : 'separate'
        const a = await measure(first)
        const b = await measure(trial % 2 ? 'separate' : 'study')
        assert.deepEqual(a, b)
      }
      console.error(JSON.stringify({ name, ...timings }))
    },
    binary,
  )
}
console.log(JSON.stringify(report))
