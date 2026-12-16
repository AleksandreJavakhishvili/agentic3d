import { z } from 'zod'
import { fixedBatch } from './physics/rigid-runtime.js'

const length = z.number().min(0.001).max(10000)
const coordinate = z.number().min(-10000).max(10000)
const count = z.int().min(1).max(32)
const bore = z.strictObject({
  diameter: length.describe('Diameter at the vertices of the inscribed bore polygon in mm.'),
  at: z
    .tuple([coordinate, coordinate])
    .default([0, 0])
    .describe('Group center in local XY millimetres.'),
  pattern: z
    .union([
      z.strictObject({
        count: count.min(2),
        pitchDiameter: length,
        startDegrees: z.number().min(-360).max(360).default(0),
      }),
      z.strictObject({ columns: count, rows: count, pitch: z.tuple([length, length]) }),
    ])
    .optional()
    .describe('Omit for a single hole. Circles start on +X and run counterclockwise.'),
})
export const plateSchema = z.strictObject({
  kind: z.literal('plate'),
  size: z
    .tuple([length, length, length])
    .describe('Full width, height and thickness in mm. Must match part dimensions.'),
  round: z.boolean().default(false).describe('Disk with equal width and height.'),
  bores: z.array(bore).min(1).max(32),
  segments: z.int().min(8).max(128).multipleOf(4).default(24),
  bevel: z.number().nonnegative().max(5000).default(0),
  minWeb: z
    .number()
    .nonnegative()
    .max(10000)
    .default(0)
    .describe('Minimum material between openings or a bore and the outside after bevel, in mm.'),
})
type Plate = z.output<typeof plateSchema>

export function plateLayout(input: z.input<typeof plateSchema>, module?: WebAssembly.Module) {
  const { size, round, bores, segments, bevel, minWeb } = plateSchema.parse(input)
  if (round && size[0] !== size[1]) throw Error('A round plate needs equal width and height')
  // One shared buffer holds the group records, then at most 1024 XY vertices.
  const start = 8 + 8 * bores.length
  const batch = fixedBatch('plate_v1', start + 4 + 2 * 1024, module)
  batch.packet.set([...size, bevel, minWeb, segments, bores.length, Number(round)])
  for (const [i, { at, diameter, pattern }] of bores.entries()) {
    const offset = 8 + i * 8
    if (!pattern) batch.packet.set([0, ...at, diameter], offset)
    else if ('count' in pattern)
      batch.packet.set(
        [1, ...at, diameter, pattern.count, pattern.pitchDiameter, pattern.startDegrees],
        offset,
      )
    else batch.packet.set([2, ...at, diameter, pattern.columns, pattern.rows, ...pattern.pitch], offset)
  }
  const code = batch.run()
  const packet = batch.packet.subarray(start)
  if (code === -2)
    throw Error(
      'Plate exceeds 32 holes or 1024 vertices per layer. Reduce the pattern count or segments.',
    )
  if (code === -4) throw Error('Plate bevel must be less than half the thickness')
  if (code !== 0 && code !== -3) throw Error('Invalid plate layout')
  const report = {
    holeCount: packet[0],
    webLowerBoundMm: packet[1],
    hole: packet[2],
    neighbor: packet[3] < 0 ? ('boundary' as const) : packet[3],
  }
  if (code === -3) return { passed: false as const, ...report }
  let offset = 4
  const loop = (n: number) =>
    Array.from({ length: n }, (): [number, number] => {
      const point: [number, number] = [packet[offset], packet[offset + 1]]
      offset += 2
      return point
    })
  const polygon = loop(round ? segments : 4)
  const holes = Array.from({ length: report.holeCount }, () => loop(segments))
  return {
    passed: true as const,
    ...report,
    profile: { kind: 'extrude' as const, polygon, holes, depth: size[2], bevel },
  }
}

export function plateProfile(shape: Plate) {
  const layout = plateLayout(shape)
  if (!layout.passed)
    throw Error(
      `Plate hole ${layout.hole} to ${layout.neighbor} has a web lower bound of ${layout.webLowerBoundMm} mm. Require positive clearance and at least ${shape.minWeb} mm.`,
    )
  return layout.profile
}
