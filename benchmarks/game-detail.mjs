// Run with node --import tsx benchmarks/game-detail.mjs
import { PNG } from 'pngjs'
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
async function measure(name, capture = false) {
  return measurePage(name, async (page, url) => {
    // Drive the real offline package at identical simulation timestamps.
    await page.addInitScript(() => {
      window.requestAnimationFrame = (callback) => {
        window.drawFrame = callback
        return 1
      }
    })
    await page.goto(url)
    return page.evaluate((capture) => {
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
      const ms = (performance.now() - start) / 180
      // Count a separate frame so interception does not affect timings.
      let calls = 0
      for (const key of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
        const original = gl[key].bind(gl)
        gl[key] = (...args) => {
          calls++
          original(...args)
        }
      }
      draw(181)
      return {
        png: capture ? canvas.toDataURL() : undefined,
        calls,
        renderer,
        startup,
        ms,
        choices: [...choices],
        hits: document.querySelector('#hits').textContent,
      }
    }, capture)
  })
}
try {
  results.viewport = viewport
  results.bytes = {}
  results.calls = {}
  const images = {}
  const modes = ['adaptive', 'exact', 'instanced', 'combined']
  for (const name of modes) {
    const frame = detailFlight()
    delete frame.scene.game.instancing
    if (name === 'exact' || name === 'instanced') delete frame.scene.game.detailPixels
    if (name === 'instanced' || name === 'combined') frame.scene.game.instancing = true
    const html = await gamePage(frame, 1)
    await writeFile(join(directory, name + '.html'), html)
    results.bytes[name] = Buffer.byteLength(html)
    results.samples[name] = []
    results.samples[name + 'Startup'] = []
    const { png } = await measure(name, true)
    images[name] = PNG.sync.read(Buffer.from(png.split(',')[1], 'base64')).data
  }
  results.meanAbsoluteByteError = {}
  for (const [original, batched] of [
    ['exact', 'instanced'],
    ['adaptive', 'combined'],
  ]) {
    const a = images[original],
      b = images[batched]
    let sum = 0
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
    results.meanAbsoluteByteError[batched] = sum / a.length
    assert.ok(sum / a.length < 1, 'mean absolute channel error ' + sum / a.length)
  }
  for (let i = 0; i < 6; i++) {
    for (const name of modes) {
      const { renderer, choices, ms, hits, startup, calls } = await measure(name)
      assert.match(hits, /1 \/ 18/)
      if (name === 'adaptive' || name === 'combined')
        assert.ok(choices.includes(4) && choices.includes(3))
      else assert.deepEqual(choices, [0])
      results.calls[name] = calls
      results.renderer = renderer
      results.samples[name + 'Startup'].push(Number(startup.toFixed(2)))
      results.samples[name].push(Number(ms.toFixed(3)))
    }
    modes.reverse()
  }
  assert.ok(results.calls.instanced > 0 && results.calls.instanced < results.calls.exact)
  console.log(JSON.stringify(summarize(results), null, 2))
} finally {
  await browser.close()
  await rm(directory, { recursive: true, force: true })
}
