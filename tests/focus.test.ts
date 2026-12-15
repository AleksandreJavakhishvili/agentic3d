import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { evaluate, openStudio, fitShot, focusCamera, sceneShot, readShot } from '../src/sdk.js'
import { glb } from '../src/glb.js'
import { encodeFrame, traceImage } from '../src/tracer.js'

const card = (x: number, z: number) => ({
  shape: 'box',
  position: [x, 0, z],
  dimensions: [3, 4, 0.1],
  material: 'ink',
})
const scene = evaluate({
  version: 1,
  name: 'Focus chart',
  generator: 'assembly',
  parameters: {},
  parts: { near: card(-3, 10), far: card(3, 0) },
  materials: { ink: { kind: 'matte', color: '#010101', roughness: 1, ior: 1 } },
  lights: {},
  environment: { strength: 1 },
  exposure: 0,
  camera: { eye: [0, 0, 20], target: [0, 0, 10], span: 12 },
}).scene
const options = { width: 120, height: 120, samples: 128, sampler: 'progressive' } as const

test('autofocus measures axial depth and preserves shot and revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'chart',
    scene,
  })
  const report = await studio.call('focus_camera', {
    revision,
    subjects: ['near', 'far'],
    aperture: 3,
    height: 120,
  })
  assert.equal(report.revision, revision)
  assert.ok(Math.abs(report.near - 9.95) < 1e-6)
  assert.ok(Math.abs(report.far - 20.05) < 1e-6)
  assert.ok(Math.abs(report.maxBlurPixels - 10.1) < 1e-6)
  assert.deepEqual(report.changes.camera, { focusDistance: 15, aperture: 3 })
  assert.deepEqual((await studio.call('inspect', {})).scene.camera, scene.camera)
  const frame = evaluate({ ...scene, camera: { ...scene.camera, ...report.changes.camera } })
  assert.throws(() => focusCamera(frame, ['missing'], 2), /Unknown object/)
  const behind = evaluate({ ...scene, camera: { ...scene.camera, eye: [0, 0, 5], target: [0, 0, 0] } })
  assert.throws(() => focusCamera(behind, ['near'], 2), /in front/)
  const fitted = fitShot(sceneShot(frame.scene), frame.model, 0.8)
  assert.ok(Math.abs(fitted.camera.aperture! / fitted.camera.focusDistance! - 0.2) < 1e-9)
  const bytes = await glb(frame)
  assert.deepEqual(readShot(bytes).camera, frame.scene.camera)
})

test('lens packet preserves the old layout at zero aperture and defaults to target depth', () => {
  const frame = evaluate(scene)
  const original = encodeFrame(frame, options)
  frame.scene.camera.aperture = 0
  assert.deepEqual(encodeFrame(frame, options), original)
  frame.scene.camera.aperture = 4
  const packet = encodeFrame(frame, options)
  assert.equal(packet.readUInt32LE(20) - original.readUInt32LE(20), 0x10000000)
  assert.equal(packet.readFloatLE(88), 2)
  assert.equal(packet.readFloatLE(92), 10)
  assert.deepEqual(packet.subarray(104), original.subarray(88))
})

for (const backend of ['cpu', 'metal'] as const) {
  test(
    backend + ' aperture keeps the selected card sharp and defocuses the other',
    {
      skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin'),
    },
    async () => {
      async function edges(focusDistance: number) {
        const frame = evaluate({ ...scene, camera: { ...scene.camera, aperture: 4, focusDistance } })
        const image = PNG.sync.read((await traceImage(frame, { ...options, backend })).png)
        // Average intensity step across the left edge of each card.
        function contrast(x: number) {
          let sum = 0
          for (let y = 54; y < 66; y++) {
            const i = (y * 120 + x) * 4
            sum += image.data[i - 4] - image.data[i]
          }
          return sum / 12
        }
        return [contrast(15), contrast(75)]
      }
      const [a, b] = await edges(9.95),
        [c, d] = await edges(19.95)
      assert.ok(
        a > 70 && d > 70 && Math.abs(b) < a / 3 && Math.abs(c) < d / 3,
        JSON.stringify({ a, b, c, d }),
      )
    },
  )
}
