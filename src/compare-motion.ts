import { z } from 'zod'
import { fixedBatch } from './physics/rigid-runtime.js'
import { decodePlayback, playbackGrid } from './playback-audit.js'
import { sha256 } from './digest.js'

const rule = z
  .strictObject({
    objects: z
      .array(z.string().min(1).max(256))
      .min(1)
      .max(256)
      .refine((a) => new Set(a).size === a.length, 'Duplicate object'),
    start: z.number().nonnegative().default(0),
    end: z.number().nonnegative().optional(),
    mode: z
      .enum(['pose', 'center', 'basis'])
      .default('pose')
      .describe(
        'Compare transformed local bounds corners, only center positions, or orientation and size ignoring translation.',
      ),
    gain: z
      .number()
      .min(-100)
      .max(100)
      .default(1)
      .describe('Multiply original world displacement from the start of this window by this factor.'),
    toleranceMm: z.number().nonnegative().default(0.01),
  })
  .refine((r) => r.mode !== 'basis' || r.gain === 1, 'A basis check ignores translation')
export const compareMotionShape = {
  checks: z.array(rule).min(1).max(128),
  grid: z
    .enum(['reference', 'both'])
    .default('reference')
    .describe('Sample original keys or both clips’ keys, plus window boundaries.'),
  substeps: z.int().min(1).max(120).default(1),
}
export const comparisonShape = {
  ...compareMotionShape,
  timeScale: z
    .number()
    .positive()
    .default(1)
    .describe(
      'Expected delivery duration divided by reference duration. Checks and reported times use reference seconds.',
    ),
}
const schema = z.strictObject(comparisonShape)

export async function compareGlbMotion(
  reference: Uint8Array,
  delivery: Uint8Array,
  input: z.input<typeof schema>,
  module?: WebAssembly.Module,
) {
  const { checks, grid, substeps, timeScale } = schema.parse(input)
  const rows = checks.flatMap(({ objects, ...r }) => objects.map((object) => ({ ...r, object })))
  const names = new Set(rows.map((r) => r.object))
  if (names.size > 256 || rows.length > 512)
    throw Error('Compare at most 256 meshes and 512 object windows')
  const a = await decodePlayback(reference, names, module)
  const b = await decodePlayback(delivery, names, module)
  // Both endpoints are independently rounded to glTF FLOAT. Retain strict
  // duration equality by default. Map the two actual endpoints exactly.
  if (
    !a.duration ||
    !b.duration ||
    (timeScale === 1
      ? a.duration !== b.duration
      : Math.abs(b.duration - a.duration * timeScale) > b.duration * 2 ** -22)
  )
    throw Error('Expected positive clip durations matching timeScale')
  const scale = b.duration / a.duration
  const keys = new Set(a.keys)
  if (grid === 'both') for (const t of b.keys) keys.add(t === b.duration ? a.duration : t / scale)
  for (const row of rows) {
    const first = Math.fround(row.start),
      last = Math.fround(row.end ?? a.duration)
    if (first > last || last > a.duration) throw Error('Comparison window outside clip or reversed')
    keys.add(first)
    keys.add(last)
  }
  const count = 1 + (keys.size - 1) * substeps
  if (count > 4096 || count * names.size > 76800) throw Error('Too many comparison poses')
  const { times, at } = playbackGrid(keys, substeps)
  const size = 3 + names.size * (12 + 32 * count) + 6 * rows.length
  const batch = fixedBatch('compare_poses_v1', size, module)
  const packet = batch.packet
  packet.set([names.size, count, rows.length])
  const indices = new Map<string, number>()
  let offset = 3
  for (const id of names) {
    indices.set(id, indices.size)
    packet.set(a.boundsOf(id), offset)
    packet.set(b.boundsOf(id), offset + 6)
    offset += 12
  }
  for (const clip of [a, b]) {
    const matrices = clip.capture(
      clip === a || scale === 1 ? times : times.map((t) => (t === a.duration ? b.duration : t * scale)),
    )
    packet.set(matrices, offset)
    offset += matrices.length
  }
  const modes = { pose: 0, center: 1, basis: 2 }
  for (const r of rows) {
    packet.set(
      [
        indices.get(r.object)!,
        at(r.start),
        at(r.end ?? a.duration),
        modes[r.mode],
        r.gain,
        r.toleranceMm,
      ],
      offset,
    )
    offset += 6
  }
  if (batch.run()) throw Error('Invalid motion comparison')
  const results = rows.map((row, i) => {
    const [maxErrorMm, worst, failures, first] = batch.packet.subarray(4 * i, 4 * i + 4)
    return {
      ...row,
      end: row.end ?? a.duration,
      maxErrorMm,
      worstTime: times[worst],
      failures,
      firstFailure: failures ? times[first] : null,
    }
  })
  return {
    passed: results.every((r) => !r.failures),
    sampleCount: count,
    ...(timeScale !== 1 && { timeScale }),
    referenceSha256: sha256(reference),
    sha256: sha256(delivery),
    results,
  }
}
