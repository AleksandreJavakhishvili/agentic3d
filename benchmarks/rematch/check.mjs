import assert from 'node:assert/strict'
import { join } from 'node:path'
import { run } from '../native-cli.mjs'
import { inputs, scene, turn, revised } from '../recovery/setup.mjs'
import { checkTrials, read } from '../recovery/check-trials.mjs'
assert.ok(turn, 'Pass --turn')
function nearest(home, revision, previous) {
  for (let distance = 1; distance <= 16; distance++) {
    for (let i = 1; i < previous.length; i++) {
      for (const shift of [-distance, distance]) {
        const candidate = structuredClone(previous)
        candidate[i - 1].ticks += shift
        candidate[i].ticks -= shift
        if (run(home, 'replay_game', { revision, inputs: candidate }).status === 'won') return candidate
      }
    }
  }
  throw Error('No winning shift found')
}
const final = structuredClone(revised)
final.parts.hazard1.position = [0, 1, 4]
const solutions = [inputs]

await checkTrials({
  edits: [1, 1],
  prepare(copy, dirs) {
    assert.deepEqual(run(copy, 'inspect', { revision: 2 }).scene, scene)
    assert.equal(run(copy, 'inspect', {}).revision, 4)
    assert.equal(dirs.length, 2)
    const deliveries = []
    for (const [revision, expected] of [
      [3, revised],
      [4, final],
    ]) {
      assert.deepEqual(run(copy, 'inspect', { revision }).scene, expected)
      const dir = dirs.find(
        (d) =>
          read(join(d, 'scene.json')).parts.hazard1.position[1] === expected.parts.hazard1.position[1],
      )

      const previous = solutions[revision - 3]
      const best = (solutions[revision - 2] ??= nearest(copy, revision, previous))
      deliveries.push({ revision, expected, dir, previous, best })
    }
    return { deliveries, undo: { base: 4, revision: 3, expected: revised } }
  },
})
