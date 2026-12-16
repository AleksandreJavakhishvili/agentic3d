// Run from the repository root after building the release CLI and Rust addon.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import { readFileSync } from 'node:fs'
import { timeAction } from '../../src/game/time-action.ts'
import { evaluate } from '../../src/scene.ts'

const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const scene = read('examples/glide-relay.json')
const frame = evaluate(scene)
const options = {
  ...read('examples/replays/glide-relay.json'),
  press: 2,
  from: 426,
  through: 445,
  substeps: [4],
  payloads: [{ glider: 1.02 }],
}
const input = JSON.stringify({ scene, ...options })
const cli = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const runs = {
  cli: () =>
    JSON.parse(execFileSync(cli, ['time_action', '-'], { input, env: { ...process.env, PATH: '' } })),
  sdk: () => timeAction(frame, options),
}
const expected = await runs.sdk()
assert.equal(expected.selected, 428)
assert.deepEqual(runs.cli(), expected)
const samples = { cli: [], sdk: [] }
for (let i = 0; i < 10; i++) {
  for (const name of i % 2 ? ['cli', 'sdk'] : ['sdk', 'cli']) {
    const start = performance.now()
    const result = await runs[name]()
    samples[name].push(performance.now() - start)
    assert.deepEqual(result, expected)
  }
}
function median(values) {
  const ordered = values.toSorted((a, b) => a - b)
  return (ordered[4] + ordered[5]) / 2
}
const cliMs = median(samples.cli),
  sdkMs = median(samples.sdk)
console.log(
  JSON.stringify(
    {
      processor: cpus()[0].model,
      node: process.version,
      platform: process.platform,
      shared: expected.shared,
      selected: expected.selected,
      simulations: (1 + expected.tested) * expected.levels.length,
      cliMs,
      sdkMs,
      ratio: sdkMs / cliMs,
      samples,
    },
    null,
    2,
  ),
)
