import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { binary } from '../native-cli.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const messages = {}
const quality = {
  width: 128,
  height: 96,
  samples: 8,
  sampler: 'progressive',
  toneMapping: 'filmic',
  backend: 'cpu',
}
async function measure(client, name, args, key) {
  const run = recordCalls(client)
  const start = performance.now()
  const result = await run.call(name, args)
  const elapsed = performance.now() - start
  assert.equal(result.nativeTraces, 7)
  messages[key] = normalize(run.messages)
  return { result, elapsed, image: readFileSync(result.png) }
}
await withMcp([], async (full) =>
  withMcp(
    [],
    async (native) => {
      for (const name of ['assembly', 'allegra']) {
        const scene = JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
        for (const client of [full, native]) {
          const { call } = recordCalls(client)
          const { revision } = await call('inspect', {})
          await call('replace', { base: revision, scene, label: name })
        }
        const request = { ...quality, lighting: 'studio', inline: false }
        const sheet = await measure(native, 'render', request, name + 'Sheet')
        const best = sheet.result.shots[sheet.result.winner]
        const timings = { full: [], native: [] }
        for (let i = 0; i < 4; i++) {
          const pair = {}
          for (const mode of i % 2 ? ['native', 'full'] : ['full', 'native']) {
            const measurement =
              mode === 'native'
                ? await measure(native, 'render', { ...request, winnerOnly: true }, name + 'Native')
                : await measure(
                    full,
                    'optimize_lighting',
                    { ...quality, budget: 8, strategy: 'studio', winnerOnly: true },
                    name + 'Full',
                  )
            timings[mode].push(measurement.elapsed)
            pair[mode] = measurement
          }
          assert.equal(pair.native.result.score, best.score)
          assert.deepEqual(readFileSync(best.png), pair.native.image)
          const a = PNG.sync.read(pair.full.image).data,
            b = PNG.sync.read(pair.native.image).data
          assert.equal(a.length, b.length)
          let delta = 0,
            peak = 0
          for (let j = 0; j < a.length; j++) {
            const d = Math.abs(a[j] - b[j])
            delta += d
            peak = Math.max(peak, d)
          }
          if (!i)
            console.error({
              name,
              label: best.label,
              native: best.score,
              full: pair.full.result.score,
              peak,
              mean: delta / (a.length * 0.75),
            })
        }
        console.error(JSON.stringify({ name, ...timings }))
      }
    },
    binary,
  ),
)
console.log(JSON.stringify(messages))
