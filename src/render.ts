import { measurePixels } from './metrics.js'
import { encodeImage, traceRadiance, type TraceOptions, type Radiance } from './tracer.js'
import { mkdtemp, mkdir, writeFile, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { PNG } from 'pngjs'
import { folder, type Shot } from './gallery.js'

import type { Frame } from './types.js'

export function measure(png: Buffer) {
  return measurePixels(PNG.sync.read(png))
}
export async function render(frame: Frame, revision: number, options: TraceOptions & { label: string }) {
  return (await renderTrial(frame, revision, options)).result
}

// A lighting search owns the linear image for each distinct rig. The gallery
// only receives the developed image and metadata, never the working buffers.
export async function renderTrial(
  frame: Frame,
  revision: number,
  options: TraceOptions & { label: string },
  cached?: Radiance,
  meter?: (radiance: Radiance) => number,
) {
  const start = performance.now()
  const radiance = cached ?? (await traceRadiance(frame, options))
  const exposure = meter ? meter(radiance) : frame.scene.exposure
  const {
    rgba,
    result: { png: bytes, ...info },
  } = encodeImage(radiance, exposure, start)
  const metrics = measurePixels({ data: rgba, width: options.width, height: options.height })
  await mkdir(folder, { recursive: true })
  const dir = await mkdtemp(join(folder, 'r' + revision + '-'))
  const png = join(dir, 'render.png')
  await writeFile(png, bytes)
  const { label, width, height, samples } = options
  const metadata: Shot = {
    label,
    width,
    height,
    samples,
    ...info,
    ...(cached && { reusedRadiance: true }),
    revision,
    id: basename(dir),
    time: Date.now(),
    scene: { ...frame.scene, exposure },
    metrics,
  }
  await writeFile(join(dir, 'pending.json'), JSON.stringify(metadata))
  await rename(join(dir, 'pending.json'), join(dir, 'shot.json'))
  return { radiance, exposure, rgba, result: { revision, renderId: metadata.id, png, metrics, ...info } }
}
