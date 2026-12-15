import { traceExposureStudy, type studyMeters } from './metering.js'
import type { z } from 'zod'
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
  const { rgba, result: encoded } = encodeImage(radiance, exposure, start)
  const metrics = measurePixels({ data: rgba, width: options.width, height: options.height })
  const result = await publish(frame, revision, options, encoded, metrics, exposure, !!cached)
  return { radiance, exposure, rgba, result }
}

async function publish(
  frame: Frame,
  revision: number,
  options: TraceOptions & { label: string },
  encoded: ReturnType<typeof encodeImage>['result'],
  metrics: ReturnType<typeof measure>,
  exposure: number,
  reused: boolean,
) {
  const { png: bytes, ...info } = encoded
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
    ...(reused && { reusedRadiance: true }),
    revision,
    id: basename(dir),
    time: Date.now(),
    scene: { ...frame.scene, exposure },
    metrics,
  }
  await writeFile(join(dir, 'pending.json'), JSON.stringify(metadata))
  await rename(join(dir, 'pending.json'), join(dir, 'shot.json'))
  return { revision, renderId: metadata.id, png, metrics, ...info }
}

export async function exposureStudy(
  frame: Frame,
  revision: number,
  options: TraceOptions,
  meters: z.input<typeof studyMeters>,
) {
  const { nativeTraces, results } = await traceExposureStudy(frame, options, meters)
  const shots = []
  for (const [
    i,
    { exposure, metrics: subject, imageMetrics, baseline, excludedBackdrop, ...encoded },
  ] of results.entries()) {
    const label = 'Exposure ' + (i + 1)
    const shot = await publish(
      frame,
      revision,
      { ...options, label },
      encoded,
      imageMetrics,
      exposure,
      i > 0,
    )
    shots.push({ ...shot, subject, baseline, excludedBackdrop, changes: { exposure } })
  }
  return { revision, nativeTraces, shots }
}
