import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { focusCamera } from '../../src/shot.js'
import { evaluate } from '../../src/scene.js'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'

const out = process.argv[2]
if (!out) throw Error('Pass output folder')
mkdirSync(out, { recursive: true })
const source = new URL('./agentic3d/scene.json', import.meta.url)
const frame = evaluate(JSON.parse(readFileSync(source, 'utf8')))
const settings = {
  width: 1280,
  height: 800,
  samples: 256,
  backend: 'metal',
  sampler: 'progressive',
  toneMapping: 'filmic',
  denoise: true,
} as const
const original = await traceImage(frame, settings)
writeFileSync(join(out, 'plain.png'), original.png)
const grain = { scale: 0.095, pigment: 0.2, roughness: 0.11, bump: 0.055 }
for (const name of ['CrimsonSkin', 'AzureSkin']) frame.scene.materials[name].grain = grain
const detailed = await traceImage(frame, settings)
writeFileSync(join(out, 'grain.png'), detailed.png)
const review = reviewPair({ label: 'Plain', png: original.png }, { label: 'Grain', png: detailed.png })
writeFileSync(join(out, 'review.html'), review.html)
console.log({
  grain,
  originalMs: original.elapsedMs,
  detailedMs: detailed.elapsedMs,
  hashes: review.hashes,
})

const pupils = Object.keys(frame.model.objects).filter(
  (name) => frame.model.objects[name].material === 'pupil',
)
const {
  changes: { camera: lens },
  maxBlurPixels,
} = focusCamera(frame, pupils, 3.6, settings.height)
Object.assign(frame.scene.camera, lens)
const focused = await traceImage(frame, settings)
writeFileSync(join(out, 'focus.png'), focused.png)
const focusReview = reviewPair(
  { label: 'Grain', png: detailed.png },
  { label: 'Grain + focus', png: focused.png },
)
writeFileSync(join(out, 'focus.html'), focusReview.html)
console.log({ lens, maxBlurPixels, focusMs: focused.elapsedMs, hashes: focusReview.hashes })

const { addHair } = await import('./hair.js')
const groomed = await traceImage(evaluate(addHair(frame.scene)), settings)
writeFileSync(join(out, 'hair.png'), groomed.png)
const hairReview = reviewPair(
  { label: 'Original hair', png: focused.png },
  { label: 'Guided strands', png: groomed.png },
)
writeFileSync(join(out, 'hair.html'), hairReview.html)
console.log({ hairMs: groomed.elapsedMs, hashes: hairReview.hashes })
