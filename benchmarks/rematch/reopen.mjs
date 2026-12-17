import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../native-cli.mjs'
import { inputs, player, scene, turn } from '../recovery/setup.mjs'

assert.ok(turn, 'Pass --turn for the Switchline fixture')
process.env.AGENTIC3D_WEB_PLAYER = player
const home = mkdtempSync(join(tmpdir(), 'reopen-'))
const size = (value) => Buffer.byteLength(JSON.stringify(value))
try {
  run(home, 'replace', { base: 1, label: 'Original', scene })
  const saved = []
  for (const y of [-0.5, 1]) {
    const receipt = run(home, 'edit', {
      base: 2 + saved.length,
      label: 'Move',
      changes: { parts: { hazard1: { position: [0, y, 4] } } },
      deliver: { winningInputs: saved.length ? 'base' : inputs, retime: 'turn' },
    })
    saved.push({
      ...receipt,
      tape: JSON.parse(readFileSync(receipt.replay)).inputs,
      preview: readFileSync(receipt.png),
    })
  }
  rmSync(join(home, 'exports'), { recursive: true })
  for (const { revision, tape, preview, sha256, frame } of saved) {
    const replay = { revision, inputs: 'base' }
    const request = { revision, winningInputs: 'base' }
    const result = run(home, 'replay_game', replay)
    assert.equal(result.inputsRevision, revision)
    assert.equal(result.status, 'won')
    assert.equal(result.ticks, frame.ticks)
    const game = run(home, 'export_game', request)
    assert.equal(game.inputsRevision, revision)
    assert.equal(game.sha256, sha256)
    assert.deepEqual(readFileSync(game.png), preview)
    assert.deepEqual(JSON.parse(readFileSync(game.replay)).inputs, tape)
    console.log({
      revision,
      ticks: result.ticks,
      inlineBytes: size({ revision, inputs: tape }) + size({ revision, winningInputs: tape }),
      savedBytes: size(replay) + size(request),
    })
  }
  assert.equal(run(home, 'inspect', {}).revision, 4)
} finally {
  rmSync(home, { recursive: true, force: true })
}
