// Load agentic3d/scene.json first. The submission stays unchanged.
import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { openStudio } from '../../../src/sdk.js'
import { reviewPair } from '../../../src/render-review.js'

const studio = openStudio()
try {
  const { revision } = await studio.call('inspect', {})
  const request = { revision, asset: 'coin', boundaries: true }
  const before = await studio.call('audit_meshes', request)
  const vertices = before.meshes[0].boundaries!.loops.map((loop) => loop.vertex)
  const changes = { capBoundaries: { coin: vertices } }
  const after = await studio.call('audit_meshes', { ...request, changes })
  const shot = await studio.call('render', {
    revision,
    changes,
    width: 1024,
    height: 1024,
    samples: 64,
    backend: 'metal',
    denoise: true,
    toneMapping: 'filmic',
  })
  const original = readFileSync(new URL('./agentic3d/result.png', import.meta.url))
  const fixed = readFileSync(shot.png)
  const { html } = reviewPair(
    { label: 'Original', png: original },
    { label: 'Closed loops', png: fixed },
  )
  const out = (suffix: string) => new URL('../../../../Pip capped.' + suffix, import.meta.url)
  writeFileSync(out('html'), html)
  writeFileSync(out('png'), fixed)
  function darkPixels(png: Buffer) {
    const { width, data } = PNG.sync.read(png)
    let dark = 0
    for (let y = 834; y < 850; y++)
      for (let x = 450; x < 492; x++) {
        const i = (y * width + x) * 4
        if (Math.max(data[i], data[i + 1], data[i + 2]) < 20) dark++
      }
    return dark
  }
  console.log(
    JSON.stringify(
      {
        changes,
        before: before.meshes[0],
        after: after.meshes[0],
        darkPixels: [darkPixels(original), darkPixels(fixed)],
      },
      null,
      2,
    ),
  )
} finally {
  studio.close()
}
