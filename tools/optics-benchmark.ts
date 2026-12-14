import { deepStrictEqual } from 'node:assert'
import { opticalEngine } from '../src/diamond/analysis.js'
import { cutGeometry, cutSchema } from '../src/diamond/cuts.js'
const geometries = cutSchema.shape.cut.unwrap().options.map((cut) => cutGeometry({ cut }))
for (const size of [32, 128]) {
  const options = { size, ior: 2.417 }
  const baseline = opticalEngine('typescript').batch(geometries, options)
  for (const name of ['typescript', 'wasm', 'native'] as const) {
    const { batch } = opticalEngine(name)
    const maps = batch(geometries, options)
    const differences = maps.map((map, i) =>
      map.reduce((sum, v, j) => sum + Number(v !== baseline[i][j]), 0),
    )
    const samples = []
    for (let round = 0; round < 9; round++) {
      const start = performance.now()
      batch(geometries, options)
      samples.push(performance.now() - start)
    }
    console.log(
      JSON.stringify({
        size,
        engine: name,
        designs: geometries.length,
        medianMs: samples.sort((a, b) => a - b)[4],
        differences,
      }),
    )
  }
}

if (process.argv.includes('--grid')) {
  const { screenCuts, searchShape } = await import('../src/diamond/search.js')
  const { z } = await import('zod')
  const grid = z.strictObject(searchShape).parse({
    cuts: cutSchema.shape.cut.unwrap().options,
    tables: [0.53, 0.54, 0.55, 0.56, 0.57, 0.58, 0.59, 0.6, 0.61],
    pavilions: [38, 39, 40, 40.75, 41, 42, 43, 44],
    limit: 24,
  })
  let baseline
  for (const optics of ['typescript', 'wasm', 'native'] as const) {
    const start = performance.now()
    const { tested, best } = screenCuts({ ...grid, optics }, 2.417)
    console.log(JSON.stringify({ optics, tested, elapsedMs: performance.now() - start }))
    baseline ??= best
    deepStrictEqual(best, baseline)
  }
}
