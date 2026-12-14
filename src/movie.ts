import { expandedPhysics } from './game/prefabs.js'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { sampleScene } from './animation.js'
import { simulate } from './physics.js'
import { evaluate } from './scene.js'
import { local } from './workspace.js'
import { traceImage, qualityShape } from './tracer.js'
import type { Scene } from './types.js'

const dimension = z.int().min(64).max(4096).multipleOf(2)
export const movieShape = {
  ...qualityShape,
  width: dimension.default(640),
  height: dimension.default(360),
  samples: z.int().min(1).max(512).default(4),
  backend: z.enum(['auto', 'cpu', 'metal']).default('auto'),
  fps: z.int().min(1).max(60).default(24),
  duration: z.number().positive().max(60).optional().describe('Seconds of playback'),
}
const movieOptions = z.strictObject(movieShape)

async function prepare(scene: Scene, frames: number, fps: number) {
  if (!scene.physics) return (i: number) => evaluate(sampleScene(scene, i / fps))

  const frame = evaluate(scene)
  const config = expandedPhysics(frame.scene)!
  // Keep only output poses for integral ratios. Otherwise round absolute times
  // to solver steps, so fractional steps never accumulate timing drift.
  const ratio = 1 / (fps * config.dt)
  const stride = Number.isInteger(ratio) ? ratio : 1
  const steps = Math.round((frames - 1) * ratio)
  if ((steps / stride + 1) * Object.keys(config.bodies).length > 500_000)
    throw Error('Physics bake exceeds 500,000 body poses')
  const bake = await simulate(frame, steps, stride)
  return (i: number) => {
    const pose = bake.frames[Math.round(i * ratio) / stride]
    for (const [name, matrix] of Object.entries(pose.transforms))
      frame.model.objects[name].matrix = matrix
    return frame
  }
}

async function encode(path: string, fps: number, images: AsyncIterable<Buffer>) {
  const child = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-xerror',
      '-n',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-c:v',
      'png',
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      path,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  )
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-4096)
  })
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(Error('ffmpeg failed: ' + (diagnostic.trim() || code)))
    })
  })
  // Wait for the file to close even when tracing fails partway through.
  const [feed, exit] = await Promise.allSettled([pipeline(images, child.stdin), closed])
  if (feed.status === 'rejected' && feed.reason?.code !== 'EPIPE') throw feed.reason
  if (exit.status === 'rejected') throw exit.reason
  if (feed.status === 'rejected') throw feed.reason
}

export async function makeMovie(
  scene: Scene,
  revision: number,
  options: z.input<typeof movieOptions> = {},
) {
  z.int().positive().parse(revision)
  const { fps, duration, ...render } = movieOptions.parse(options)
  const { animation, physics } = scene
  if (animation && physics) throw Error('Export animation and physics separately')
  if (!animation && !physics) throw Error('Movie requires animation or physics')
  const seconds = duration ?? animation?.duration ?? 1
  // Decimal durations such as 0.14 * 50 can land just above an integer.
  let frames = Math.ceil(seconds * fps)
  if ((frames - 1) / fps >= seconds) frames--
  if (seconds > 60 || frames > 600) throw Error('Movie limit is 60 seconds and 600 frames')
  if (frames * render.width * render.height * render.samples > 1_000_000_000)
    throw Error('Movie exceeds the budget of 1 billion pixel samples')

  const frameAt = await prepare(scene, frames, fps)
  async function* images() {
    for (let i = 0; i < frames; i++) yield (await traceImage(frameAt(i), render)).png
  }

  const folder = join(local, 'exports')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'r' + revision + '-' + randomUUID() + '.mp4')
  try {
    await encode(path, fps, images())
    return { path, fps, frames }
  } catch (error) {
    await rm(path, { force: true })
    throw error
  }
}
