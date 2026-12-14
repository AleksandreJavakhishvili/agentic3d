import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { opticalEngine } from '../src/diamond/analysis.js'
import { cutGeometry, cutSchema } from '../src/diamond/cuts.js'
import { screenCuts, searchShape } from '../src/diamond/search.js'
import { z } from 'zod'

const skip = !process.env.TEST_CORE
test('native and WASM classifications match TypeScript at every sampled pixel', { skip }, () => {
  for (const size of [32, 96]) {
    const meshes = cutSchema.shape.cut.unwrap().options.map((cut) => cutGeometry({ cut }))
    const options = { size, ior: 2.417 }
    const baseline = opticalEngine('typescript').batch(meshes, options)
    for (const backend of ['native', 'wasm'] as const) {
      const maps = opticalEngine(backend).batch(meshes, options)
      for (const [i, map] of maps.entries()) assert.deepEqual(new Uint8Array(map), baseline[i])
    }
  }
})
test('shortlists match across batches and backends', { skip }, () => {
  const options = z.strictObject(searchShape).parse({ size: 16 })
  const baseline = screenCuts({ ...options, optics: 'typescript' }, 2.417)
  for (const optics of ['native', 'wasm'] as const) {
    const actual = screenCuts({ ...options, optics }, 2.417)
    assert.equal(actual.optics, optics)
    assert.deepEqual(actual.best, baseline.best)
  }
})
test(
  'browser worker renders offline, reacts to cut and index changes and resets',
  { skip: skip || !process.env.TEST_CHROME },
  async () => {
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1100, height: 900 } })
      page.on('pageerror', (e) => console.error(e))
      await page.goto(pathToFileURL('../Diamond Live.html').href)
      await page.waitForFunction(
        () => document.querySelector('#status')?.textContent?.includes('384²'),
        null,
        { timeout: 7000 },
      )
      const results = page.locator('strong')
      const initial = await results.allTextContents()
      await page.selectOption('#cut', 'emerald')
      await page.fill('#ior', '1')
      await page.waitForFunction(() => document.querySelectorAll('strong')[1].textContent === '100.00%')
      await page.click('#reset')
      await page.waitForFunction(
        () =>
          document.querySelector('#status')?.textContent?.includes('384²') &&
          document.querySelectorAll('strong')[1].textContent !== '100.00%',
      )
      assert.deepEqual(await results.allTextContents(), initial)
      if (process.env.OPTICS_SCREEN) await page.screenshot({ path: process.env.OPTICS_SCREEN })
    } finally {
      await browser.close()
    }
  },
)
