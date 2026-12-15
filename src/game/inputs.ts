import { z } from 'zod'
import { maxTicks, totalTicks } from '../recording.js'

const axis = z.number().min(-1).max(1)
const maxRun = 600
export const controlsSchema = z.strictObject({ x: axis, y: axis, action: z.boolean().optional() })
export const inputSchema = z
  .array(controlsSchema.extend({ ticks: z.int().min(1).max(maxRun) }))
  .max(maxTicks)
  .refine((inputs) => totalTicks(inputs) <= maxTicks, 'Recording exceeds 72000 simulation ticks')
export const recording = z.strictObject({ inputs: inputSchema })
export type Recording = z.input<typeof recording>
type Run = Recording['inputs'][number]
export type Input = Omit<Run, 'ticks'>

export function* inputTicks(inputs: Run[]) {
  for (const { ticks, ...axes } of inputs) for (let i = 0; i < ticks; i++) yield axes
}

// Capture exactly what reached the simulator, including fractional touch axes.
export function createRecorder() {
  const inputs: Run[] = []
  let ticks = 0
  return {
    get ticks() {
      return ticks
    },
    append({ x, y, action }: Input) {
      if (ticks >= maxTicks) return
      const last = inputs.at(-1)
      if (last && last.ticks < maxRun && last.x === x && last.y === y && !!last.action === !!action)
        last.ticks++
      else inputs.push({ x, y, ...(action ? { action: true } : {}), ticks: 1 })
      ticks++
    },
    snapshot(): Recording {
      return { inputs: inputs.map((run) => ({ ...run })) }
    },
  }
}
