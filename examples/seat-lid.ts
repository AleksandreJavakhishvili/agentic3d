// Load subdivision.json first. The two renders share a revision.
import { openStudio, type Input } from '../src/sdk.js'
const studio = openStudio()
try {
  const { revision } = await studio.call('inspect', {})
  const changes: Input<'edit'>['changes'] = {
    parts: {
      lid: { position: [0, 0, 10.52] },
      buttonBase: { parent: 'lid', position: [0, 0, 0.52] },
      button: { parent: 'lid', position: [0, 0, 0.99] },
    },
  }
  const gap = await studio.call('surface_gap', {
    revision,
    changes,
    first: 'lid',
    second: 'seat',
    targetGap: 0,
  })
  if (!gap.fit) throw Error('Expected a verified fit')
  const settings = {
    revision,
    width: 960,
    height: 720,
    samples: 32,
    denoise: true,
    toneMapping: 'filmic' as const,
  }
  const first = await studio.call('render', { ...settings, changes, label: 'Lifted lid' })
  const second = await studio.call('render', {
    ...settings,
    changes: gap.fit.changes,
    label: 'Seated lid',
  })
  const review = await studio.call('compare_renders', {
    first: { revision, renderId: first.renderId },
    second: { revision, renderId: second.renderId },
  })
  console.log(
    JSON.stringify(
      {
        revision,
        before: gap.distance,
        after: gap.fit.verified.distance,
        changes: gap.fit.changes,
        review: review.path,
      },
      null,
      2,
    ),
  )
} finally {
  studio.close()
}
