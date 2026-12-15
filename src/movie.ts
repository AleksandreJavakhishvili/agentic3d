import { gameFrames, stillReplay } from './game/capture.js'
import { totalTicks } from './recording.js'
import { motionFrames, simulationFrames, stillSimulation } from './motion.js'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { local } from './workspace.js'
import { traceRadiance, qualityShape } from './tracer.js'
import type { Scene } from './types.js'

const dimension = z.int().min(64).max(4096).multipleOf(2)
export const movieShape = {
  ...qualityShape,
  replay: stillReplay.optional(),
  simulation: stillSimulation.optional(),
  width: dimension.default(640),
  height: dimension.default(360),
  samples: z.int().min(1).max(512).default(4),
  fps: z.int().min(1).max(60).default(24),
  duration: z.number().positive().max(60).optional().describe('Seconds of playback'),
}
const movieOptions = z.strictObject(movieShape)

async function encode(
  path: string,
  fps: number,
  width: number,
  height: number,
  images: AsyncIterable<Buffer>,
) {
  const child = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-xerror',
      '-n',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      String(fps),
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
  const { fps, duration, replay, simulation, ...render } = movieOptions.parse(options)
  const { animation, physics } = scene
  if (!animation && !physics) throw Error('Movie requires animation or physics')
  if (simulation && replay) throw Error('Choose simulation or replay')
  if (simulation && !physics) throw Error('Scene has no physics')
  if (replay && (!physics || !scene.game || !('mode' in scene.game) || scene.game.mode !== 'sandbox'))
    throw Error('Expected sandbox game')
  const available = replay ? totalTicks(replay.inputs) : 0
  const ticks = simulation?.tick ?? replay?.tick ?? available
  if (replay && ticks > available) throw Error('Replay tick exceeds recording length')
  const dt = physics?.dt ?? 0
  const seconds = duration ?? (replay || simulation ? ticks * dt : (animation?.duration ?? 1))
  // Decimal durations such as 0.14 * 50 can land just above an integer.
  let frames = Math.ceil(seconds * fps)
  if ((frames - 1) / fps >= seconds) frames--
  // With no explicit trim, include a frame showing the final captured pose.
  if ((replay || simulation) && duration === undefined) frames++
  if (seconds > 60 || frames > 600) throw Error('Movie limit is 60 seconds and 600 frames')
  if (frames * render.width * render.height * render.samples > 1_000_000_000)
    throw Error('Movie exceeds the budget of 1 billion pixel samples')

  const times = Array.from({ length: frames }, (_, i) => i / fps)
  const tickTimes = () => times.map((time) => Math.min(ticks, Math.round(time / dt)))
  const timeline = replay
    ? gameFrames(scene, { inputs: replay.inputs }, tickTimes())
    : simulation
      ? simulationFrames(scene, simulation, tickTimes())
      : motionFrames(scene, times)
  async function* images() {
    for await (const frame of timeline)
      yield (await traceRadiance(frame, render)).develop(frame.scene.exposure).data
  }

  const folder = join(local, 'exports')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'r' + revision + '-' + randomUUID() + '.mp4')
  try {
    await encode(path, fps, render.width, render.height, images())
    return { path, fps, frames }
  } catch (error) {
    await rm(path, { force: true })
    throw error
  }
}
