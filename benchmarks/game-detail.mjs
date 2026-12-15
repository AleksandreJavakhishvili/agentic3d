// Run with node --import tsx benchmarks/game-detail.mjs
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detailFlight } from '../examples/sunskip-detail.ts'
import { gamePage } from '../src/game.ts'
import { startTiming, summarize } from './timing.mjs'

const directory = await mkdtemp(join(tmpdir(), 'sunskip-'))
const viewport = { width: 900, height: 640 }
const { browser, results, measurePage } = await startTiming(directory, { offline: true, viewport })
async function measure(name) {
  return measurePage(name, async (page, url) => {
    // Drive the real offline package at identical simulation timestamps.
    await page.addInitScript(() => {
      window.requestAnimationFrame = (callback) => {
        window.drawFrame = callback
        return 1
      }
    })
    await page.goto(url)
    return page.evaluate(() => {
      const canvas = document.querySelector('canvas')
      const gl = canvas.getContext('webgl2')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'
      const pixel = new Uint8Array(4)
      const choices = new Set()
      const draw = (i) => {
        window.drawFrame(1000 + (i * 1000) / 60)
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
        if (!pixel[3] || gl.getError() !== gl.NO_ERROR) throw Error('Invalid flight frame')
        choices.add(Number(canvas.dataset.reducedMeshes ?? 0))
      }
      draw(-11)
      const startup = performance.now()
      for (let i = -10; i <= 0; i++) draw(i)
      document.querySelector('#go').click()
      const start = performance.now()
      for (let i = 1; i <= 180; i++) draw(i)
      return {
        renderer,
        startup,
        ms: (performance.now() - start) / 180,
        choices: [...choices],
        hits: document.querySelector('#hits').textContent,
      }
    })
  })
}
try {
  results.viewport = viewport
  results.bytes = {}
  const modes = ['adaptive', 'exact']
  for (const name of modes) {
    const frame = detailFlight()
    if (name === 'exact') delete frame.scene.game.detailPixels
    const html = await gamePage(frame, 1)
    await writeFile(join(directory, name + '.html'), html)
    results.bytes[name] = Buffer.byteLength(html)
    results.samples[name] = []
    results.samples[name + 'Startup'] = []
    await measure(name)
  }
  for (let i = 0; i < 6; i++) {
    for (const name of modes) {
      const { renderer, choices, ms, hits, startup } = await measure(name)
      assert.match(hits, /1 \/ 18/)
      if (name === 'adaptive') assert.ok(choices.includes(4) && choices.includes(3))
      else assert.deepEqual(choices, [0])
      results.renderer = renderer
      results.samples[name + 'Startup'].push(Number(startup.toFixed(2)))
      results.samples[name].push(Number(ms.toFixed(3)))
    }
    modes.reverse()
  }
  console.log(JSON.stringify(summarize(results), null, 2))
} finally {
  await browser.close()
  await rm(directory, { recursive: true, force: true })
}
