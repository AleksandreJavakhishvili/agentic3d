import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { pixelDifference } from '../src/metrics.js'
import { openStudio } from '../src/sdk.js'

test('pixel bounds use strict tolerance while channel statistics include the whole image', () => {
  const a = { width: 3, height: 2, data: Buffer.alloc(24) }
  const b = { ...a, data: Buffer.from(a.data) }
  b.data[3] = 255
  b.data[4] = 1
  b.data[9] = 4
  b.data[18] = 3
  const metrics = pixelDifference(a, b, 1)
  assert.equal(metrics.changed, 2)
  assert.equal(metrics.peak, 4)
  assert.equal(metrics.mse, 26 / 18)
  assert.deepEqual(metrics.bounds, { x: 1, y: 0, width: 2, height: 2 })
  assert.equal(pixelDifference(a, b, 4).bounds, null)
  assert.equal(pixelDifference(a, a).psnrDb, 'Infinity')
  assert.throws(() => pixelDifference(a, { ...b, width: 2 }), /dimensions/)
  assert.throws(() => pixelDifference(a, b, -1), /tolerance/)
})

test(
  'offline review compares saved revisions, conceals escaped labels and preserves gallery history',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const settings = { width: 96, height: 64, samples: 1 }
    const label = '<img src=x onerror=alert(1)>'
    const a = await studio.call('render', { ...settings, label })
    const first = { revision: a.revision, renderId: a.renderId }
    const { revision } = await studio.call('edit', {
      base: a.revision,
      changes: { exposure: -4 },
      label: 'Underexpose',
    })
    const b = await studio.call('render', { ...settings, revision })
    const second = { revision, renderId: b.renderId }
    const compare = (args: { first: typeof first; second: typeof first }) =>
      studio.call('compare_renders', args)
    const review = await compare({ first, second })
    assert.ok(review.metrics.changed > 0)
    assert.equal((await compare({ first, second: first })).metrics.rmse, 0)
    assert.equal((await studio.call('inspect', {})).revision, revision)
    await assert.rejects(
      compare({ first, second: { revision, renderId: first.renderId } }),
      /Unknown render/,
    )
    await assert.rejects(compare({ first, second: { revision, renderId: '../render.png' } }))
    const c = await studio.call('render', { ...settings, width: 128 })
    await assert.rejects(compare({ first, second: { revision, renderId: c.renderId } }), /dimensions/)
    const html = readFileSync(review.path, 'utf8')
    assert.ok(!html.includes(label))
    assert.equal(html, readFileSync((await compare({ first: second, second: first })).path, 'utf8'))
    if (!process.env.TEST_CHROME) return
    const browser = await chromium.launch({ channel: 'chrome' })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(review.path).href)
    assert.equal(await page.locator('img').count(), 2)
    assert.equal(await page.locator('span:visible').count(), 0)
    await page.getByText('Reveal labels').click()
    assert.ok((await page.locator('footer').innerText()).includes(label))
    await page.getByText('Hide labels').click()
    assert.equal(await page.locator('span:visible').count(), 0)
    await page.getByText('Wipe', { exact: true }).click()
    await page.getByRole('slider').press('End')
    assert.equal(await page.locator('main').evaluate((m) => m.style.getPropertyValue('--split')), '100%')
    await page.getByText('Difference ×4').click()
    await page.waitForFunction(() =>
      document
        .querySelector('canvas')!
        .getContext('2d')!
        .getImageData(0, 0, 96, 64)
        .data.some((x, i) => i % 4 !== 3 && x > 0),
    )
    await page.getByText('Side by side').click()
    assert.equal(await page.locator('img:visible').count(), 2)
  },
)
