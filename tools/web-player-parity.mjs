import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const cli = 'native-agent/target/debug/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const wasm = 'native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm'
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const browser = await chromium.launch({ channel: 'chrome' })
const dir = mkdtempSync(join(tmpdir(), 'web-player-'))
try {
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  for (const name of ['orchard', 'tempo', 'prism-lock', 'glide-relay']) {
    const file = 'examples/' + name + '.json'
    const output = join(dir, name + '.html')
    const { inputs } = read('examples/replays/' + name + '.json')
    const expected = JSON.parse(execFileSync(cli, ['replay_game', '-'], {
      input: JSON.stringify({ scene: read(file), inputs })
    }))
    execFileSync(cli, ['package_web', file, wasm, output])
    await page.goto(pathToFileURL(output).href)
    await page.waitForFunction(() => !document.querySelector('output').textContent.includes('Loading'))
    assert.equal(await page.locator('output').textContent(), '')
    const result = await page.evaluate(commands => window.agentic3d.replay(commands), inputs)
    for (const key of ['events', 'status', 'ticks', 'score']) assert.deepEqual(result[key], expected[key], name + ' ' + key)
    for (const [body, center] of Object.entries(expected.centersMm)) {
      center.forEach((v,i) => assert.ok(Math.abs(result.centersMm[body][i]-v)<1e-6, name+' '+body))
    }
    await assert.rejects(page.evaluate(() => window.agentic3d.replay([{x:2,y:0,ticks:1}])), /Expected axes/)
    assert.deepEqual(await page.evaluate(() => window.agentic3d.report()), result)
    console.log(name, result.status, result.ticks, result.score)
    await page.keyboard.press('r')
    await page.keyboard.down('ArrowRight')
    await page.waitForFunction(() => window.agentic3d.report().ticks >= 5)
    await page.keyboard.up('ArrowRight')
    await page.keyboard.press('p')
    const snapshot = () => page.evaluate(() => window.agentic3d.report())
    const paused = await snapshot()
    assert.ok(paused.ticks < expected.ticks)
    await page.waitForTimeout(100)
    assert.deepEqual(await snapshot(), paused)
    assert.deepEqual(errors, [])
  }
} finally {
  await browser.close()
  rmSync(dir, { recursive:true, force:true })
}
