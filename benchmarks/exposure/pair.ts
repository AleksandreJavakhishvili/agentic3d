import { readFileSync, writeFileSync } from 'node:fs'
import { reviewPair } from '../../src/render-review.js'

const result = reviewPair(
  {
    label: 'Agentic3D · exposure follow-up',
    png: readFileSync(new URL('portrait.png', import.meta.url)),
  },
  {
    label: 'Blender · round six',
    png: readFileSync(new URL('../pip/round6/blender/result.png', import.meta.url)),
  },
)
writeFileSync(new URL('../../../Pip exposure comparison.html', import.meta.url), result.html)
console.log(result.hashes)
