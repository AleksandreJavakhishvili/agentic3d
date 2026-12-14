import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { PNG } from 'pngjs'
import { openStudio, sceneSchema } from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import orbit from '../examples/orbit-arcade.json' with { type: 'json' }
import replay from '../examples/replays/orbit-arcade.json' with { type: 'json' }

test('game observer validates the scene and recording before opening a browser', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  await assert.rejects(studio.call('observe_game', {}), /sandbox game/)
  await studio.call('replace', { base: 1, label: 'orbit', scene: sceneSchema.parse(orbit) })
  await assert.rejects(studio.call('observe_game', { watch: ['missing'] }), /Unknown entity/)
  await assert.rejects(
    studio.call('observe_game', { replay: { inputs: [], tick: 1 } }),
    /Expected replay tick/,
  )
  await assert.rejects(studio.call('observe_game', { width: 4000 }))
  await assert.rejects(studio.call('observe_game', { watch: Array(17).fill('deck') }))
})

test(
  'agents distinguish depth occlusion, clipping, game visibility and terminal hold',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'orbit',
      scene: sceneSchema.parse(orbit),
    })
    const options = { revision, width: 600, height: 400, watch: ['pearl', 'mid_sun', 'deck'] }
    const spawn = await studio.call('observe_game', options)
    assert.equal(spawn.tick, 0)
    assert.equal(spawn.observations.pearl.state, 'visible')
    const sun = spawn.observations.mid_sun
    assert.equal(sun.state, 'partial')
    assert.equal(sun.blockers[0].object, 'mid_center')
    assert.ok(sun.metrics && sun.metrics.meanLuma > 0)
    const file = readFileSync(spawn.segmentation)
    assert.equal(sha256(file), spawn.segmentationSha256)
    const meta = JSON.parse(readFileSync(spawn.manifest, 'utf8'))
    const color = Number.parseInt(meta.palette.mid_sun.slice(1), 16)
    const mask = PNG.sync.read(file)
    const pixels = PNG.sync.read(readFileSync(spawn.png))
    assert.ok(pixels.data[2] > 5, 'the mask must not overwrite the backdrop')
    let count = 0
    const { x, y, width, height } = sun.bounds!
    for (let i = 0; i < mask.width * mask.height; i++) {
      if (mask.data.readUIntBE(i * 4, 3) !== color) continue
      count++
      assert.ok(i % mask.width >= x && i % mask.width < x + width)
      assert.ok(Math.floor(i / mask.width) >= y && Math.floor(i / mask.width) < y + height)
    }
    assert.equal(count, sun.visiblePixels)
    assert.equal(count, sun.metrics.pixels)
    const temp = await studio.call('observe_game', {
      ...options,
      watch: ['pearl', 'far', 'edge'],
      changes: {
        animation: null,
        camera: { eye: [0, -0.01, 160], target: [0, 0, 0] },
        parts: {
          roof: { shape: 'box', position: [-58, 0, 22], dimensions: [20, 20, 2], material: 'blue' },
          edge: { shape: 'box', position: [84, 0, 0], dimensions: [12, 12, 12], material: 'coral' },
          far: { shape: 'box', position: [500, 0, 0], dimensions: [10, 10, 10], material: 'blue' },
        },
      },
    })
    assert.ok(temp.temporary)
    assert.equal(temp.observations.far.state, 'outside')
    assert.deepEqual(temp.observations.far.clippedBy, ['right'])
    const edge = temp.observations.edge
    assert.equal(edge.state, 'visible')
    assert.deepEqual(edge.clippedBy, ['right'])
    assert.equal(edge.visibleFraction, 1)
    assert.equal(edge.bounds!.x + edge.bounds!.width, options.width)
    const ball = temp.observations.pearl
    assert.equal(ball.state, 'occluded')
    assert.equal(ball.visiblePixels, 0)
    assert.equal(ball.blockers[0].object, 'roof')
    assert.equal(ball.blockers[0].pixels, ball.projectedPixels)
    assert.equal(ball.metrics, null)
    const end = await studio.call('observe_game', { ...options, replay })
    assert.equal(end.status, 'won')
    assert.ok(end.tick < end.requestedTick)
    assert.equal(end.observations.mid_sun.state, 'hidden')
    assert.equal(end.observations.pearl.color, spawn.observations.pearl.color)
    assert.equal(end.observations.mid_sun.color, sun.color)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 1000, height: 720 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(pathToFileURL(spawn.review).href)
    await page.waitForFunction(() => document.querySelector('#state')?.textContent === 'visible', null, {
      timeout: 5000,
    })
    await page.locator('#ids').click()
    assert.equal(await page.locator('#ids').getAttribute('aria-pressed'), 'true')
    const canvas = page.locator('canvas')
    const rect = (await canvas.boundingBox())!
    let pixel = 0
    while (
      mask.data.readUIntBE(4 * pixel, 3) !== color ||
      mask.data.readUIntBE(4 * (pixel + 1), 3) !== color ||
      mask.data.readUIntBE(4 * (pixel + mask.width), 3) !== color
    )
      pixel++
    const cx = pixel % mask.width,
      cy = Math.floor(pixel / mask.width)
    await canvas.click({
      position: {
        x: ((cx + 0.5) * rect.width) / mask.width,
        y: ((cy + 0.5) * rect.height) / mask.height,
      },
    })
    assert.equal(await page.locator('#object').inputValue(), 'mid_sun')
    assert.match(await page.locator('#details').innerText(), /mid_center/)
    assert.deepEqual(errors, [])
    const after = await studio.call('inspect', {})
    assert.equal(after.revision, revision)
    assert.equal(after.scene.parts!.roof, undefined)
  },
)
