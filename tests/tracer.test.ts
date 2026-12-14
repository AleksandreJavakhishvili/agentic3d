import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pixelDifference } from '../src/metrics.js'
import lamp from '../examples/assembly.json' with { type: 'json' }
import { PNG } from 'pngjs'
import { traceImage, encodeFrame, traceRadiance } from '../src/tracer.js'
import { evaluate } from '../src/scene.js'
import ring from '../examples/allegra.json' with { type: 'json' }
import wedges from '../examples/mesh.json' with { type: 'json' }
for (const backend of ['cpu', 'metal'] as const) {
  test(
    'native ' + backend + ' renders meshes, respects exposure and handles partial sample batches',
    { skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin') },
    async () => {
      const frame = evaluate(wedges)
      const options = { backend, width: 96, height: 72, samples: 9 }
      const first = await traceImage(frame, options)
      assert.equal(first.backend, backend)
      frame.scene.exposure -= 2
      const second = await traceImage(frame, options)
      const a = PNG.sync.read(first.png),
        b = PNG.sync.read(second.png)
      assert.equal(a.width, 96)
      assert.equal(a.height, 72)
      assert.ok(a.data.reduce((x, y) => x + y, 0) > b.data.reduce((x, y) => x + y, 0))
      const glass = evaluate(ring)
      glass.scene.materials.stone.dispersion = 0.044
      const result = await traceImage(glass, options)
      assert.equal(result.backend, backend)
      const pixels = PNG.sync.read(result.png).data
      assert.ok(pixels.some((c, i) => i % 4 !== 3 && c < 160))
    },
  )
}

for (const backend of ['cpu', 'metal'] as const) {
  test(
    backend + ' measures actual sample counts and preserves exposure with adaptive filmic renders',
    { skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin') },
    async () => {
      const frame = evaluate(wedges)
      const options = {
        backend,
        width: 72,
        height: 66,
        samples: 73,
        denoise: true,
        toneMapping: 'filmic' as const,
      }
      const fixed = await traceImage(frame, options)
      const linear = await traceRadiance(frame, options)
      const original = linear.develop(frame.scene.exposure)
      assert.deepEqual(original.data, PNG.sync.read(fixed.png).data)
      const dim = linear.develop(frame.scene.exposure - 2)
      assert.notDeepEqual(dim.data, original.data)
      assert.deepEqual(linear.develop(frame.scene.exposure).data, original.data)
      const reduced = await traceImage(frame, { ...options, adaptive: true })
      const { minimum, maximum, total } = reduced.sampling
      assert.equal(fixed.sampling.total, 72 * 66 * 73)
      assert.ok(minimum >= 1 && maximum <= 73 && minimum <= maximum)
      assert.equal(reduced.sampling.mean, total / (72 * 66))
      const a = PNG.sync.read(fixed.png).data,
        b = PNG.sync.read(reduced.png).data
      let delta = 0
      for (let i = 0; i < a.length; i++) delta += Math.abs(a[i] - b[i])
      assert.ok(delta / (72 * 66 * 3) < 3)
      // Smooth and rough dielectrics must give different highlights for the same seed.
      frame.scene.materials.clay.roughness = 0
      const smooth = await traceImage(frame, options)
      assert.ok(!fixed.png.equals(smooth.png))

      // A constant black field should converge well before its cap.
      frame.scene.environment = { strength: 0 }
      for (const light of Object.values(frame.scene.lights)) light.power = 0
      const black = await traceImage(frame, { ...options, adaptive: true })
      assert.ok(black.sampling.maximum < 73)
      assert.ok(PNG.sync.read(black.png).data.every((v, i) => v === (i % 4 === 3 ? 255 : 0)))
    },
  )
}

test('indexed geometry packs exactly like independent corners across transformed instances', () => {
  const frame = evaluate(wedges)
  const mesh = frame.model.meshes[frame.model.objects.front.mesh]
  mesh.normals = mesh.positions.map((_, i) => i + 1)
  // An unreferenced low vertex must not move the ground plane.
  mesh.positions.push(0, 0, -100)
  mesh.normals.push(0, 0, 1)
  const options = { width: 72, height: 82, samples: 2 }
  const packet = encodeFrame(frame, options)
  const expand = (source: number[]) => mesh.indices.flatMap((i) => source.slice(i * 3, i * 3 + 3))
  mesh.positions = expand(mesh.positions)
  mesh.normals = expand(mesh.normals)
  mesh.indices = mesh.indices.map((_, i) => i)
  assert.deepEqual(encodeFrame(frame, options), packet)
  assert.equal(packet.readFloatLE(24 + 12), 0)
})

test('native sample header separates sequence, seed, count and adaptive mode', () => {
  const frame = evaluate(wedges)
  const fixed = { width: 64, height: 64, samples: 1024 }
  assert.equal(encodeFrame(frame, fixed).readUInt32LE(20), 1024)
  assert.equal(
    encodeFrame(frame, {
      ...fixed,
      sampler: 'progressive',
      sampleSeed: 65535,
      adaptive: true,
    }).readUInt32LE(20),
    0xcffff400,
  )
  for (const sampleSeed of [-1, 1.5, 65536])
    assert.throws(() => encodeFrame(frame, { ...fixed, sampleSeed }), /seed/)
})

for (const backend of ['cpu', 'metal'] as const) {
  test(
    backend + ' progressive samples reproduce across batches and reduce lamp error',
    { skip: !process.env.TEST_RENDER || (backend === 'metal' && process.platform !== 'darwin') },
    async () => {
      const frame = evaluate(lamp)
      const options = { backend, width: 96, height: 72, samples: 16 }
      const run = (sampler: 'random' | 'progressive', sampleSeed: number) =>
        traceImage(frame, { ...options, sampler, sampleSeed })
      const a = await run('progressive', 0)
      assert.equal(a.sampler, 'progressive')
      assert.equal(a.sampleSeed, 0)
      assert.deepEqual(a.png, (await run('progressive', 0)).png)
      assert.notDeepEqual(a.png, (await run('progressive', 1)).png)
      const random = await run('random', 0)
      assert.deepEqual(random.png, (await traceImage(frame, options)).png)
      const reference = await traceImage(frame, { ...options, samples: 256, sampleSeed: 65535 })
      const target = PNG.sync.read(reference.png)
      const error = (png: Buffer) => pixelDifference(PNG.sync.read(png), target).mse
      assert.ok(error(a.png) < error(random.png))
      const adaptive = await traceImage(frame, {
        ...options,
        samples: 73,
        sampler: 'progressive',
        sampleSeed: 65535,
        adaptive: true,
      })
      assert.equal(adaptive.sampleSeed, 65535)
      assert.ok(adaptive.sampling.minimum >= 48 && adaptive.sampling.maximum <= 73)
    },
  )
}
