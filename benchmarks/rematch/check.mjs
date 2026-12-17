import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usage } from '../../tools/agent-cost.mjs'
import { run } from '../native-cli.mjs'
import { inputs, player, scene, turn, revised } from '../recovery/setup.mjs'
import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const read = (path) => JSON.parse(readFileSync(path))
process.env.AGENTIC3D_WEB_PLAYER = player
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
const expand = (runs) =>
  runs.flatMap(({ x, y, action = false, ticks }) => Array(ticks).fill([x, y, action]))
const final = structuredClone(revised)
final.parts.hazard1.position = [0, 1, 4]
const solutions = [inputs]
async function verify(home, page) {
  const copy = mkdtempSync(join(tmpdir(), 'rematch-'))
  try {
    cpSync(join(home, 'studio.sqlite'), join(copy, 'studio.sqlite'))
    assert.deepEqual(run(copy, 'inspect', { revision: 2 }).scene, scene)
    assert.equal(run(copy, 'inspect', {}).revision, 4)
    const root = join(home, 'exports')
    const dirs = readdirSync(root).map((d) => join(root, d))
    assert.equal(dirs.length, 2)
    const wins = []
    for (const [revision, expected] of [
      [3, revised],
      [4, final],
    ]) {
      assert.deepEqual(run(copy, 'inspect', { revision }).scene, expected)
      const dir = dirs.find(
        (d) =>
          read(join(d, 'scene.json')).parts.hazard1.position[1] === expected.parts.hazard1.position[1],
      )
      assert.deepEqual(read(join(dir, 'scene.json')), expected)
      const previous = solutions[revision - 3]
      assert.equal(run(copy, 'replay_game', { revision, inputs: previous }).status, 'lost')
      const best = (solutions[revision - 2] ??= nearest(copy, revision, previous))
      const tape = read(join(dir, 'replay.json')).inputs
      assert.deepEqual(expand(tape), expand(best))
      const game = run(copy, 'export_game', { revision, winningInputs: tape })
      const file = join(dir, 'game.html')
      assert.equal(digest(file), digest(game.asset))
      assert.equal(digest(join(dir, 'preview.png')), digest(game.png))
      await page.goto(pathToFileURL(file).href + '?renderer=cpu')
      await page.waitForFunction(() => window.agentic3d?.replay)
      const play = (runs) => page.evaluate((r) => window.agentic3d.replay(r), runs)
      assert.equal((await play(previous)).status, 'lost')
      const win = await play(tape)
      assert.equal(win.status, 'won')
      for (const key of ['ticks', 'score', 'status']) assert.equal(win[key], game.frame[key])
      wins.push({ revision, ticks: win.ticks, html: digest(file), png: digest(game.png) })
    }
    run(copy, 'restore', { base: 4, label: 'Undo', revision: 3 })
    assert.deepEqual(run(copy, 'inspect', {}).scene, revised)
    return wins
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
}
const args = process.argv.slice(3)
assert.ok(turn && args.length === 8, 'Expected --turn and four HOME LOG pairs, old first')
const results = []
const browser = await chromium.launch({ channel: 'chrome' })
try {
  while (args.length) {
    const [home, log] = args.splice(0, 2)
    const data = await usage(log, { timing: true, perTurn: true, reasoning: true, expectedTurns: 2 })
    const calls = readFileSync(join(home, 'calls'), 'utf8').trim().split('\n')
    const split = Number(readFileSync(join(home, 'first-count'), 'utf8'))
    const invocations = [split, calls.length - split]
    const page = await browser.newPage({ offline: true })
    const operations = calls.map((line) => line.split(' ')[0])
    const row = {
      build: results.length < 2 ? 'prior' : 'updated',
      ...data,
      invocations,
      operations,
      passed: false,
    }
    results.push(row)
    try {
      assert.equal(calls[0], 'help 0')
      assert.ok(Number.isInteger(split) && split > 0 && split < calls.length)
      for (const stage of [calls.slice(0, split), calls.slice(split)]) {
        assert.equal(stage.filter((line) => line === 'edit 0').length, 1)
      }
      row.wins = await verify(home, page)
      row.passed = invocations.every((n) => n > 0 && n <= 10) && data.turnMs.every((ms) => ms <= 180000)
    } catch (error) {
      console.error(error)
      process.exitCode = 1
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
assert.equal(new Set(results.map((row) => row.model)).size, 1)
console.log(JSON.stringify(results, null, 2))
if (results.some((row) => !row.passed)) process.exitCode = 1
