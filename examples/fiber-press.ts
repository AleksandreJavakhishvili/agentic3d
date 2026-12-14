import { copyFile, writeFile } from 'node:fs/promises'
import { evaluate, glb, motionFrames } from '../src/sdk.js'
import { traceImage } from '../src/tracer.js'
import { makeMovie } from '../src/movie.js'
import { pressScene } from './press.js'
const physical = process.argv.includes('--physical')
const frame = evaluate(pressScene(physical, process.argv.includes('--rapier') ? 'rapier' : 'native'))
const stem = physical ? '../Physical bristle press' : '../Bristle press'
await writeFile(stem + '.json', JSON.stringify(frame.scene, null, 2) + '\n')
const quality = { sampler: 'progressive', denoise: true, toneMapping: 'filmic' } as const
for await (const sample of motionFrames(frame.scene, [1])) {
  const { png } = await traceImage(sample, { ...quality, width: 960, height: 640, samples: 96 })
  await writeFile(stem + '.png', png)
}
await writeFile(stem + '.glb', await glb(frame, { motion: { fps: 15 }, aspect: 1.5 }))
if (process.argv.includes('--movie')) {
  const { path } = await makeMovie(frame.scene, 1, {
    ...quality,
    width: 720,
    height: 480,
    fps: 24,
    samples: 32,
  })
  await copyFile(path, stem + '.mp4')
}
