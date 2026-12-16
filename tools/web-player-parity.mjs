import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const cli = 'native-agent/target/debug/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const wasm = 'native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm'
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const browser = await chromium.launch({ channel: 'chrome' })
const dir = mkdtempSync(join(tmpdir(), 'web-player-'))
const env = { ...process.env, AGENTIC3D_HOME: dir, AGENTIC3D_WEB_PLAYER: wasm, PATH: '' }
function call(name, args) {
  const input =
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n'
  return JSON.parse(execFileSync(cli, [], { env, input, maxBuffer: 5000000 })).result
}
async function compareFrame(page, png) {
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = document.querySelector('canvas')
    if (image.width !== canvas.width || image.height !== canvas.height) throw Error('Preview size mismatch')
    const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')
    ctx.drawImage(image, 0, 0)
    const pixels = (c) => c.getImageData(0, 0, image.width, image.height).data
    const actual = pixels(canvas.getContext('2d')),
      preview = pixels(ctx)
    let total = 0
    for (let i = 0; i < actual.length; i++) total += Math.abs(actual[i] - preview[i])
    return total / (image.width * image.height * 3)
  }, png)
}
try {
  const listed = (player) =>
    JSON.parse(execFileSync(cli, ['help'], { env: { ...env, AGENTIC3D_WEB_PLAYER: player } })).tools.some(
      (t) => t.name === 'export_game',
    )
  assert.equal(listed(''), false)
  assert.equal(listed(wasm), true)
  assert.equal(call('export_game', {}).isError, true)
  const page = await browser.newPage({ offline: true })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  for (const name of ['orchard', 'tempo', 'prism-lock', 'glide-relay']) {
    const file = 'examples/' + name + '.json'
    const scene = read(file)
    const { inputs } = read('examples/replays/' + name + '.json')
    const expected = JSON.parse(
      execFileSync(cli, ['replay_game', '-'], {
        input: JSON.stringify({ scene: read(file), inputs }),
      }),
    )
    let source = { scene }
    if (name === 'orchard') {
      const saved = call('replace', { base: 1, label: 'Game', scene, select: [] })
      source = { revision: JSON.parse(saved.content[0].text).revision, changes: { name: 'Review copy' } }
      for (const invalid of [
        { scene },
        { winningInputs: [] },
        { winningInputs: [{ ticks: 1, x: 0, y: 0 }] },
        { player: wasm },
        { output: 'file.html' },
      ]) {
        assert.equal(call('export_game', { ...source, ...invalid }).isError, true)
      }
      assert.ok(!readdirSync(dir).includes('exports'))
      const initial = JSON.parse(
        execFileSync(cli, ['export_game', '-'], { env, input: JSON.stringify(source) }),
      )
      assert.equal(initial.frame.ticks, 0)
      assert.equal(initial.revision, 2)
      const savedScene = JSON.parse(call('inspect', { revision: 2 }).content[0].text).scene
      assert.equal(savedScene.name, scene.name)
    }
    const exported = call('export_game', { ...source, winningInputs: inputs })
    assert.ok(!exported.isError, exported.content[0].text)
    const receipt = JSON.parse(exported.content[0].text)
    const output = receipt.asset
    const bytes = readFileSync(output)
    assert.equal(bytes.length, receipt.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), receipt.sha256)
    assert.equal(exported.content[1].data, readFileSync(receipt.png).toString('base64'))
    assert.deepEqual(receipt.frame, { status: expected.status, ticks: expected.ticks, score: expected.score })
    await page.goto(pathToFileURL(output).href)
    await page.waitForFunction(() => !document.querySelector('output').textContent.includes('Loading'))
    assert.equal(await page.locator('output').textContent(), '')
    const result = await page.evaluate((commands) => window.agentic3d.replay(commands), inputs)
    for (const key of ['events', 'status', 'ticks', 'score'])
      assert.deepEqual(result[key], expected[key], name + ' ' + key)
    for (const [body, center] of Object.entries(expected.centersMm)) {
      center.forEach((v, i) => assert.ok(Math.abs(result.centersMm[body][i] - v) < 1e-6, name + ' ' + body))
    }
    await assert.rejects(
      page.evaluate(() => window.agentic3d.replay([{ x: 2, y: 0, ticks: 1 }])),
      /Expected axes/,
    )
    assert.deepEqual(await page.evaluate(() => window.agentic3d.report()), result)
    assert.equal(await page.title(), source.changes?.name ?? scene.name)
    const error = await compareFrame(page, exported.content[1].data)
    console.log(name, result.status, result.ticks, result.score, 'mean channel error', error)
    assert.ok(error < 0.1)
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
  rmSync(dir, { recursive: true, force: true })
}
