import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { wasmFile } from '../portable/files.js'
import { configSchema, controlsSchema, totalTicks } from './scenario.js'
import { createSession, hz } from './session.js'
import { telemetry } from './run.js'

const member = z.strictObject({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/),
  start: configSchema.shape.start,
  inputs: controlsSchema,
})
export const fleetShape = {
  config: configSchema.prefault({ physics: {} }),
  vehicles: z.array(member).min(2).max(16),
  stride: z.int().min(1).max(72000).default(120),
}
export function simulateFleet(options: z.output<z.ZodObject<typeof fleetShape>>) {
  const { config, vehicles, stride } = options
  const duration = Math.max(...vehicles.map((v) => totalTicks(v.inputs)))
  if (!duration || vehicles.length * (1 + Math.ceil(duration / stride)) > 1024)
    throw Error('Provide inputs and choose a stride that returns at most 1024 vehicle samples')
  const bytes = readFileSync(wasmFile)
  const members = vehicles.map(({ id, start, inputs }, i) => {
    for (const prior of vehicles.slice(0, i)) {
      if (prior.id === id) throw Error('Duplicate vehicle id')
      if (Math.hypot(...start.map((x, j) => x - prior.start[j])) < 0.5)
        throw Error('Vehicle starts overlap')
    }
    const session = createSession(bytes, configSchema.parse({ ...config, start }))
    return { id, session, inputs, index: 0, left: inputs[0]?.ticks ?? 0 }
  })
  const samples: { id: string; data: ReturnType<typeof telemetry> }[] = []
  const capture = () => {
    for (const { id, session } of members) samples.push({ id, data: telemetry(session.state) })
  }
  capture()
  const pairs = members.flatMap((a, i) =>
    members.slice(i + 1).map((b) => ({ a, b, contacts: 0, active: false, closest: Infinity })),
  )
  const idle = [0, 0, 0, 0]
  for (let tick = 1; tick <= duration; tick++) {
    for (const m of members) {
      const u = m.inputs[m.index]
      m.session.step(u ? [u.right, u.forward, u.climb, u.yaw] : idle)
      if (u && --m.left === 0) m.left = m.inputs[++m.index]?.ticks ?? 0
    }
    // Discrete equal mass spherical separation. Ordered iterations handle clusters.
    for (let pass = 0; pass < 4; pass++)
      for (const pair of pairs) {
        const a = pair.a.session,
          b = pair.b.session
        const delta = [0, 1, 2].map((i) => b.state[i] - a.state[i])
        const d = Math.hypot(...delta)
        if (d > 0.50000001) {
          if (!pass) pair.active = false
          pair.closest = Math.min(pair.closest, d)
          continue
        }
        if (!pair.active) pair.contacts++
        pair.active = true
        const n = d > 0 ? delta.map((x) => x / d) : [1, 0, 0]
        const closing = Math.min(
          0,
          n.reduce((v, x, i) => v + x * (b.state[i + 3] - a.state[i + 3]), 0),
        )
        for (const [index, session] of [a, b].entries()) {
          const sign = index === 0 ? -1 : 1
          session.applyContact(
            n.map((x, i) => session.state[i] + (sign * x * Math.max(0, 0.5 - d)) / 2),
            n.map(
              (x, i) =>
                session.state[i + 3] - (sign * x * closing * (1 + config.physics.restitution)) / 2,
            ),
          )
        }
        pair.closest = Math.min(pair.closest, Math.max(0.5, d))
      }
    if (tick % stride === 0 || tick === duration) capture()
  }
  return {
    hz,
    ticks: duration,
    engine: 'wasm',
    samples,
    pairs: pairs.map(({ a, b, contacts, closest }) => ({ a: a.id, b: b.id, contacts, closest })),
  }
}
