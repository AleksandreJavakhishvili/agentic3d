import { z } from 'zod'
import { gameFrames } from './game/capture.js'
import { recording } from './game/inputs.js'
import { motionFrames } from './motion.js'
import type { Scene } from './types.js'

export const sampleShape = {
  times: z
    .array(z.number().min(0).max(60))
    .min(1)
    .max(600)
    .optional()
    .describe('Increasing seconds, default [0]. Includes rigid body simulation.'),
  replay: recording.extend({ ticks: z.array(z.int().nonnegative()).min(1).max(600) }).optional(),
}
const sampleSchema = z.strictObject(sampleShape)
export function auditFrames(scene: Scene, { times, replay }: z.output<typeof sampleSchema>) {
  if (times && replay) throw Error('Choose times or replay ticks')
  const samples = replay?.ticks ?? times ?? [0]
  if (samples.some((v, i) => i > 0 && v <= samples[i - 1]))
    throw Error('Samples must be strictly increasing')
  const frames = replay
    ? gameFrames(scene, { inputs: replay.inputs }, samples)
    : motionFrames(scene, samples)
  const axis = replay ? 'tick' : 'seconds'
  return { frames, axis, samples }
}
