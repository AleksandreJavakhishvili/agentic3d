import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
await mkdir('.local/review', { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ viewport: { width: 1240, height: 840 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  await page.goto('http://127.0.0.1:' + (process.env.PORT || 4173))
  await page.waitForSelector('#strip button')
  const shot = async (name) => page.screenshot({ path: '.local/review/' + name + '.png' })
  await page.locator('#photo').evaluate((img) => img.decode())
  await shot('catalog')
  await page.getByText('Ice blue', { exact: true }).first().click()
  await page.locator('#photo').evaluate((img) => img.decode())
  await shot('blue')
  await page.click('#inspect')
  assert.match(await page.locator('pre').innerText(), /#bce4ff/i)
  await page.click('#inspect')
  await page.click('#orbit')
  await page.waitForSelector('canvas')
  await shot('orbit')
  await page.mouse.move(480, 380)
  await page.mouse.down()
  await page.mouse.move(570, 440)
  await page.mouse.up()
  await page.click('#reset')
  await page.setViewportSize({ width: 390, height: 820 })
  await shot('mobile')
  assert.deepEqual(errors, [])
  console.log('Viewer smoke test passed')
} finally {
  await browser.close()
}
