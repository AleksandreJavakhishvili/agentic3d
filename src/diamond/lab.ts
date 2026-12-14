import { rotateRig } from '../optics.js'
import { ringParameters } from '../ring.js'
import { sceneSchema } from '../schema.js'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { z } from 'zod'
import example from '../../examples/allegra.json' with { type: 'json' }
import { assetBounds } from '../assets.js'
import { evaluate } from '../scene.js'
import { traceImage, qualityShape } from '../tracer.js'
import type { Scene } from '../types.js'
import { exportDirectory } from '../workspace.js'
import { analyzeCut, opticsSchema, opticalEngine } from './analysis.js'
import { cutGeometry, cutSchema } from './cuts.js'
import { report, type Candidate } from './report.js'

const rig = z.enum(['studio', 'strip', 'pin', 'scene'])
export const diamondShape = {
  ...qualityShape,
  view: z.enum(['loose', 'ring']).default('loose'),
  cuts: z.array(cutSchema).min(1).max(24).optional(),
  rigs: z.array(rig).min(1).max(4).default(['studio']),
  steps: z.int().min(2).max(36).default(6),
  size: z.int().min(64).max(1024).default(384),
  samples: z.int().min(1).max(1024).default(64),
  color: z
    .string()
    .regex(/^#[a-fA-F0-9]{6}$/)
    .optional(),
  optics: opticsSchema,
}
type Options = z.output<z.ZodObject<typeof diamondShape>>
type Cut = z.output<typeof cutSchema>

function lighting(name: z.output<typeof rig>, source: Scene): Pick<Scene, 'lights' | 'environment'> {
  if (name === 'scene') return { lights: source.lights, environment: source.environment }
  const lights = sceneSchema.shape.lights.parse(example.lights)
  if (name === 'strip') {
    Object.assign(lights.key, { size: 33, height: 3, roll: 30 })
    Object.assign(lights.strip, { size: 2, height: 29, roll: 20 })
    Object.assign(lights.rim, { size: 4, height: 25 })
    return { lights, environment: { strength: 0.65, yaw: 40 } }
  }
  if (name === 'pin') {
    for (const light of Object.values(lights)) {
      light.size = 2.5
      light.power *= 0.36
    }
    return { lights, environment: { strength: 0.36, yaw: 95 } }
  }
  return { lights, environment: { strength: 1, yaw: 0 } }
}

export function stoneIor(source: Scene) {
  const stone = source.materials.stone
  return (stone?.kind === 'glass' ? stone.ior : undefined) ?? 2.417
}

function studyScene(
  source: Scene,
  cut: Cut,
  dimensions: [number, number, number],
  options: Options,
): Scene {
  const original = source.materials.stone
  const glass =
    original?.kind === 'glass'
      ? original
      : { kind: 'glass' as const, roughness: 0.003, color: '#ffffff' }
  const stone = {
    ...glass,
    color: options.color ?? glass.color,
    ior: stoneIor(source),
    dispersion: glass.dispersion ?? 0.035,
  }
  if (options.view === 'ring') {
    const { cut: _, ...parameters } = cut
    const y = -ringParameters.parse(source.parameters).innerDiameter / 2 - 2.04
    return {
      ...source,
      parameters: { ...source.parameters, ...parameters },
      materials: { ...source.materials, stone },
      camera: { eye: [1, y - 32, 4], target: [0, y, 0], span: 3.35 },
    }
  }
  return {
    version: 1,
    name: cut.cut,
    generator: 'assembly',
    parameters: {},
    materials: { stone },
    shapes: { gem: { kind: 'diamond', ...cut } },
    parts: {
      gem: { shape: 'procedural', asset: 'gem', position: [0, 0, 0], dimensions, material: 'stone' },
    },
    camera: { eye: [3, -6, 42], target: [0, 0, 0], span: 5.94 },
    exposure: source.exposure,
    lights: {},
  }
}

function luma(png: Buffer) {
  const { data, width, height } = PNG.sync.read(png)
  return Float32Array.from(
    { length: width * height },
    (_, i) => (0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2]) / 255,
  )
}
function difference(a: Float32Array, b: Float32Array) {
  let delta = 0
  for (let i = 0; i < a.length; i++) delta += Math.abs(a[i] - b[i])
  return delta / a.length
}
const url = (png: Buffer) => 'data:image/png;base64,' + png.toString('base64')

