// Run with npm run study. Render variations against one pinned revision.
import { openStudio } from '../src/sdk.js'
const studio = openStudio()
try {
  const { revision, scene } = await studio.call('inspect', {})
  if (scene.generator !== 'eternity-band') throw Error('Load examples/allegra.json first')
  for (const [label, color] of Object.entries({
    Colorless: '#ffffff',
    'Ice blue': '#bce4ff',
    Blush: '#ffd0dd',
    Canary: '#fff08c',
    Mint: '#aff8d8',
    Champagne: '#ffdaac',
  })) {
    const master = label === 'Colorless'
    const result = await studio.call('render', {
      revision,
      label,
      width: master ? 1600 : 960,
      height: master ? 1200 : 720,
      samples: master ? 480 : 240,
      changes: { materials: { stone: { color } } },
    })
    console.log(JSON.stringify({ label, ...result }))
  }
} finally {
  studio.close()
}
