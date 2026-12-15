import { createSession } from './session.js'
import { controlsSchema } from './inputs.js'
import type { Frame } from '../types.js'

export async function openGame(frame: Frame) {
  const run = await createSession(frame)
  return {
    dt: run.dt,
    step(input: unknown) {
      run.step(controlsSchema.parse(input))
      return run.finished
    },
    snapshot: run.visualSnapshot,
    free: run.free,
  }
}
