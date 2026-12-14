import { totalTicks, maxTicks } from '../recording.js'
export { totalTicks } from '../recording.js'
import { z } from 'zod'

const coordinate = z.number().min(-250).max(250)
const extent = z.number().min(0.1).max(100)
const bound = z.number().min(-10).max(10)
const axis = z.number().min(-1).max(1).default(0)
export const weatherShape = {
  wind: z
    .tuple([bound, bound, bound])
    .describe('World air velocity in metres per second')
    .default([0, 0, 0]),
  gust: z.number().min(0).max(5).default(0),
  seed: z.int().min(0).max(4294967295).default(42),
}
export const physicsSchema = z.strictObject({
  model: z.enum(['classic', 'enhanced']).default('enhanced'),
  airDensity: z.number().min(0.6).max(1.6).default(1.225),
  friction: z.number().min(0).max(1).default(0.55),
  restitution: z.number().min(0).max(0.6).default(0.08),
  motorLag: z.number().min(0.01).max(0.3).default(0.035),
  resistance: z.number().min(0).max(0.12).default(0.045),
  noiseScale: z.number().min(0).max(5).default(1),
  gpsTicks: z.int().min(1).max(240).default(12),
  shear: z.number().min(0).max(0.15).default(0.12),
})
export const configSchema = z
  .strictObject({
    // Unversioned recordings retain their original flight model.
    physics: physicsSchema.prefault({ model: 'classic' }),
    massKg: z.number().min(0.5).max(2).default(1),
    batteryWh: z.number().min(0.001).max(200).default(30),
    ...weatherShape,
    start: z.tuple([coordinate, coordinate, z.number().min(0.25).max(250)]).default([0, 0, 2]),
    boxes: z
      .array(z.tuple([coordinate, coordinate, coordinate, extent, extent, extent]))
      .max(64)
      .describe('Axis-aligned obstacles [centerX,centerY,centerZ,width,depth,height] in metres')
      .default([
        [-3, 9, 1.75, 1, 1, 3.5],
        [3, 9, 1.75, 1, 1, 3.5],
        [0, 9, 3.85, 7, 1, 0.7],
        [-7, 18, 1, 4, 4, 2],
        [6, 23, 1.5, 3, 3, 3],
        [0, 32, 0.5, 5, 5, 1],
      ]),
  })
  .refine(
    ({ start, boxes }) =>
      boxes.every(
        (b) =>
          Math.hypot(...start.map((x, i) => Math.max(0, Math.abs(x - b[i]) - b[i + 3] / 2))) >= 0.25,
      ),
    'Start overlaps a training obstacle',
  )
export const inputSchema = z.strictObject({
  ticks: z.int().min(1).max(maxTicks),
  right: axis,
  forward: axis,
  climb: axis,
  yaw: axis,
})
export const controlsSchema = z
  .array(inputSchema)
  .max(maxTicks)
  .refine((i) => totalTicks(i) <= maxTicks, 'Recording exceeds 10 minutes at 120 Hz')
export const droneSchema = z.strictObject({
  config: configSchema.prefault({}),
  inputs: controlsSchema.default([]),
})
export type Scenario = z.output<typeof droneSchema>
