import { z } from 'zod'
import { pathShape } from '../physics/path.js'
import { maxTicks, totalTicks } from '../recording.js'
import { createRecorder, inputTicks, inputSchema } from './inputs.js'
import { createSession } from './session.js'
import type { Frame } from '../types.js'

export const navigationShape = {
  ...pathShape,
  inputs: inputSchema.default([]).describe('Optional controls to replay before planning.'),
  maxTicks: z
    .int()
    .min(0)
    .max(12000)
    .default(2400)
    .describe('Additional movement budget. Zero returns the plan alone.'),
  tolerance: z.number().positive().max(10000).default(0.5).describe('Arrival radius in mm on XY.'),
}

export async function navigateGame(
  frame: Frame,
  options: z.output<z.ZodObject<typeof navigationShape>>,
) {
  const { game } = frame.scene
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const { target, floor, inputs, margin, tolerance } = options
  if (totalTicks(inputs) + options.maxTicks > maxTicks) throw Error('Navigation exceeds recording limit')
  const from = game.player
  const control = game.entities[from]?.controller
  if (!control && options.maxTicks) throw Error('Navigation requires a player controller')
  const session = await createSession(frame)
  const recorder = createRecorder()
  try {
    for (const input of inputTicks(inputs)) {
      if (session.finished) break
      session.step(input)
      recorder.append(input)
    }
    const startTick = recorder.ticks
    const plan = session.planPath({ from, target, floor, margin })
    let next = 1
    const points = plan.waypoints
    let center = session.playerCenter()
    const remaining = () => Math.hypot(center.x - target[0], center.y - target[1])
    if (control) {
      // Slow down before corners to let the velocity controller settle.
      const braking = Math.max((control.speed * 1.5) / control.response, control.speed * session.dt * 4)
      const cornerTolerance = Math.min(tolerance, Math.max(0.05, margin * 0.4))
      const quantize = (n: number) => Math.round(n * 64) / 64 || n
      for (let tick = 0; tick < options.maxTicks && !session.finished && next < points.length; tick++) {
        let dx = points[next][0] - center.x,
          dy = points[next][1] - center.y
        while (next < points.length - 1 && Math.hypot(dx, dy) <= cornerTolerance) {
          next++
          dx = points[next][0] - center.x
          dy = points[next][1] - center.y
        }
        if (remaining() <= tolerance) break
        const divisor = Math.max(braking, Math.hypot(dx, dy))
        const input = { x: quantize(dx / divisor), y: quantize(dy / divisor) }
        session.step(input)
        recorder.append(input)
        center = session.playerCenter()
      }
    }
    const { status, ticks, score } = session.snapshot()
    return {
      backend: session.backend,
      dt: session.dt,
      startTick,
      ticks,
      status,
      score,
      plan,
      position: center.toArray(),
      remaining: remaining(),
      reached: remaining() <= tolerance,
      replay: recorder.snapshot(),
    }
  } finally {
    session.free()
  }
}