export async function diamondLab(
  { scene, revision }: { scene: Scene; revision: number },
  options: Options,
) {
  const { view, steps, size, samples, toneMapping, denoise, adaptive, sampler, sampleSeed } = options
  const rigs = [...new Set(options.rigs)]
  const cuts =
    options.cuts ??
    (view === 'ring'
      ? [0.53, 0.57, 0.61].map((tableRatio) => cutSchema.parse({ tableRatio }))
      : cutSchema.shape.cut.unwrap().options.map((cut) => cutSchema.parse({ cut })))
  if (view === 'ring' && (scene.generator !== 'eternity-band' || cuts.some((c) => c.cut !== 'round')))
    throw Error('Ring studies need an eternity-band revision and round cuts')
  const pixels = steps * size * size * cuts.length * rigs.length
  if (pixels > 32e6 || pixels * samples > 12e9)
    throw Error('Study exceeds render budget. Reduce size, steps, samples or candidates.')
  const { engine: optics } = opticalEngine(options.optics)
  const directory = await exportDirectory(revision)
  const angles = Array.from({ length: steps }, (_, i) => (360 * i) / steps)
  const items: Candidate[] = []
  let backend = options.backend
  const summaries = []
  for (const [index, cut] of cuts.entries()) {
    const geometry = cutGeometry(cut)
    const dimensions = assetBounds(geometry.positions).extent.map((v) => 5 * v) as [
      number,
      number,
      number,
    ]
    const base = studyScene(scene, cut, dimensions, options)
    const { map, ...metrics } = analyzeCut(geometry, {
      optics,
      ior: stoneIor(base),
      size: Math.min(size, 256),
    })
    const mapFile = 'map-' + index + '.png'
    await writeFile(join(directory, mapFile), map)
    for (const rig of rigs) {
      const id = cut.cut + '-' + index + '-' + rig
      const { scene: candidate, model } = evaluate({ ...base, ...lighting(rig, scene) })
      const frames: string[] = [],
        files: string[] = []
      let first: Float32Array | undefined,
        last: Float32Array | undefined,
        delta = 0
      for (const [step, angle] of angles.entries()) {
        const image = await traceImage(
          { scene: rotateRig(candidate, angle), model },
          {
            width: size,
            height: size,
            samples,
            toneMapping,
            denoise,
            adaptive,
            sampler,
            sampleSeed,
            backend,
          },
        )
        backend = image.backend === 'metal' ? 'metal' : 'cpu'
        const current = luma(image.png)
        if (last) delta += difference(current, last)
        first ??= current
        last = current
        const file = id + '-' + step + '.png'
        await writeFile(join(directory, file), image.png)
        files.push(file)
        frames.push(url(image.png))
      }
      const sparkle = (delta + difference(first!, last!)) / steps
      const label =
        cut.cut +
        ' · ' +
        rig +
        ' · ' +
        Number((100 * cut.tableRatio).toFixed(2)) +
        '% · ' +
        cut.crownAngle +
        '° / ' +
        cut.pavilionAngle +
        '°'
      const entry = { id, label, ...cut, ...metrics, sparkle }
      items.push({ ...entry, scene: candidate, frames, map: url(map) })
      const file = id + '.json'
      await writeFile(join(directory, file), JSON.stringify(candidate))
      summaries.push({ ...entry, rig, scene: file, map: mapFile, frames: files })
    }
  }
  const result = {
    revision,
    view,
    angles,
    backend,
    optics,
    size,
    samples,
    toneMapping,
    denoise,
    adaptive,
    sampler,
    sampleSeed,
    items: summaries,
  }
  const html = join(directory, 'index.html')
  await writeFile(join(directory, 'study.json'), JSON.stringify(result, null, 2))
  await writeFile(html, report(items, angles))
  return { ...result, directory, html }
}
