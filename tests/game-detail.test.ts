import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import * as T from 'three'
import { detailFlight } from '../examples/sunskip-detail.js'
import { buildMeshes } from '../src/game/meshes.js'
import { updatePositions } from '../src/geometry-update.js'
import { evaluate } from '../src/scene.js'
import { playGame, packageGame } from '../src/game.js'

const frame = detailFlight()
const canvas = () => ({ width: 900, height: 640, dataset: {} as DOMStringMap })
test('per-instance detail follows the perspective camera and parent scale without changing collision or replay data', () => {
  const before = structuredClone(frame.model)
  const world = new T.Scene()
  const { meshes, source, selectDetail } = buildMeshes(world, frame)
  const camera = new T.PerspectiveCamera(54, 900 / 640, 0.08, 550)
  camera.up.set(0, 0, 1)
  camera.position.set(0, 40, 7)
  camera.lookAt(0, 52, 7)
  const screen = canvas()
  const near = meshes.get('ring0')!,
    far = meshes.get('ring1')!
  assert.equal(source('ring0'), source('ring1'))
  selectDetail(camera, screen)
  assert.equal(near.geometry, source('ring0'))
  assert.ok(far.geometry.index!.count < source('ring1').index!.count)
  const parent = new T.Group()
  world.add(parent)
  parent.position.copy(far.position)
  parent.attach(far)
  parent.scale.setScalar(20)
  selectDetail(camera, screen)
  assert.equal(far.geometry, source('ring1'))
  parent.scale.setScalar(1)
  selectDetail(camera, screen)
  assert.notEqual(far.geometry, source('ring1'))
  const input = [{ x: 0, y: 0, ticks: 300 }]
  const exact = evaluate({ ...frame.scene, game: { ...frame.scene.game, detailPixels: undefined } })
  assert.deepEqual(playGame(frame, input), playGame(exact, input))
  assert.deepEqual(frame.model, before)
  const fixed = buildMeshes(new T.Scene(), exact)
  fixed.selectDetail(camera, screen)
  assert.equal(fixed.meshes.get('ring1')!.geometry, fixed.source('ring1'))
})
test('orthographic zoom, pixel ratio and deformation override a reduced mesh', () => {
  const { meshes, source, selectDetail } = buildMeshes(new T.Scene(), frame)
  const camera = new T.OrthographicCamera(-100, 100, 100, -100, 0, 2000)
  camera.position.set(0, -100, 7)
  camera.up.set(0, 0, 1)
  camera.lookAt(0, 0, 7)
  const screen = canvas(),
    ring = meshes.get('ring0')!
  selectDetail(camera, screen)
  const coarse = ring.geometry
  assert.notEqual(coarse, source('ring0'))
  camera.position.y = -300
  selectDetail(camera, screen)
  assert.equal(ring.geometry, coarse)
  camera.zoom = 20
  camera.updateProjectionMatrix()
  selectDetail(camera, screen)
  assert.equal(ring.geometry, source('ring0'))
  camera.zoom = 1
  camera.updateProjectionMatrix()
  selectDetail(camera, { ...screen, width: 10000 })
  assert.equal(ring.geometry, source('ring0'))
  selectDetail(camera, screen)
  assert.equal(ring.geometry, coarse)
  const original = source('ring0')
  updatePositions(original, Array.from(original.getAttribute('position').array))
  selectDetail(camera, screen)
  assert.equal(ring.geometry, original)
  assert.equal(screen.dataset.reducedMeshes, '0')
})
test(
  'adaptive flight switches before the first crossing in a disconnected browser',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { html } = await packageGame(frame, 1)
    const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
    t.after(() => browser.close())
    const page = await browser.newPage({ offline: true, viewport: { width: 900, height: 640 } })
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto(pathToFileURL(html).href)
    page.setDefaultTimeout(10000)
    await page.click('#go')
    await page.waitForSelector('canvas[data-reduced-meshes="4"]')
    await page.waitForSelector('canvas[data-reduced-meshes="3"]')
    assert.match(await page.innerText('#hits'), /0 \/ 18/)
    await page.waitForFunction(() => document.querySelector('#hits')!.textContent!.includes('1 / 18'))
    assert.deepEqual(errors, [])
  },
)

test(
  'offline sandbox observer reports the geometry used by both render passes',
  { skip: !process.env.TEST_CHROME },
  async () => {
    const { default: orbit } = await import('../examples/orbit-arcade.json', { with: { type: 'json' } })
    const { observeGame } = await import('../src/game/observe.js')
    const { scene } = evaluate({
      ...orbit,
      game: { ...orbit.game, detailPixels: 1 },
      shapes: { ...frame.scene.shapes },
      parts: {
        ...orbit.parts,
        detailRing: {
          shape: 'procedural',
          asset: 'hoop',
          material: 'gold',
          position: [0, 0, 30],
          dimensions: [12, 12, 1],
        },
      },
    })
    const options = { width: 400, height: 300, watch: ['detailRing'] }
    const result = await observeGame({ scene, revision: 1 }, options)
    const entry = result.detail!.detailRing
    assert.ok(entry.selectedTriangles < entry.sourceTriangles)
    assert.ok(result.observations.detailRing.visiblePixels > 0)
    const close = await observeGame(
      { scene, revision: 1 },
      {
        ...options,
        changes: { animation: null, camera: { eye: [0, -20, 65], target: [0, 0, 30], span: 14 } },
      },
    )
    assert.equal(close.detail!.detailRing.selectedTriangles, entry.sourceTriangles)
    assert.ok(close.observations.detailRing.visiblePixels > 0)
  },
)
