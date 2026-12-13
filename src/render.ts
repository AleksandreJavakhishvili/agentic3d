import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, readFile, mkdir, unlink, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { PNG } from 'pngjs'
import { folder, type Shot } from './gallery.js'
import { root } from './store.js'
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
export async function render(
  frame: Frame,
  revision: number,
  options: { width: number; height: number; samples: number; blend: boolean; label: string },
) {
  const parent = folder
  await mkdir(parent, { recursive: true })
  const dir = await mkdtemp(join(parent, 'r' + revision + '-'))
  const input = join(dir, 'frame.json'),
    png = join(dir, 'render.png')
  const blend = options.blend ? join(dir, 'scene.blend') : undefined
  await writeFile(input, JSON.stringify(frame))

  try {
    await promisify(execFile)(
      process.env.EXPLORATIUM_PYTHON || join(root, '..', '.venv', 'bin', 'python'),
      [
        join(root, 'tools/render.py'),
        input,
        png,
        String(options.width),
        String(options.height),
        String(options.samples),
        ...(blend ? [blend] : []),
      ],
      { timeout: 600_000, maxBuffer: 16 * 1024 * 1024 },
    )
    const metrics = measure(await readFile(png))
    const { label, width, height, samples } = options
    const metadata: Shot = {
      label,
      width,
      height,
      samples,
      blend: options.blend,
      revision,
      id: basename(dir),
      time: Date.now(),
      scene: frame.scene,
      metrics,
    }
    await writeFile(join(dir, 'pending.json'), JSON.stringify(metadata))
    await rename(join(dir, 'pending.json'), join(dir, 'shot.json'))
    return { revision, png, blend, metrics }
  } finally {
    await unlink(input)
  }
}
