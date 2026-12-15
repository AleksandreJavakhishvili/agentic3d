// Synchronized WebGL redraw, including one pixel readback. This is not FPS.
import assert from 'node:assert/strict'
import { startTiming, summarize } from '../timing.mjs'
const { browser, results, measurePage } = await startTiming()
async function measure(name) {
  return measurePage(name, async (page, url) => {
    await page.goto(url)
    await page.waitForFunction(() => document.querySelector('output').textContent.includes('triangles'))
    const data = await page.evaluate(() => {
      const input = document.querySelector('input')
      const canvas = document.querySelector('canvas')
      const gl = canvas.getContext('webgl2')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'
      const pixel = new Uint8Array(4)
      const samples = []
      for (let i = -6; i < 30; i++) {
        input.value = String(i * 10 - 110)
        const start = performance.now()
        input.dispatchEvent(new Event('input'))
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
        const elapsed = performance.now() - start
        if (!pixel[3] || gl.getError() !== gl.NO_ERROR) throw Error('Invalid frame')
        if (i >= 0) samples.push(Number(elapsed.toFixed(2)))
      }
      return { renderer, width: canvas.width, height: canvas.height, samples }
    })
    const { samples, ...device } = data
    results.device ??= device
    assert.deepEqual(device, results.device)
    const log = (results.samples[name] ??= [])
    log.push(...samples)
  })
}
try {
  for (const design of ['full', 'subject']) {
    for (const variant of ['exact', 'light', 'light', 'exact']) await measure(design + '-' + variant)
  }
} finally {
  await browser.close()
}
console.log(JSON.stringify(summarize(results), null, 2))
