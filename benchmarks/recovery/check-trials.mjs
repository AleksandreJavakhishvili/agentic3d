import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { usage } from '../../tools/agent-cost.mjs'
import { run } from '../native-cli.mjs'
import { player } from './setup.mjs'
import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
export const read = (path) => JSON.parse(readFileSync(path))
process.env.AGENTIC3D_WEB_PLAYER = player
const expand = (runs) =>
  runs.flatMap(({ x, y, action = false, ticks }) => Array(ticks).fill([x, y, action]))
async function verify(home, page, scenario) {
  const copy = mkdtempSync(join(tmpdir(), 'rematch-'))
  try {
    cpSync(join(home, 'studio.sqlite'), join(copy, 'studio.sqlite'))
    const root = join(home, 'exports')
    const dirs = readdirSync(root).map((d) => join(root, d))

    const { deliveries, undo } = scenario.prepare(copy, dirs)
    const wins = []
    for (const { revision, expected, dir, previous, best } of deliveries) {
      assert.deepEqual(run(copy, 'inspect', { revision }).scene, expected)
      assert.deepEqual(read(join(dir, 'scene.json')), expected)
      const tape = read(join(dir, 'replay.json')).inputs
      assert.deepEqual(expand(tape), expand(best))
      const old = run(copy, 'replay_game', { revision, inputs: previous })
      assert.notEqual(old.status, 'won')
      const game = run(copy, 'export_game', { revision, winningInputs: tape })
      const file = join(dir, 'game.html')
      assert.equal(digest(file), digest(game.asset))
      assert.equal(digest(join(dir, 'preview.png')), digest(game.png))
      await page.goto(pathToFileURL(file).href + '?renderer=cpu')
      await page.waitForFunction(() => window.agentic3d?.replay)
      const play = (runs) => page.evaluate((r) => window.agentic3d.replay(r), runs)
      assert.equal((await play(previous)).status, old.status)
      const win = await play(tape)
      assert.equal(win.status, 'won')
      for (const key of ['ticks', 'score', 'status']) assert.equal(win[key], game.frame[key])
      wins.push({ revision, ticks: win.ticks, html: digest(file), png: digest(game.png) })
    }

    run(copy, 'restore', { base: undo.base, label: 'Undo', revision: undo.revision })
    assert.deepEqual(run(copy, 'inspect', {}).scene, undo.expected)
    return wins
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
}
export async function checkTrials(scenario) {
  const args = process.argv.slice(3)
  assert.ok(args.length === 8, 'Expected four HOME LOG pairs, old first')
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
        errors: calls.filter((line) => !line.endsWith(' 0')).length,
        passed: false,
      }
      results.push(row)
      try {
        assert.equal(calls[0], 'help 0')
        assert.ok(Number.isInteger(split) && split > 0 && split < calls.length)
        for (const [i, stage] of [calls.slice(0, split), calls.slice(split)].entries()) {
          assert.equal(stage.filter((line) => line === 'edit 0').length, scenario.edits[i])
        }
        row.wins = await verify(home, page, scenario)
        row.passed =
          invocations.every((n) => n > 0 && n <= 10) && data.turnMs.every((ms) => ms <= 180000)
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
}
