import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ offline: true, viewport: { width: 960, height: 600 } })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(new URL('../../Crash/index.html', import.meta.url).href)
  const timeout = { timeout: 60000 }
  await page.waitForFunction(() => document.body.dataset.tick === '0', null, timeout)
  const stats = () =>
    page.evaluate(() =>
      ['hit', 'crush', 'work', 'failed'].map((id) => Number(document.getElementById(id)!.textContent)),
    )
  const depths: number[] = []
  for (const key of ['2', '1', '3']) {
    await page.keyboard.press(key)
    await page.waitForFunction(() => document.body.dataset.tick === '0', null, timeout)
    await page.keyboard.down('w')
    await page.waitForFunction(() => Number(document.body.dataset.tick) >= 560, null, timeout)
    await page.keyboard.up('w')
    const values = await stats()
    assert.ok(values.slice(0, 3).every((v) => v > 0))
    depths.push(values[1])
    console.log(
      JSON.stringify({
        lane: key,
        impactKmh: values[0],
        crushCm: values[1],
        workKJ: values[2],
        failed: values[3],
      }),
    )
    if (key === '1') {
      assert.ok(values[3] > 0)
      await page.keyboard.press('p')
      await page.keyboard.press('b')
      await page.waitForFunction(
        () => document.querySelector('#mode')?.textContent === 'PAUSED',
        null,
        timeout,
      )
      assert.ok(await page.locator('#legend').isVisible())
      await page.keyboard.press('b')
    }
    if (key !== '3') {
      await page.keyboard.press('v')
      await page.waitForFunction(
        () => document.querySelector('#mode')!.textContent === 'REPLAY END',
        null,
        timeout,
      )
      assert.deepEqual(await stats(), values)
    }
  }
  assert.ok(depths[0] < depths[1] && depths[0] < depths[2])
  await page.keyboard.press('r')
  await page.waitForFunction(() => document.body.dataset.tick === '0', null, timeout)
  await page.keyboard.down('s')
  await page.waitForFunction(
    () => document.querySelector('#region')?.textContent === 'REAR CM',
    null,
    timeout,
  )
  await page.keyboard.up('s')
  const [impactKmh, crushCm, workKJ] = await stats()
  assert.ok(impactKmh > 0 && crushCm > 0 && workKJ > 0)
  console.log(JSON.stringify({ reverse: true, impactKmh, crushCm, workKJ }))
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
