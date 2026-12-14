import { copyFile, writeFile } from 'node:fs/promises'
import { pickPlace } from '../../examples/pick-place.js'
import { evaluate } from '../../src/scene.js'
import { simulate } from '../../src/physics.js'
import { makeMovie } from '../../src/movie.js'

for (const backend of ['native', 'rapier'] as const) {
  for (const hz of [120, 240, 480]) {
    for (const friction of [0, 0.8]) {
      const scene = pickPlace(backend, friction, hz)
      const { frames } = await simulate(evaluate(scene), Math.round(1.4 * hz), hz / 10, {
        observe: ['block'],
      })
      const centers = [6, 10, 14].map((i) =>
        frames[i].motion!.block.centerMm.map((x) => Number(x.toFixed(2))),
      )
      console.log(
        JSON.stringify({ backend, hz, friction, lift: centers[0], hold: centers[1], rest: centers[2] }),
      )
    }
  }
}
if (process.argv.includes('--movie')) {
  for (const friction of [0.8, 0]) {
    const scene = pickPlace('native', friction)
    const stem = friction ? '../Pick and place' : '../No friction'
    await writeFile(stem + '.json', JSON.stringify(scene, null, 2) + '\n')
    const { path } = await makeMovie(scene, 1, {
      width: 640,
      height: 480,
      fps: 30,
      samples: 48,
      denoise: true,
      sampler: 'progressive',
      toneMapping: 'filmic',
    })
    await copyFile(path, stem + '.mp4')
  }
}

if (process.argv.includes('--timings')) {
  for (const backend of ['native', 'rapier'] as const) {
    const variants = [1, 2, 4].map((substeps) => {
      const scene = pickPlace(backend, 0.8, 120)
      scene.physics!.substeps = substeps
      return { frame: evaluate(scene), substeps, times: [] as number[], height: 0 }
    })
    // Rotate the first case and discard warmups for all variants.
    for (let pass = 0; pass < 18; pass++)
      for (let offset = 0; offset < variants.length; offset++) {
        const variant = variants[(pass + offset) % variants.length]
        const start = performance.now()
        const result = await simulate(variant.frame, 168, 12, { observe: ['block'] })
        if (pass >= 3) variant.times.push(performance.now() - start)
        variant.height = result.frames[10].motion!.block.centerMm[2]
      }
    for (const { times, substeps, height } of variants)
      console.log(
        JSON.stringify({ backend, hz: 120, substeps, height, medianMs: times.sort((a, b) => a - b)[7] }),
      )
  }
}
