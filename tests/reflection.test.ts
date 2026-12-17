import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { evaluate } from '../src/scene.js'
import { traceImage } from '../src/tracer.js'
import { pixelDifference } from '../src/metrics.js'
import study from '../examples/metal-study.json' with { type: 'json' }

const light = { position: [5, 0, 10], target: [5, 0, 0], size: 4, power: 16 * Math.PI, color: '#ffffff' }
const mirror = {
  ...study,
  parts: { plate: { shape: 'box', material: 'silver', dimensions: [20, 20, 2], position: [0, 0, -1] } },
  materials: { silver: { kind: 'metal', color: '#ffffff', roughness: 0.5 } },
  camera: { eye: [0, 0, 30], target: [0, 0, 0], span: 0.02 },
  lights: { key: light },
}
// Independent midpoint integration over a unit-radiance panel above
// a white conductor at normal incidence. No indirect lighting.
function expectedValue(roughness: number) {
  const divisions = 160
  const step = 4 / divisions
  const alpha2 = roughness ** 4
  let total = 0
  for (let i = 0; i < divisions; i++)
    for (let j = 0; j < divisions; j++) {
      const x = 3 + (i + 0.5) * step,
        y = -2 + (j + 0.5) * step
      const r2 = x * x + y * y + 100
      const c = 10 / Math.sqrt(r2)
      const D = alpha2 / (Math.PI * (1 + ((alpha2 - 1) * (1 + c)) / 2) ** 2)
      const masking = 2 / (1 + Math.sqrt(1 + alpha2 * (1 / (c * c) - 1)))
      total += ((((D * masking) / 4) * c) / r2) * step * step
    }
  return displayValue(total, 0)
}
function displayValue(radiance: number, exposure: number) {
  const v = radiance * 0.73 * 2 ** exposure
  const display = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)
  return 255 * (display <= 0.0031308 ? 12.92 * display : 1.055 * display ** (1 / 2.4) - 0.055)
}
for (const backend of ['metal', 'cpu'] as const) {
  for (const { samples, dispersion, indices } of [
    { samples: 1, dispersion: 0, indices: [1.5, 1.5, 1.5] },
    // Four samples visit red twice, so each band needs its own normalization.
    { samples: 4, dispersion: 0.2, indices: [1.4, 1.5, 1.6] },
  ]) {
    test(
      `${backend} split matches normal-incidence Fresnel at ${samples} spp with dispersion ${dispersion}`,
      { skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin') },
      async () => {
        const exposure = 2
        // The reflected ray sees a unit-radiance panel. Black glass absorbs all transmission.
        const frame = evaluate({
          ...mirror,
          exposure,
          parts: { plate: { ...mirror.parts.plate, material: 'glass' } },
          materials: { glass: { kind: 'glass', color: '#000000', roughness: 0, ior: 1.5, dispersion } },
          lights: { key: { ...light, position: [0, 0, 10], target: [0, 0, 0] } },
        })
        const width = 16,
          height = 16
        const image = await traceImage(frame, { backend, width, height, samples, sampler: 'split' })
        assert.equal(image.backend, backend)
        assert.equal(image.sampler, 'split')
        assert.equal(image.sampling.total, width * height * samples)
        const { data } = PNG.sync.read(image.png)
        for (const [channel, n] of indices.entries()) {
          const reflectance = ((n - 1) / (n + 1)) ** 2
          const expected = displayValue(reflectance, exposure)
          for (let i = channel; i < data.length; i += 4) {
            assert.ok(
              Math.abs(data[i] - expected) <= 1,
              `pixel ${Math.floor(i / 4)} channel ${channel}: ${data[i]} vs ${expected}`,
            )
          }
        }
      },
    )
  }
  test(
    backend + ' preserves unit radiance through eight index-matched interfaces at one sample',
    { skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin') },
    async () => {
      const frame = evaluate({
        ...mirror,
        materials: { clear: { kind: 'glass', color: '#ffffff', ior: 1, roughness: 0 } },
        parts: Object.fromEntries(
          // The off-axis pane at z=0 keeps the automatic floor below the emitter.
          [0, 4, 8, 12, 16].map((z) => [
            'pane' + z,
            { shape: 'box', material: 'clear', dimensions: [10, 10, 1], position: [z ? 0 : 12, 0, z] },
          ]),
        ),
        lights: { key: { ...light, position: [0, 0, 1], target: [0, 0, 2] } },
      })
      const image = await traceImage(frame, { backend, width: 16, height: 16, samples: 1 })
      const { data } = PNG.sync.read(image.png)
      assert.ok(Math.abs(data[0] - 222) <= 1)
      assert.ok(data.every((value, i) => i % 4 === 3 || value === data[0]))
    },
  )
  test(
    backend + ' rough conductor matches integrated panel radiance and excludes camera and back faces',
    { skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin') },
    async () => {
      async function red(scene: unknown) {
        const image = await traceImage(evaluate(scene), {
          width: 16,
          height: 16,
          backend,
          samples: 256,
          sampler: 'progressive',
        })
        const { data } = PNG.sync.read(image.png)
        return data.reduce((sum, v, i) => sum + (i % 4 === 0 ? v : 0), 0) / 256
      }
      for (const roughness of [0.16, 0.35, 0.5, 0.8]) {
        const actual = await red({
          ...mirror,
          materials: { silver: { ...mirror.materials.silver, roughness } },
        })
        const expected = expectedValue(roughness)
        assert.ok(Math.abs(actual - expected) < 1.5, actual + ' vs ' + expected)
      }
      assert.equal(await red({ ...mirror, lights: { key: { ...light, target: [5, 0, 20] } } }), 0)
      const onAxis = { ...light, position: [0, 0, 10], target: [0, 0, 0] }
      const black = {
        ...mirror,
        materials: { silver: { ...mirror.materials.silver, color: '#000000', roughness: 0 } },
        lights: { key: onAxis },
      }
      assert.equal(await red(black), 0)
      assert.ok(
        (await red({ ...black, materials: { silver: { ...mirror.materials.silver, roughness: 0 } } })) >
          200,
      )
    },
  )
}
test(
  'CPU and Metal agree on the three brass finishes',
  { skip: !process.env.TEST_RENDER || process.platform !== 'darwin' },
  async () => {
    const frame = evaluate(study)
    const render = async (backend: 'cpu' | 'metal') =>
      PNG.sync.read(
        (
          await traceImage(frame, {
            backend,
            width: 192,
            height: 80,
            samples: 128,
            sampler: 'progressive',
          })
        ).png,
      )
    const { mse } = pixelDifference(await render('cpu'), await render('metal'))
    assert.ok(mse < 20, 'RGB mean squared error ' + mse)
  },
)
