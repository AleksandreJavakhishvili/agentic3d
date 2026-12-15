// Run after both independent artists finish. No tool names in the review copies.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { reviewPair } from '../../src/render-review.js'
import { sha256 } from '../../src/digest.js'

const output = process.argv[2]
if (!output) throw Error('Provide a review directory')
mkdirSync(output, { recursive: true })
function entry(id: string, label: string) {
  const png = readFileSync(new URL('./' + id + '/hero.png', import.meta.url))
  const { width, height } = PNG.sync.read(png)
  if (width !== 1280 || height !== 800) throw Error('Expected 1280 by 800')
  return { label, png, hash: sha256(png) }
}
const a = entry('agentic3d', 'Agentic3D'),
  b = entry('blender', 'Blender')
if (a.hash === b.hash) throw Error('Identical images')
const { html } = reviewPair(a, b)
writeFileSync(join(output, 'review.html'), html)
const order = a.hash < b.hash ? [a, b] : [b, a]
for (const [index, item] of order.entries()) {
  const file = index ? 'B.png' : 'A.png'
  writeFileSync(join(output, file), item.png)
  if (process.argv.includes('--reveal')) console.log(file, item.label, item.hash)
}
