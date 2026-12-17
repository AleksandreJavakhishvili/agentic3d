// RGB residual and its frame-to-frame change relative to an independent reference.
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'
import { run, binary } from '../native-cli.mjs'
import { createHash } from 'node:crypto'

const backend = process.env.BACKEND ?? 'cpu'
if (!['cpu', 'metal'].includes(backend)) throw Error('Expected cpu or metal')
const orbit = process.env.ORBIT === '1'
const lamp = process.env.LAMP === '1'
const samples = Number(process.env.SAMPLES ?? 8)
if (lamp && orbit) throw Error('Choose a single scene')
if (!Number.isInteger(samples) || samples < 1 || samples > 512) throw Error('Invalid sample count')
function source() {
  if (lamp) {
    const model = JSON.parse(readFileSync(new URL('../../examples/assembly.json', import.meta.url)))
    model.animation = {
      duration: 1,
      loop: false,
      tracks: [
        {
          target: 'camera.eye',
          keys: [
            { time: 0, value: model.camera.eye },
            { time: 1, value: [-16, -35, 14] },
          ],
        },
      ],
    }
    return Buffer.from(JSON.stringify(model))
  }
  const bytes = readFileSync(new URL('./scene.json', import.meta.url))
  if (!orbit) return bytes
  const scene = JSON.parse(bytes)
  scene.name = 'Beacon orbit'
  scene.parts.pack.material = 'brass'
  scene.materials.crystal = { kind: 'glass', color: '#dae7ff', ior: 1.52, roughness: 0.01 }
  for (const [id, x, material] of [
    ['lens', -9, 'crystal'],
    ['weight', 10, 'brass'],
  ]) {
    scene.parts[id] = { shape: 'sphere', dimensions: [6, 6, 6], position: [x, -2, 3], material }
  }
  scene.camera.eye = [-34, -80, 27]
  scene.animation.tracks.push({
    target: 'camera.eye',
    keys: [
      { time: 0, value: scene.camera.eye },
      { time: 1, value: [34, -80, 27] },
    ],
  })
  return Buffer.from(JSON.stringify(scene))
}
const scene = source()
const base = resolve(process.argv[2] ?? '.local/hop-frames')
const executable = process.env.AGENTIC3D_CANDIDATE || binary
const width = 320,
  height = 240,
  fps = 30
const sampleSeed = Number(process.env.SEED ?? 0)
const config = { width, height, fps, referenceSamples: 512, referenceSeed: 7431 }
const key = createHash('sha256').update(scene).update(JSON.stringify(config)).digest('hex')
const cache = join(base, key)
const compareSamplers = process.env.COMPARE_SAMPLERS === '1'
const output = join(
  base,
  ...(compareSamplers ? ['sampling', process.argv[3] ?? 'raw'] : []),
  ...(samples === 8 ? [] : [String(samples) + 'spp']),
  ...(lamp ? ['lamp'] : []),
  ...(orbit ? ['orbit'] : []),
  ...(backend === 'metal' ? ['metal'] : []),
)
const supported = ['raw', 'guided', 'robust', 'diffuse', 'smooth']
const modes = process.argv.slice(3)
if (compareSamplers && modes.length !== 1) throw Error('Pass one denoise mode for sampler comparison')
if (modes.some((m) => !supported.includes(m))) throw Error('Unknown filter')
if (!Number.isSafeInteger(sampleSeed) || sampleSeed < 0 || sampleSeed === config.referenceSeed)
  throw Error('Expected a different nonnegative candidate seed')
