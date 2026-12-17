// Compare both searches with the same preview exposure and final quality.
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { binary } from '../native-cli.mjs'
import { cwd, recordCalls, withMcp } from './client.mjs'

const example = (name) => JSON.parse(readFileSync(join(cwd, 'examples', name + '.json')))
const fixture = example('verified-studio')
await withMcp(
  [],
  async (client) => {
    const { call } = recordCalls(client)
    let base = 1
    for (const name of ['assembly', 'animation', 'openwork', 'allegra', 'stereo']) {
      const { revision } = await call('replace', { base, scene: example(name), label: name, select: [] })
      base = revision
      const search = (lighting) =>
        call('render', {
          ...fixture,
          revision,
          inline: false,
          lighting,
          verify: { ...fixture.verify, alternatives: 5 },
          ...(name === 'animation' ? { time: 1.25, freeze: true } : {}),
          ...(name === 'stereo' ? { ground: example('stereo-delivery').ground } : {}),
        })
      const basic = await search('camera-fill')
      const sweep = await search('fill-sweep')
      if (name === 'allegra' && process.argv[2]) copyFileSync(sweep.png, process.argv[2])
      assert.equal(basic.shots.length, 2)
      for (const result of [basic, sweep]) {
        assert.equal(result.nativeTraces, 2 * result.shots.length)
        assert.equal(result.bvhBuilds, 2)
      }
      for (const [i, shot] of basic.shots.entries()) {
        const match = sweep.shots[i]
        for (const key of ['score', 'label', 'exposure']) assert.equal(shot[key], match[key])
        assert.deepEqual(readFileSync(shot.png), readFileSync(match.png))
      }
      const winner = (result) => result.shots[result.winner]
      assert.ok(winner(sweep).score >= winner(basic).score)
      const report = ({ label, score, exposure }) => ({ label, score, exposure })
      console.log(
        JSON.stringify({
          name,
          basic: report(winner(basic)),
          sweep: report(winner(sweep)),
          preview: sweep.shots[sweep.previewWinner].label,
          levels: sweep.shots.length - 1,
        }),
      )
    }
  },
  binary,
)
