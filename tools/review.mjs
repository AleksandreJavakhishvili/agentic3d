import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { mkdir, readFile } from 'node:fs/promises'
import { tsImport } from 'tsx/esm/api'
const { commands } = await tsImport('../src/commands.ts', import.meta.url)
await mkdir('.local/review', { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ viewport: { width: 1240, height: 840 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  // Capture the command without overwriting the system clipboard or running Native renderer.
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async (value) => {
      window.copied = value
    }
  })
  const origin = 'http://127.0.0.1:' + (process.env.PORT || 4173)
  const state = await (await page.request.get(origin + '/api/state')).json()
  const [first, second, third] = state.shots
  assert.ok(third, 'Load the color study for the comparison test')
  const shot = async (name) => page.screenshot({ path: '.local/review/' + name + '.png' })
  async function checkSelection(render) {
    const { lights, exposure } = render?.scene ?? state.scene
    assert.equal(await page.innerText('#exposure'), (exposure > 0 ? '+' : '') + exposure + ' EV')
    assert.equal(await page.locator('#panels > div').count(), Object.keys(lights).length)
    for (const [name, panel] of Object.entries(lights)) {
      const row = page.locator('#panels > div').filter({ has: page.getByText(name, { exact: true }) })
      const text = await row.innerText()
      for (const spec of [
        panel.color,
        panel.power + ' W',
        panel.size + ' mm',
        panel.position.join(', '),
      ])
        assert.ok(text.includes(spec), spec)
    }
    assert.equal(await page.isVisible('#metrics'), !!render)
    if (render) {
      await page.locator('#photo').evaluate((img) => img.decode())
      assert.equal(await page.getAttribute('#photo', 'src'), '/shots/' + render.id + '.png')
      assert.equal(await page.innerText('#luma'), render.metrics.meanLuma.toFixed(1) + ' / 255')
    }
    await page.click('#copy')
    const copied = await page.evaluate(() => window.copied)
    const match = /^npm run -s x render '([^']+)'$/.exec(copied)
    assert.ok(match)
    const args = commands.render.schema.parse(JSON.parse(match[1]))
    assert.equal(args.revision, state.revision)
    assert.deepEqual(args.changes, { lights, exposure })
  }
  await page.goto(origin)
  await page.waitForSelector('#strip button')
  await checkSelection(first)
  await shot('catalog')
  await page.click('#compare')
  await checkSelection(second)
  await shot('blue')
  await page.keyboard.press('a')
  await checkSelection(first)
  await page.click('#' + third.id)
  await page.click('#a')
  await page.keyboard.press('b')
  await checkSelection(third)
  await page.click('#inspect')
  assert.deepEqual(JSON.parse(await page.locator('pre').innerText()), third.scene)
  const download = page.waitForEvent('download')
  await page.click('#saveGlb')
  const bytes = await readFile(await (await download).path())
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  assert.deepEqual(doc.scenes[0].extras.exploratiumShot.lights, third.scene.lights)
  assert.equal(doc.scenes[0].extras.exploratiumShot.aspect, third.width / third.height)
  assert.ok((await page.getAttribute('#saveGlb', 'href')).includes(third.id))
  await page.keyboard.press('ArrowLeft')
  assert.ok((await page.getAttribute('#saveGlb', 'href')).includes(second.id))
  assert.deepEqual(JSON.parse(await page.locator('pre').innerText()), second.scene)
  await page.click('#inspect')
  await page.click('#orbit')
  await page.waitForSelector('canvas')
  await checkSelection()
  assert.equal(await page.isVisible('#pair'), false)
  await shot('orbit')
  await page.mouse.move(480, 380)
  await page.mouse.down()
  await page.mouse.move(570, 440)
  await page.mouse.up()
  await page.click('#reset')
  await page.setViewportSize({ width: 390, height: 820 })
  await page.waitForSelector('#lighting', { state: 'hidden' })
  await shot('mobile')
  await page.click('#still')
  await page.click('#compare')
  await page.click('#a')
  await page.click('#lights')
  await checkSelection(second)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await shot('mobile-lighting')
  // The study shares one setup. Vary only the browser response to check per-shot lighting.
  const fixture = structuredClone(state)
  const variant = fixture.shots[1]
  variant.scene.exposure = -0.5
  variant.scene.lights = { fill: { color: '#adeeff', size: 12, power: 600, position: [1, -2, 3] } }
  await page.route('**/api/state', (route) => route.fulfill({ json: fixture }))
  await page.reload()
  await page.click('#compare')
  await page.click('#lights')
  await checkSelection(variant)
  await page.keyboard.press('a')
  await checkSelection(first)
  assert.deepEqual(errors, [])
  console.log('Viewer smoke test passed')
} finally {
  await browser.close()
}
