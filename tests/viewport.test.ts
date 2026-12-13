import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { build } from 'vite'
import example from '../examples/allegra.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import type { Frame, Scene } from '../src/types.js'

test(
  'Chrome preview reflects oriented panels and samples the rotated studio',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const bundle = await build({
      configFile: false,
      logLevel: 'error',
      build: {
        write: false,
        lib: { entry: 'src/viewport.ts', name: 'preview', formats: ['iife'] },
      },
    })
    const output = Array.isArray(bundle) ? bundle[0] : bundle
    assert.ok('output' in output)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await page.setContent('<div style="width:100px;height:100px"></div>')
    await page.addScriptTag({ content: output.output[0].code })

    const render = (frame: Frame) =>
      page.evaluate((frame) => {
        const host = document.querySelector('div')!
        const { preview } = window as unknown as { preview: typeof import('../src/viewport.js') }
        const view = preview.viewport(host, frame)
        const gl = host.querySelector('canvas')!.getContext('webgl2')!
        const pixels = new Uint8Array(100 * 100 * 4)
        gl.readPixels(0, 0, 100, 100, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        const result = [
          [50, 50],
          [70, 50],
          [50, 70],
        ].map(([x, y]) => {
          const offset = 4 * (100 * y + x)
          return Array.from(pixels.slice(offset, offset + 3))
        })
        view.dispose()
        gl.getExtension('WEBGL_lose_context')?.loseContext()
        return result
      }, frame)

    // Each pixel spans 0.1 mm. The front reflection is red and the exit ray sees green.
    const panel = {
      position: [0, 0, 6],
      size: 6,
      height: 1,
      power: 45,
      color: '#ff0000',
    } satisfies Scene['lights'][string]
    const slab = evaluate({
      ...example,
      generator: 'assembly',
      parts: { slab: { shape: 'box', dimensions: [8, 8, 1], position: [0, 0, 0], material: 'stone' } },
      camera: { eye: [0, 0, 10], target: [0, 0, 0], span: 10 },
      environment: { strength: 0 },
      lights: {
        front: panel,
        back: { ...panel, position: [0, 0, -6], power: 6, color: '#00ff00', roll: 90 },
      },
    })
    const [center, horizontal, vertical] = await render(slab)
    assert.deepEqual(errors, [])
    assert.ok(center[0] > 120 && center[1] > 120)
    assert.ok(horizontal[0] > 120 && horizontal[1] < 60)
    assert.ok(vertical[1] > 120 && vertical[0] < 60)
    slab.scene.lights = { front: { ...panel, position: [2, 0, 6], target: [2, 0, 0], roll: 90 } }
    const [dark, shifted] = await render(slab)
    assert.deepEqual(dark, [0, 0, 0])
    assert.ok(shifted[0] > 120)

    slab.scene.lights.front.power /= 4
    slab.scene.lights.far = { ...panel, position: [0, 0, 8], color: '#0000ff' }
    const [blue, dim] = await render(slab)
    assert.ok(blue[2] > 120)
    assert.ok(dim[0] > 0 && dim[0] < shifted[0] && dim[2] < 30)
    slab.scene.lights.front.target = [2, 0, 8]
    const [, reversed] = await render(slab)
    assert.deepEqual(reversed, blue)

    slab.scene.lights = {}
    slab.scene.camera.eye = [5, -10, 7]
    for (const material of ['stone', 'metal']) {
      slab.model.objects.slab.material = material
      slab.scene.environment = { strength: 0 }
      assert.deepEqual((await render(slab))[0], [0, 0, 0])
      slab.scene.environment = { strength: 1 }
      const original = await render(slab)
      slab.scene.environment.yaw = 61
      assert.notDeepEqual((await render(slab))[0], original[0])
    }
    assert.deepEqual(errors, [])
  },
)
