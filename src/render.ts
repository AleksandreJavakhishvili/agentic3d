import { traceImage, type TraceOptions } from './tracer.js'
import { mkdtemp, mkdir, writeFile, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { PNG } from 'pngjs'
import { folder, type Shot } from './gallery.js'

import type { Frame } from './types.js'

export function measure(png: Buffer) {
  const { data, width, height } = PNG.sync.read(png)
  let highlights = 0,
    shadows = 0,
    total = 0
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
    if (Math.max(r, g, b) >= 254) highlights++
    if (Math.max(r, g, b) <= 2) shadows++
    total += 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const pixels = width * height
  return {
    width,
    height,
    meanLuma: total / pixels,
    highlightFraction: highlights / pixels,
    shadowFraction: shadows / pixels,
  }
}
export async function render(frame: Frame, revision: number, options: TraceOptions & { label: string }) {
  const { png: bytes, ...info } = await traceImage(frame, options)
  const metrics = measure(bytes)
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
    revision,
    id: basename(dir),
    time: Date.now(),
    scene: frame.scene,
    metrics,
  }
  await writeFile(join(dir, 'pending.json'), JSON.stringify(metadata))
  await rename(join(dir, 'pending.json'), join(dir, 'shot.json'))
  return { revision, png, metrics, ...info }
}
