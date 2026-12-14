import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { offlineScript } from '../src/offline.js'

test(
  'offline GPU wind tracers advect, wrap and render across the park',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const content = await offlineScript(new URL('../src/surfaces/particles.ts', import.meta.url))
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    await page.addScriptTag({ content })
    const result = await page.evaluate(() => {
      const { Agentic3D } = window as unknown as {
        Agentic3D: typeof import('../src/surfaces/particles.js')
      }
      const canvas = document.createElement('canvas')
      const particles = Agentic3D.createParticles(canvas, 512, 0)
      const initial = Array.from(particles.read())
      particles.step([0, 0, 8], 1)
      const calm = Array.from(particles.read())
      particles.step([4, -3], 0.5)
      const first = Array.from(particles.read())
      canvas.width = 256
      canvas.height = 160
      particles.step([-3, 4], 0.25)
      const second = Array.from(particles.read())

      const gl = canvas.getContext('webgl2')!
      const pixels = new Uint8Array(256 * 160 * 4)
      gl.readPixels(0, 0, 256, 160, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      const quadrants = [0, 0, 0, 0]
      let navy = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 1] > 70) quadrants[Number(i % 1024 >= 512) + 2 * Number(i >= pixels.length / 2)]++
        if (pixels[i] < 10 && pixels[i + 1] < 20 && pixels[i + 2] > 20 && pixels[i + 2] < 35) navy++
      }
      particles.dispose()
      particles.dispose()
      const replay = Agentic3D.createParticles(canvas, 512, 0)
      const seeded = Array.from(replay.read())
      replay.dispose()
      return { initial, calm, first, second, seeded, quadrants, navy, error: gl.getError() }
    })
    assert.equal(result.error, 0)
    assert.equal(result.initial.length, 1024)
    assert.deepEqual(result.initial, result.seeded)
    assert.deepEqual(result.initial, result.calm)
    assert.ok(result.navy > (256 * 160) / 2)
    assert.ok(result.quadrants.every((n) => n > 50))

    // Compare each ping-pong destination to a double-precision reference.
    for (const [before, after, wx, wy, dt] of [
      [result.initial, result.first, 4, -3, 0.5],
      [result.first, result.second, -3, 4, 0.25],
    ] as const) {
      let wraps = 0
      for (let i = 0; i < before.length; i += 2) {
        const x = before[i] + dt * (wx + 1.2 * Math.sin((4 * Math.PI * before[i + 1]) / 40))
        const y = before[i + 1] + dt * (wy + 1.2 * Math.sin((6 * Math.PI * before[i]) / 64))
        if (x < 0 || x >= 64 || y < 0 || y >= 40) wraps++
        assert.ok(Math.abs(after[i] - ((x + 64) % 64)) < 0.001)
        assert.ok(Math.abs(after[i + 1] - ((y + 40) % 40)) < 0.001)
      }
      assert.ok(wraps > 0)
    }
  },
)
