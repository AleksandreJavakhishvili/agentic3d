// Measure the final save after choosing a preview. Setup and verification are untimed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { cwd, normalize, recordCalls, withMcp } from './client.mjs'

const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
const { variants, changes, ...options } = example('band-variants')
const settings = { ...options, width: 192, height: 128, samples: 8 }
const stone = { ...changes.materials.stone, ...variants[4].materials.stone }
const report = {}
const cases = [
  ['allegra', changes, variants[4], { materials: { stone } }, {}],
  ['animation', {}, { materials: { copper: { color: '#77c9ff' } } }, null, { time: 1.25 }],
  [
    'lantern-run',
    {},
    { materials: { blue: { color: '#77c9ff' } } },
    null,
    { replay: example('replays/lantern-run') },
  ],
]
for (const [name, common, variant, merged, pose] of cases) {
  const deliver = { ...settings, ...pose }
  const timings = { edit: [], pick: [] }
  await withMcp(
    [],
    async (client) => {
      const { call } = recordCalls(client)
      const initial = await call('replace', { base: 1, label: name, scene: example(name), select: [] })
      let base = initial.revision
      async function save(mode) {
        const review = await call('render', {
          revision: base,
          changes: common,
          variants: [{}, variant],
          ...deliver,
          inline: false,
        })
        const { renderId, png } = review.shots[1]
        const args = { base, label: 'Sky blue', select: [] }
        const run = recordCalls(client, { includeSetup: true })
        const start = performance.now()
        const result =
          mode === 'edit'
            ? await run.call('edit', { ...args, changes: merged ?? variant, deliver })
            : await run.call('replace', { ...args, scene: { renderId }, deliver: {} })
        timings[mode].push(performance.now() - start)
        if (mode === 'pick') assert.equal(result.reusedRenderId, renderId)
        // Retain the cost of a full native ID while fixing its variable digits.
        report[name + mode] = normalize(run.messages).map((s) =>
          s.replaceAll(renderId, 'r10-12345-1797520795590857000-0'),
        )
        const dir = dirname(result.manifest)
        const image = readFileSync(join(dir, 'render.png'))
        assert.deepEqual(image, readFileSync(png))
        const model = join(dir, 'model.glb')
        await loadGlb(model)
        const undo = await call('restore', {
          base: result.revision,
          label: 'Undo',
          revision: initial.revision,
          select: [],
        })
        base = undo.revision
        return [image, readFileSync(model), readFileSync(join(dir, 'scene.json'))]
      }
      for (let i = 0; i < 4; i++) {
        const first = await save(i % 2 ? 'pick' : 'edit')
        assert.deepEqual(first, await save(i % 2 ? 'edit' : 'pick'))
      }
    },
    binary,
  )
  console.error(JSON.stringify({ name, ...timings }))
}
console.log(JSON.stringify(report))
