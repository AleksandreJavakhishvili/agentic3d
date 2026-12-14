import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { reviewPair } from '../../src/render-review.js'

export function writeReview(round: number) {
  const entries = ['Agentic3D', 'Blender'].map((label) => ({
    label,
    png: readFileSync(
      new URL('./round' + round + '/' + label.toLowerCase() + '/result.png', import.meta.url),
    ),
  }))
  const { html, metrics, hashes, displayOrder: order } = reviewPair(entries[0], entries[1])
  if (metrics.width !== 1024 || metrics.height !== 1024) throw Error('Expected 1024px square images')
  const out = (name: string) => new URL('../../../Pip round ' + round + '.' + name, import.meta.url)
  writeFileSync(out('html'), html)
  const sheet = new PNG({ width: 2048, height: 1024 })
  function sheetFor(ids: number[]) {
    ids.forEach((id, i) =>
      PNG.bitblt(PNG.sync.read(entries[id].png), sheet, 0, 0, 1024, 1024, 1024 * i, 0),
    )
    return PNG.sync.write(sheet)
  }
  writeFileSync(out('png'), sheetFor(order))
  if (process.argv.includes('--reverse'))
    writeFileSync(out('reverse.png'), sheetFor([...order].reverse()))
  if (process.argv.includes('--reveal'))
    console.log(order.map((i) => ({ label: entries[i].label, hash: hashes[i] })))
}