const home = mkdtempSync(join(tmpdir(), 'hop-frames-'))
const read = (file) => PNG.sync.read(readFileSync(file)).data
function render(path, time, options) {
  const start = performance.now()
  const shot = run(home, 'render', { time, width, height, ...options }, executable)
  const elapsed = performance.now() - start
  if (
    shot.backend !== options.backend ||
    shot.sampler !== options.sampler ||
    shot.samples !== options.samples ||
    shot.sampleSeed !== options.sampleSeed ||
    shot.denoise !== (options.denoise ?? false)
  )
    throw Error('Unexpected render settings')
  copyFileSync(shot.png, path)
  return elapsed
}
function score() {
  return { sse: 0, count: 0 }
}
function add(metric, square) {
  metric.sse += square
  metric.count += 3
}
// Inner disks stay clear of the mixed-coverage silhouettes. Use the SDK's
// independent camera sampler so the masks never depend on the filter output.
async function diskMasks() {
  const { tsImport } = await import('tsx/esm/api')
  const { orthographicView } = await tsImport('../../src/optics.ts', import.meta.url)
  const { sampleScene } = await tsImport('../../src/animation.ts', import.meta.url)
  const { Vector3 } = await import('three')
  const model = JSON.parse(scene)
  return Array.from({ length: fps + 1 }, (_, frame) => {
    const { camera, parts } = sampleScene(model, frame / fps)
    const view = orthographicView(camera),
      scale = height / camera.span
    const regions = new Map()
    for (const name of ['lens', 'weight']) {
      const { position, dimensions } = parts[name]
      const center = new Vector3(...position).applyMatrix4(view)
      const cx = width / 2 + center.x * scale,
        cy = height / 2 - center.y * scale,
        radius = dimensions[0] * 0.35 * scale
      for (let y = Math.floor(cy - radius); y < cy + radius; y++)
        for (let x = Math.floor(cx - radius); x < cx + radius; x++)
          if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 < radius ** 2) regions.set(y * width + x, name)
    }
    return regions
  })
}
function measure(data, reference, prior, metrics, disks) {
  const residual = new Int16Array(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    const p = i * 4,
      x = i % width
    let square = 0,
      change = 0,
      edge = false
    for (let c = 0; c < 3; c++) {
      const j = 3 * i + c
      const diff = (residual[j] = data[p + c] - reference[p + c])
      square += diff * diff
      if (prior) change += (diff - prior[j]) ** 2
      if (
        (x && Math.abs(reference[p + c] - reference[p + c - 4]) > 32) ||
        (i >= width && Math.abs(reference[p + c] - reference[p + c - width * 4]) > 32)
      )
        edge = true
    }
    add(metrics.all, square)
    const disk = disks?.get(i)
    if (disk) add(metrics[disk], square)
    if (prior) add(metrics.temporal, change)
    if (edge) add(metrics.edge, square)
    else {
      add(metrics.flat, square)
      if (square > 3 * 32 ** 2) metrics.flat.large++
    }
    const r = reference[p],
      g = reference[p + 1],
      b = reference[p + 2]
    if (!lamp && g > 85 && g - r > 45 && g - b > 12) add(metrics.mint, square)
  }
  return residual
}
try {
  run(home, 'replace', { base: 1, scene: JSON.parse(scene), label: 'Playback' }, executable)
  mkdirSync(cache, { recursive: true })
  const rows = {}
  const masks = orbit ? await diskMasks() : null
  const methods = compareSamplers ? ['split', 'paired'] : modes.length ? modes : supported
  if (compareSamplers && sampleSeed % 2) methods.reverse()
  for (const mode of methods) {
    const filter = compareSamplers ? modes[0] : mode
    const dir = join(output, String(sampleSeed), mode)
    mkdirSync(dir, { recursive: true })
    const metrics = {
      all: score(),
      edge: score(),
      ...(lamp ? {} : { mint: score() }),
      temporal: score(),
      flat: { ...score(), large: 0 },
    }
    if (orbit) Object.assign(metrics, { lens: score(), weight: score() })
    const interior = orbit ? createHash('sha256') : null
    let prior
    const times = []
    for (let frame = 0; frame <= fps; frame++) {
      const name = frame + '.png',
        time = frame / fps,
        path = join(dir, name),
        ref = join(cache, name)
      if (!existsSync(ref))
        render(ref, time, {
          backend: 'cpu',
          samples: config.referenceSamples,
          sampleSeed: config.referenceSeed,
          sampler: 'split',
        })
      times.push(
        render(path, time, {
          backend,
          samples,
          sampler: compareSamplers ? mode : 'split',
          sampleSeed,
          denoise: filter === 'raw' ? false : filter,
        }),
      )
      const pixels = read(path)
      if (interior) {
        for (const i of masks[frame].keys()) interior.update(pixels.subarray(i * 4, i * 4 + 3))
      }
      prior = measure(pixels, read(ref), prior, metrics, masks?.[frame])
    }
    const row = { filter, medianMs: times.sort((a, b) => a - b)[Math.floor(times.length / 2)] }
    for (const [region, { sse, count }] of Object.entries(metrics)) {
      if (!count) throw Error('Empty mask ' + region)
      row[region] = { pixels: count / 3, rmse: Math.sqrt(sse / count) }
      if (region === 'flat') row[region].above32 = metrics.flat.large
    }
    if (interior) row.interiorSha256 = interior.digest('hex')
    rows[mode] = row
    console.error(mode, row)
  }
  if (orbit) {
    const hashes = ['guided', 'diffuse', 'smooth']
      .filter((m) => rows[m])
      .map((m) => rows[m].interiorSha256)
    if (new Set(hashes).size > 1) throw Error('Diffuse filter changed glass or brass interiors')
  }
  writeFileSync(
    join(output, 'results-' + sampleSeed + '.json'),
    JSON.stringify({ config, key, sampleSeed, samples, backend, orbit, lamp, rows }, null, 2) + '\n',
  )
} finally {
  rmSync(home, { recursive: true, force: true })
}
