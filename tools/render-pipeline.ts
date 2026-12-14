import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import allegra from '../examples/allegra.json' with { type: 'json' }
import lamp from '../examples/assembly.json' with { type: 'json' }
import orchard from '../examples/orchard.json' with { type: 'json' }
import replay from '../examples/replays/orchard.json' with { type: 'json' }

const dir = await mkdtemp(join(tmpdir(), 'agentic3d-render-bench-'))
process.env.AGENTIC3D_HOME = dir
const { evaluate } = await import('../src/scene.js')
const { encodeFrame } = await import('../src/tracer.js')
const { render } = await import('../src/render.js')
const { makeMovie } = await import('../src/movie.js')
const backend = process.argv[2] ?? (process.platform === 'darwin' ? 'metal' : 'cpu')
if (backend !== 'cpu' && backend !== 'metal') throw Error('Expected cpu or metal')
const options = { backend, width: 640, height: 400, samples: 2, toneMapping: 'filmic' } as const
const repeats = 5
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
function median(values: number[]) {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
}
async function measure(source: unknown) {
  const frame = evaluate(source)
  const pack: number[] = [],
    still: number[] = [],
    native: number[] = []
  let packet = '',
    pixels = '',
    bytes = 0
  for (let i = -1; i < repeats; i++) {
    const begin = performance.now()
    const binary = encodeFrame(frame, options)
    const packed = performance.now() - begin
    const hash = digest(binary)
    const start = performance.now()
    const result = await render(frame, 1, { ...options, label: 'Measurement' })
    const elapsed = performance.now() - start
    const image = digest(PNG.sync.read(await readFile(result.png)).data)
    if (i >= 0) {
      if (hash !== packet || image !== pixels) throw Error('Inconsistent render ' + frame.scene.name)
      pack.push(packed)
      still.push(elapsed)
      native.push(JSON.parse(result.diagnostics).renderMs)
    }
    bytes = binary.length
    packet = hash
    pixels = image
  }
  return {
    bytes,
    packet,
    pixels,
    packMs: median(pack),
    stillMs: median(still),
    nativeTraceMs: median(native),
    pack,
    still,
  }
}
try {
  const scenes = {
    lamp: await measure(lamp),
    allegra: await measure(allegra),
    orchard: await measure(orchard),
  }
  const frame = evaluate(orchard)
  const movie: number[] = []
  let pixels = ''
  for (let i = -1; i < 3; i++) {
    const start = performance.now()
    const result = await makeMovie(frame.scene, 1, { ...options, replay, duration: 1.5, fps: 4 })
    const elapsed = performance.now() - start
    const bytes = execFileSync(
      'ffmpeg',
      ['-v', 'error', '-i', result.path, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'],
      { maxBuffer: 8 * 1024 * 1024 },
    )
    if (bytes.length !== options.width * options.height * 4 * 6) throw Error('Incomplete movie')
    const hash = digest(bytes)
    if (i >= 0) {
      if (pixels !== hash) throw Error('Inconsistent movie')
      movie.push(elapsed)
    }
    pixels = hash
  }
  const { optimizeLighting } = await import('../src/lighting.js')
  const ring = evaluate(allegra).scene
  const trials: number[] = []
  let candidates: string[] = []
  for (let i = -1; i < 3; i++) {
    const start = performance.now()
    const result = await optimizeLighting(ring, 1, {
      width: 320,
      height: 240,
      samples: 4,
      budget: 8,
      toneMapping: 'filmic',
      denoise: true,
    })
    const elapsed = performance.now() - start
    const hashes = await Promise.all(result.candidates.map(async (c) => digest(await readFile(c.png))))
    if (i >= 0) {
      if (hashes.join() !== candidates.join()) throw Error('Inconsistent lighting')
      trials.push(elapsed)
    }
    candidates = hashes
  }
  console.log(
    JSON.stringify(
      {
        cpu: cpus()[0]?.model,
        node: process.version,
        options,
        scenes,
        lighting: { backend: 'auto', ms: median(trials), runs: trials, candidates },
        movie: { ms: median(movie), pixels, runs: movie },
      },
      null,
      2,
    ),
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
