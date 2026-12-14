import { copyFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { openStudio } from '../src/sdk.js'

const studio = openStudio()
try {
  for (const view of ['loose', 'ring'] as const) {
    const result = await studio.call('diamond_lab', {
      revision: 1, // Studio seeds the first revision with examples/allegra.json.
      view,
      rigs: ['studio', 'strip', 'pin'],
      steps: 8,
      size: 448,
      samples: 128,
    })
    const path = resolve('..', view === 'loose' ? 'Diamond Lab.html' : 'Ring Lab.html')
    await copyFile(result.html, path)
    console.log(path, result.backend, result.directory)
  }
} finally {
  studio.close()
}
