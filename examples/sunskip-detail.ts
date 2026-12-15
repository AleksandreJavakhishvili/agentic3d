// Same Sunskip course and gate dimensions, with an indexed closed sweep
// that supports a finer silhouette when a gate approaches the plane.
import source from './sunskip.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { gamePage } from '../src/game.js'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export function detailFlight() {
  const { hoop: _, ...assets } = source.assets
  const parts = Object.fromEntries(
    Object.entries(source.parts).map(([name, part]) => [
      name,
      source.game.gates.includes(name) ? { ...part, shape: 'procedural', asset: 'hoop' } : part,
    ]),
  )
  const path = Array.from({ length: 96 }, (_, i) => [
    5 * Math.cos((i * Math.PI) / 48),
    5 * Math.sin((i * Math.PI) / 48),
    0,
  ])
  return evaluate({
    ...source,
    assets,
    parts,
    shapes: { hoop: { kind: 'sweep', path: [...path, path[0]], radius: 0.18, segments: 32 } },
    game: { ...source.game, detailPixels: 1.5, instancing: true },
  })
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await writeFile(process.argv[2] ?? '../Sunskip detail.html', await gamePage(detailFlight(), 1))
}
