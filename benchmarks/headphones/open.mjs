// New pages on a warm browser, from disk through the first synchronized frame.
import { startTiming, summarize } from '../timing.mjs'
const { browser, results, measurePage } = await startTiming()
async function open(name) {
  return measurePage(name, async (page, url) => {
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('output')?.textContent.includes('triangles')) return
        observer.disconnect()
        const gl = document.querySelector('canvas').getContext('webgl2')
        const pixel = new Uint8Array(4)
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
        if (pixel[3] && gl.getError() === gl.NO_ERROR) window.firstFrame = performance.now()
      })
      observer.observe(document, { subtree: true, childList: true })
    })
    await page.goto(url)
    await page.waitForFunction(() => window.firstFrame > 0, null, { timeout: 15000 })
    return await page.evaluate(() => Number(window.firstFrame.toFixed(1)))
  })
}
try {
  for (const name of ['full-exact', 'full-light', 'subject-exact', 'subject-light']) {
    await open(name)
    results.samples[name] = []
  }
  for (let i = 0; i < 6; i++) {
    const names = Object.keys(results.samples)
    for (const name of i % 2 ? names.reverse() : names) results.samples[name].push(await open(name))
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify(summarize(results), null, 2))
