import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { traceImage } from '../src/tracer.js'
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
