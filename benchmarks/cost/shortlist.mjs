// The exhaustive reference reuses the same preview exposures, including for rejected rigs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
const messages = {}
const fixture = example('verified-studio')
await withMcp(
  [],
  async (client) => {
    const { call } = recordCalls(client)
    let base = 1
    for (const name of ['assembly', 'animation', 'openwork', 'allegra']) {
      const { revision } = await call('replace', { base, scene: example(name), label: name, select: [] })
      base = revision
      const args = {
        ...fixture,
        revision,
        inline: false,
        ...(name === 'animation' ? { time: 1.25, freeze: true } : {}),
      }
      const times = { short: [], all: [] }
      for (let i = 0; i < 3; i++) {
        const pair = {}
        for (const mode of i % 2 ? ['all', 'short'] : ['short', 'all']) {
          const run = recordCalls(client)
          const alternatives = mode === 'all' ? 6 : 2
          const start = performance.now()
          const result = await run.call('render', { ...args, verify: { ...args.verify, alternatives } })
          times[mode].push(performance.now() - start)
          messages[name + mode] = normalize(run.messages)
          assert.equal(result.nativeTraces, 8 + alternatives)
          assert.equal(result.bvhBuilds, 2)
          assert.equal(result.shots.length, alternatives + 1)
          pair[mode] = result
        }
        const { short, all } = pair
        assert.equal(short.previewWinner, all.previewWinner)
        for (const shot of short.shots) {
          const reference = all.shots[shot.previewIndex]
          for (const field of ['exposure', 'score', 'label']) assert.equal(shot[field], reference[field])
          assert.deepEqual(readFileSync(shot.png), readFileSync(reference.png))
        }
        if (!i) {
          const best = all.shots[all.winner]
          const chosen = short.shots[short.winner]
          const initial = all.shots[all.previewWinner]
          console.error(
            JSON.stringify({
              name,
              preview: initial.label,
              short: chosen.label,
              all: best.label,
              scores: [initial.score, chosen.score, best.score],
            }),
          )
          const selection = await call('replace', {
            base,
            label: 'Reviewed',
            scene: { renderId: short.renderId },
            deliver: {},
          })
          const manifest = JSON.parse(readFileSync(selection.manifest))
          const repeated = await call('render', {
            ...manifest.request,
            revision: selection.revision,
            inline: false,
          })
          assert.deepEqual(readFileSync(repeated.png), readFileSync(chosen.png))
          base = selection.revision
        }
      }
      console.error(JSON.stringify({ name, ...times }))
    }
  },
  binary,
)
console.log(JSON.stringify(messages))
