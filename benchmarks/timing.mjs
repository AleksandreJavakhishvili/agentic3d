import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

export async function startTiming(directory = process.argv[2], options = {}) {
  if (!directory) throw Error('Pass the output directory from detail.ts')
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  const results = { browser: browser.version(), samples: {} }
  async function measurePage(name, measure) {
    const page = await browser.newPage({ viewport: { width: 800, height: 800 }, ...options })
    try {
      return await measure(page, pathToFileURL(resolve(directory, name + '.html')).href)
    } finally {
      await page.close()
    }
  }
  return { browser, results, measurePage }
}

export function summarize(results) {
  const medianMs = Object.fromEntries(
    Object.entries(results.samples).map(([key, values]) => {
      const sorted = [...values].sort((a, b) => a - b)
      const mid = sorted.length / 2
      return [key, Number(((sorted[Math.ceil(mid) - 1] + sorted[Math.floor(mid)]) / 2).toFixed(2))]
    }),
  )
  return { ...results, medianMs }
}
