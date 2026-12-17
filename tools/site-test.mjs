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
  assert.equal(await page.locator('#sculta tbody tr').count(), 5)
  assert.equal(await page.locator('#compare table').count(), 6)
  for (const width of [320, 390, 820, 1360]) {
    await page.setViewportSize({ width, height: 840 })
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      String(width),
    )
    for (const id of ['squat', 'portrait', 'songbird', 'rover', 'gesture']) {
      const button = page.locator(`[aria-controls="${id}"]`)
      await button.click()
      assert.equal(await button.getAttribute('aria-pressed'), 'true')
      assert.equal(await page.locator('.pair:visible').count(), 1)
      assert.ok(await page.locator('#' + id).isVisible())
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        id + ' ' + width,
      )
      if (width === 820 && ['gesture', 'squat'].includes(id)) {
        await page.locator('#' + id + ' video').evaluate(async (el) => {
          await el.play()
          el.pause()
          if (el.videoWidth !== 1080) throw Error('Wrong video source')
        })
      }
    }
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
