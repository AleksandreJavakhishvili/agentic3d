import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const url = process.argv[2] || pathToFileURL('release/site/index.html').href
  const page = await browser.newPage({ offline: url.startsWith('file:') })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  for (const width of [320, 390, 820, 1360]) {
    await page.setViewportSize({ width, height: 840 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      String(width),
    )
    for (const alt of ['Red panda', 'Glazed teal', 'Gold openwork']) {
      await page.getByRole('button', { name: 'Next render' }).click()
      const img = page.getByRole('img', { name: new RegExp(alt) })
      await img.evaluate((el) => el.decode())
    }
  }
  await page.evaluate(() => Promise.all([...document.images].map((el) => el.decode())))
  await page.screenshot({ path: 'release/site-preview.png', fullPage: true })
  await page.locator('a[href="drone-park.html"]').click()
  await page.waitForFunction(() => document.querySelector('#status')?.dataset.mode === 'live')
  await page.keyboard.press('p')
  await page.waitForFunction(() => document.querySelector('#replay span')?.textContent === 'Exit replay')
  await page.goto(url)
  await page.locator('a[href="return-trip.html"]').click()
  await page.getByRole('button', { name: 'Watch replay' }).click()
  await page.waitForFunction(() => document.body.dataset.status === 'won', null, { timeout: 30000 })
  assert.deepEqual(errors, [])
  console.log('Gallery and layout passed, Drone Park loaded and Return Trip replay won.')
} finally {
  await browser.close()
}
