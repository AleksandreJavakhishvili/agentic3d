import { z } from 'zod'
import { sha256 } from './digest.js'
import { meshPacket, type IndexedModel } from './mesh-packet.js'
import { orthographicView } from './optics.js'
import { playbackFrames } from './playback-audit.js'
import { sceneSchema } from './schema.js'

const camera = sceneSchema.shape.camera.pick({ eye: true, target: true, span: true })
type Camera = z.output<typeof camera>
export const visibilityOptions = z.strictObject({
  subjects: z
    .array(z.string().min(1))
    .min(1)
    .max(128)
    .describe('Measure the union of these named meshes. All other meshes are opaque blockers.'),
  cameras: z
    .array(camera)
    .min(1)
    .max(16)
    .optional()
    .describe('Static candidate cameras in mm, Z up. Omit to follow the authored camera.'),
  width: z.int().min(8).max(2048).default(320),
  height: z.int().min(8).max(2048).default(320),
  hz: z.number().positive().max(240).default(24),
  minPixels: z.int().positive().default(1),
  minFraction: z.number().min(0).max(1).default(0.5),
  allowClipping: z.boolean().default(false),
  timeline: z.boolean().default(false),
})
type Options = z.output<typeof visibilityOptions>

function observe(
  model: IndexedModel,
  selected: Set<string>,
  camera: Camera,
  options: Options,
  module?: WebAssembly.Module,
) {
  const names = Object.keys(model.objects)
  const { width, height, minPixels, minFraction, allowClipping } = options
  const batch = meshPacket(model, names, {
    kernel: 'visibility_v1',
    module,
    view: orthographicView(camera),
    selected,
    prefix: [width, height, height / camera.span, 2],
    suffix: [0, 0, width, height],
  })
  if (batch.run() || batch.packet[0] !== -2)
    throw Error('Visibility measurement failed. Check geometry and rebuild the rigid runtime.')
  const clipped = Boolean(batch.packet[1]),
    visible = batch.packet[2]
  const blockers = names
    .flatMap((object, i) => {
      const pixels = batch.packet[3 + i]
      return pixels ? [{ object, pixels }] : []
    })
    .sort((a, b) => b.pixels - a.pixels)
  const projected = blockers.reduce((n, b) => n + b.pixels, visible)
  const fraction = projected ? visible / projected : 0
  return {
    visible,
    projected,
    fraction,
    clipped,
    blockers: blockers.slice(0, 3),
    passed: visible >= minPixels && fraction >= minFraction && (allowClipping || !clipped),
  }
}

// Decode and sample the GLB once. All candidates use identical geometry and times.
export async function auditGlbVisibility(
  bytes: Uint8Array,
  input: z.input<typeof visibilityOptions>,
  module?: WebAssembly.Module,
  cameraAt?: (time: number) => Camera,
) {
  const options = visibilityOptions.parse(input)
  const selected = new Set(options.subjects)
  const cameras = options.cameras?.map((c) => () => c) ?? (cameraAt ? [cameraAt] : [])
  if (!cameras.length) throw Error('Provide cameras or an authored camera sampler')
  const { samples, frames } = await playbackFrames(bytes, 'all', options.hz, module)
  const renders = samples.length * cameras.length
  if (renders * options.width * options.height > 256_000_000)
    throw Error('Reduce visibility resolution, sample rate or camera count')
  type Observation = ReturnType<typeof observe> & { time: number }
  const rows: Observation[][] = cameras.map(() => [])
  let i = 0
  for (const { model } of frames) {
    if (!i) {
      for (const name of selected)
        if (!Object.hasOwn(model.objects, name)) throw Error('Missing subject: ' + name)
      const triangles = Object.values(model.objects).reduce(
        (n, o) => n + model.meshes[o.mesh].indices.length / 3,
        0,
      )
      if (triangles * renders > 100_000_000)
        throw Error('Reduce visibility geometry, sample rate or camera count')
    }
    const time = samples[i++]
    cameras.forEach((sample, j) =>
      rows[j].push({
        time,
        ...observe(model, selected, sceneSchema.shape.camera.parse(sample(time)), options, module),
      }),
    )
  }
  const results = rows.map((row, index) => {
    const failures = row.filter((r) => !r.passed)
    const leastVisible = row.reduce((a, b) => (a.visible <= b.visible ? a : b))
    const mostObscured = row.reduce((a, b) => (a.fraction <= b.fraction ? a : b))
    return {
      index,
      passed: !failures.length,
      failures: failures.length,
      firstFailure: failures[0] ?? null,
      leastVisible,
      mostObscured,
      ...(options.timeline ? { timeline: row } : {}),
    }
  })
  const best = [...results].sort(
    (a, b) =>
      a.failures - b.failures ||
      b.leastVisible.visible - a.leastVisible.visible ||
      b.mostObscured.fraction - a.mostObscured.fraction,
  )[0]
  return {
    sha256: sha256(bytes),
    sampleCount: samples.length,
    passed: best.passed,
    bestIndex: best.index,
    results,
  }
}
