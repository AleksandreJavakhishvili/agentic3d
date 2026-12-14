import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'
import { evaluate, patch } from '../src/scene.js'
import { packageGame } from '../src/game.js'
import { glb } from '../src/glb.js'
import { readShot } from '../src/shot.js'
import orbit from '../examples/orbit-arcade.json' with { type: 'json' }

test('preview shadow options survive shot exchange and can be cleared independently', async () => {
  const frame = evaluate(orbit)
  const { lights } = frame.scene
  const changed = evaluate(patch(frame.scene, { lights: { key: { previewShadow: null } } }))
  assert.equal(changed.scene.lights.key.previewShadow, null)
  assert.deepEqual(lights.rim, changed.scene.lights.rim)
  assert.deepEqual(lights.key.previewShadow, orbit.lights.key.previewShadow)
  const bytes = await glb(frame)
  assert.deepEqual(readShot(bytes).lights, lights)
  for (const previewShadow of [{ resolution: 32768 }, { strength: -1 }, { radius: 9 }]) {
    assert.throws(() => evaluate({ ...orbit, lights: { key: { ...lights.key, previewShadow } } }))
  }
  const many = Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['light' + i, lights.key]))
  assert.throws(() => evaluate({ ...orbit, lights: many }), /four preview shadow/)
})

function fixture(shadows: boolean) {
  const { deck, pearl } = orbit.parts
  const panel = { power: 75000, size: 30 }
  const positions = [
    [85, 0, 80],
    [-85, 0, 80],
  ]
  return evaluate({
    ...orbit,
    prefabs: undefined,
    instances: undefined,
    parts: {
      deck: { ...deck, material: 'white' },
      pearl: { ...pearl, position: [0, 0, 13], dimensions: [26, 26, 26] },
    },
    physics: {
      ...orbit.physics,
      bodies: { pearl: orbit.physics.bodies.pearl, deck: orbit.physics.bodies.deck },
    },
    game: { ...orbit.game, entities: {}, rules: [] },
    camera: { eye: [0, -0.01, 150], target: [0, 0, 0], span: 100 },
    lights: {
      fill: { ...panel, position: [-85, 0, 80], color: '#ff0000' },
      key: {
        ...panel,
        position: positions[0],
        color: '#0000ff',
        previewShadow: shadows ? { strength: 1 } : null,
      },
    },
    animation: {
      duration: 0.1,
      tracks: [
        { target: 'lights.key.position', keys: positions.map((value, i) => ({ time: i * 0.1, value })) },
      ],
    },
  })
}

test(
  'only the selected panel casts a moving shadow in offline WebGL',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 600 } })
    const errors: string[] = []
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript({ content: 'window.requestAnimationFrame=f=>{window.draw=f;return 1}' })
    async function run(shadows: boolean) {
      const { html } = await packageGame(fixture(shadows), 1)
      await page.goto(pathToFileURL(html).href)
      await page.waitForFunction(() => document.body.dataset.status === 'playing', null, { polling: 50 })
      const clip = await page.locator('canvas').boundingBox()
      assert.ok(clip)
      async function sample() {
        const { width, height, data } = PNG.sync.read(await page.screenshot({ clip: clip! }))
        // Two floor patches at x = +/-22 mm lie beyond the sphere's projected edge.
        return [-1, 1].map((side) => {
          const x = Math.round(width / 2 + side * 0.22 * height),
            y = Math.floor(height / 2)
          const rgb = [0, 0, 0]
          for (let i = -3; i <= 3; i++)
            for (let j = -3; j <= 3; j++) {
              for (let c = 0; c < 3; c++) rgb[c] += data[4 * ((y + i) * width + x + j) + c] / 49
            }
          return rgb
        })
      }
      const before = await sample()
      await page.evaluate(() => {
        const w = window as Window & { draw?: (time: number) => void }
        w.draw!(performance.now() + 200)
        w.draw!(performance.now() + 400)
      })
      return [before, await sample()]
    }
    const off = await run(false),
      on = await run(true)
    assert.deepEqual(errors, [])
    for (const i of [0, 1]) {
      const shadow = on[i][i],
        lit = off[i][i]
      assert.ok(lit[2] - shadow[2] > 40, JSON.stringify({ on, off }))
      assert.ok(shadow[0] >= lit[0] - 10)
      for (const c of [0, 1, 2]) assert.ok(Math.abs(off[i][1 - i][c] - on[i][1 - i][c]) < 3)
    }
  },
)
