// Run with npm run study. Render variations against one pinned revision.
import { Store } from '../src/store.js'
import { execute } from '../src/commands.js'
const store = new Store()
try {
  const { revision, scene } = store.get()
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
    const result = await execute(store, 'render', {
      revision,
      label,
      width: master ? 1600 : 960,
      height: master ? 1200 : 720,
      samples: master ? 72 : 40,
      blend: master,
      changes: { materials: { stone: { color } } },
    })
    console.log(JSON.stringify({ label, ...(result as object) }))
  }
} finally {
  store.close()
}
