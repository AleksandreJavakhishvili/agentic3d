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

function observe(names: string[], packet: Float64Array, options: Options) {
  const { minPixels, minFraction, allowClipping } = options
  if (packet[0] !== -2) throw Error('Rebuild the rigid runtime for batched visibility')
  const clipped = Boolean(packet[1]),
    visible = packet[2]
  const blockers = names
    .flatMap((object, i) => {
      const pixels = packet[3 + i]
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
  const { samples, frames, morphs } = await playbackFrames(bytes, 'all', options.hz, module)
  const renders = samples.length * cameras.length
  if (renders * options.width * options.height > 256_000_000)
    throw Error('Reduce visibility resolution, sample rate or camera count')
  type Observation = ReturnType<typeof observe> & { time: number }
  const rows: Observation[][] = cameras.map(() => [])
  // Rigid poses share mesh buffers. Morph positions change each frame,
  // so only the simultaneous views can share a packet in that case.
  const { width, height } = options
  const views: {
    objects: IndexedModel['objects']
    view: ReturnType<typeof orthographicView>
    scale: number
  }[] = []
  let offset = 0
  for (const { model } of frames) {
    const names = Object.keys(model.objects)
    if (!offset) {
      for (const name of selected)
        if (!Object.hasOwn(model.objects, name)) throw Error('Missing subject: ' + name)
      const triangles = Object.values(model.objects).reduce(
        (n, o) => n + model.meshes[o.mesh].indices.length / 3,
        0,
      )
      if (triangles * renders > 100_000_000)
        throw Error('Reduce visibility geometry, sample rate or camera count')
    }
    const time = samples[offset++]
    for (const sample of cameras) {
      const camera = sceneSchema.shape.camera.parse(sample(time))
      views.push({ objects: model.objects, view: orthographicView(camera), scale: height / camera.span })
    }
    if (!morphs.size && offset < samples.length) continue
    const [first, ...extraViews] = views
    const batch = meshPacket({ objects: first.objects, meshes: model.meshes }, names, {
      kernel: 'visibility_v1',
      module,
      selected,
      view: first.view,
      extraViews,
      prefix: [width, height, first.scale, 3],
      suffix: [views.length, 0, 0, 0],
    })
    if (batch.run())
      throw Error('Visibility measurement failed. Check geometry and rebuild the rigid runtime.')
    const stride = 3 + names.length
    for (let j = 0; j < views.length; j++) {
      const row = rows[j % cameras.length]
      row.push({
        time: samples[row.length],
        ...observe(names, batch.packet.subarray(j * stride, (j + 1) * stride), options),
      })
    }
    views.length = 0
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
