import assert from 'node:assert/strict'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { run } from '../native-cli.mjs'
import { inputs, nearest, revised, scene } from '../recovery/setup.mjs'
import { checkTrials, read } from '../recovery/check-trials.mjs'

assert.ok(nearest, 'Pass --nearest')
const draft = structuredClone(revised)
draft.materials.blue.color = '#297788'
draft.materials.lemon.color = '#ffdd66'
const final = structuredClone(draft)
final.instances.coral.position = [-8, 0, 0]

// Each press is one tick. Move it by adjusting only the two adjacent coasts.
function closest(home, revision, prior) {
  for (let delta = 1; delta <= 14; delta++) {
    for (const press of [1, 3]) {
      for (const shift of [-delta, delta]) {
        const candidate = structuredClone(prior)
        candidate[press - 1].ticks += shift
        candidate[press + 1].ticks -= shift
        if (run(home, 'replay_game', { revision, inputs: candidate }).status === 'won') return candidate
      }
    }
  }
  throw Error('No winning single-press change within the expected range')
}
const routes = [inputs]
await checkTrials({
  edits: [0, 1],
  prepare(home, dirs) {
    assert.deepEqual(run(home, 'inspect', { revision: 2 }).scene, scene)
    assert.deepEqual(run(home, 'inspect', { revision: 5 }).scene, draft)
    assert.equal(run(home, 'inspect', {}).revision, 6)
    const deliveries = []
    for (const [i, revision, expected] of [
      [0, 3, revised],
      [1, 6, final],
    ]) {
      const previous = routes[i]
      const best = (routes[i + 1] ??= closest(home, revision, previous))
      const saved = run(home, 'replay_game', { revision, inputs: 'base' })
      assert.equal(saved.status, 'won')
      assert.equal(saved.inputsRevision, revision)
      const matches = dirs.filter((dir) => isDeepStrictEqual(read(join(dir, 'scene.json')), expected))
      assert.ok(matches.length, 'Missing export for revision ' + revision)
      for (const dir of matches) deliveries.push({ revision, expected, previous, best, dir })
    }
    return { deliveries, undo: { base: 6, revision: 5, expected: draft } }
  },
})
