// Load gesture.json in a disposable workspace. This example adds a revision.
import { openStudio, type Input } from '../src/sdk.js'

const studio = openStudio()
try {
  const { revision: base } = await studio.call('inspect', {})
  const result = await studio.call('fuse_parts', {
    base,
    label: 'Join palm and fingers',
    name: 'glove',
    parts: ['hand', 'thumb', 'index', 'middle', 'ring', 'little'],
    resolution: 104,
    smooth: 2.8,
  })
  const { revision } = result
  const settings: Input<'render'> = { width: 1024, height: 1024, samples: 256, denoise: true }
  const views = []
  for (const eye of [
    [42, -215, 87],
    [195, -98, 92],
  ] as const) {
    const changes: Input<'render'>['changes'] = { camera: { eye: [...eye] } }
    const before = await studio.call('render', {
      ...settings,
      revision: base,
      changes,
      label: 'Separate parts',
    })
    const after = await studio.call('render', { ...settings, revision, changes, label: 'Fused mesh' })
    const review = await studio.call('compare_renders', {
      first: { revision: base, renderId: before.renderId },
      second: { revision, renderId: after.renderId },
    })
    views.push({
      eye,
      backend: after.backend,
      before: before.png,
      after: after.png,
      review: review.path,
    })
  }
  const files = await studio.call('export', { revision })
  console.log(JSON.stringify({ result, views, files }, null, 2))
} finally {
  studio.close()
}
