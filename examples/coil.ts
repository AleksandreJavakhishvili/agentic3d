// A single helical cable with repeating identification bands.
import { compose } from '../src/compose.js'
import { writeFile } from 'node:fs/promises'
import { traceMetered } from '../src/metering.js'
import { evaluate } from '../src/scene.js'
import { glb } from '../src/glb.js'

const { mat, bandedTube, light, scene } = compose('Signal cable')
const orange = mat('orange', '#e85619', 0.36)
const ink = mat('ink', '#182331', 0.32)
const cream = mat('cream', '#fff1c4', 0.38)
const spans = 108
const path = Array.from({ length: spans + 1 }, (_, i): [number, number, number] => {
  const theta = (i * Math.PI) / 24
  return [12 * Math.cos(theta), 12 * Math.sin(theta), 1.25 + (4 * i) / 48]
})
const colors = path.slice(1).map((_, i) => {
  const k = i % 24
  return k === 2 || k === 6 ? cream : k < 9 ? ink : orange
})
bandedTube(colors, path, 1.25)
light([-18, -32, 46], 34, 7000)
light([22, 24, 28], 26, 5000, '#f6e9ce')
const frame = evaluate(scene([42, -66, 58], [0, 0, 5.75], 32))
const width = 1024,
  height = 896
const { png, exposure } = await traceMetered(frame, {
  width,
  height,
  samples: 64,
  sampler: 'progressive',
  toneMapping: 'filmic',
  denoise: true,
})
frame.scene.exposure = exposure
await writeFile('../Signal cable.png', png)
await writeFile('../Signal cable.json', JSON.stringify(frame.scene))
await writeFile('../Signal cable.glb', await glb(frame, { aspect: width / height }))
