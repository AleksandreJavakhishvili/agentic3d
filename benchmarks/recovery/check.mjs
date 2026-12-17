import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usage } from '../../tools/agent-cost.mjs'
import { run } from '../native-cli.mjs'
import { inputs, order, player, scene, nearest, turn, panel, revised } from './setup.mjs'

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const read = (path) => JSON.parse(readFileSync(path))
process.env.AGENTIC3D_WEB_PLAYER = player
function verify(home) {
  const dir = join(home, 'exports')
  const entries = readdirSync(dir)
  assert.equal(entries.length, 1)
  const output = join(dir, entries[0])
  const copy = mkdtempSync(join(tmpdir(), 'verify-game-'))
  try {
    cpSync(join(home, 'studio.sqlite'), join(copy, 'studio.sqlite'))
    const original = run(copy, 'inspect', { revision: 2 }).scene
    assert.deepEqual(original, scene)
    const expected = revised
    const current = run(copy, 'inspect', {})
    assert.equal(current.revision, 3)
    assert.deepEqual(current.scene, expected)
    const project = read(join(output, 'scene.json'))
    assert.deepEqual(project, expected)
    if (!panel) assert.notEqual(run(copy, 'replay_game', { scene: project, inputs }).status, 'won')
    const replay = read(join(output, 'replay.json'))
    // Expand run lengths independently. Equivalent segmentation is allowed.
    const expand = (controls) =>
      controls.flatMap(({ ticks, x, y, action = false }) => Array(ticks).fill([x, y, action]))
    const track = expand(inputs)
    if (panel) assert.deepEqual(replay.inputs, inputs)
    else if (turn) {
      for (let i = 69; i < 85; i++) track[i] = [0, 1, false]
    } else if (nearest) {
      track[120] = [1, 0, false]
      track[134] = [1, 0, true]
    } else for (let i = 68; i < track.length; i++) track[i] = [0, 0, i >= 349 && i < 357]
    assert.deepEqual(expand(replay.inputs), track)
    const outcome = run(copy, 'replay_game', { scene: project, inputs: replay.inputs })
    assert.equal(outcome.status, 'won')
    if (panel) {
      assert.equal(outcome.score, 2)
      assert.equal(outcome.ticks, 264)
    }
    const regenerated = run(copy, 'export_game', { revision: 3, winningInputs: replay.inputs })
    const html = digest(join(output, 'game.html')),
      png = digest(join(output, 'preview.png'))
    assert.equal(html, digest(regenerated.asset))
    assert.equal(png, digest(regenerated.png))
    run(copy, 'restore', { base: 3, label: 'Undo', revision: 2 })
    assert.deepEqual(run(copy, 'inspect', {}).scene, original)
    return { html, png, ticks: outcome.ticks }
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
}

// Check the winning window by exhaustive replay, independent of the search implementation.
const ref = mkdtempSync(join(tmpdir(), 'oracle-'))
try {
  if (panel) {
    const before = run(ref, 'export_game', { scene, winningInputs: inputs })
    const after = run(ref, 'export_game', { scene: revised, winningInputs: inputs })
    assert.notEqual(digest(before.png), digest(after.png))
  } else if (turn) {
    for (let index = 1; index < inputs.length; index++)
      for (let delta = -16; delta <= 16; delta++) {
        const tape = structuredClone(inputs)
        tape[index - 1].ticks += delta
        tape[index].ticks -= delta
        const result = run(ref, 'replay_game', { scene: revised, inputs: tape })
        assert.equal(
          result.status === 'won',
          (index === 1 && delta === -16) || (index === 2 && delta === 16),
        )
      }
  } else if (nearest) {
    // Enumerate every shift up to and including the claimed minimum, both presses.
    for (const index of [1, 3])
      for (let delta = -14; delta <= 14; delta++) {
        const tape = structuredClone(inputs)
        tape[index - 1].ticks += delta
        tape[index + 1].ticks -= delta
        const outcome = run(ref, 'replay_game', { scene: revised, inputs: tape })
        assert.equal(outcome.status === 'won', index === 1 && delta === 14)
      }
  } else
    for (let start = 330; start <= 470; start++) {
      const tape = structuredClone(inputs)
      tape[2].ticks = start - 69
      tape[4].ticks = 553 - start
      const result = run(ref, 'replay_game', { scene: revised, inputs: tape })
      assert.equal(result.status, start <= 371 ? 'won' : 'lost')
    }
} finally {
  rmSync(ref, { recursive: true, force: true })
}

const args = process.argv.slice(nearest || turn || panel ? 3 : 2)
assert.equal(args.length, order.length * 2)
const results = []
for (const [i, arm] of order.entries()) {
  const [home, log] = args.slice(i * 2, i * 2 + 2)
  const cost = await usage(log, { timing: true, reasoning: true })
  const calls = []
  const row = { arm, ...cost, calls, toolCalls: cost.calls, passed: false }
  try {
    calls.push(...readFileSync(join(home, 'calls'), 'utf8').trim().split('\n'))
    assert.equal(calls[0], 'help 0')
    assert.ok(calls.length <= (turn ? 200 : 10) && cost.elapsedMs <= 180000)
    Object.assign(row, verify(home), { passed: true })
  } catch (error) {
    console.error(arm, error.message.slice(0, 220))
  }
  results.push(row)
}
assert.equal(new Set(results.map((r) => r.model)).size, 1)
console.log(JSON.stringify(results, null, 2))
