import type { Body } from './native.js'
import type { JointDrift } from './joint-audit.js'
import { motionKernel, motionLayout } from './rigid-runtime.js'

// motion_v1 | h | N immutable mass records | N writable motion records
const { properties, state } = motionLayout
function mass(b: Body, p: Float64Array, at: number) {
  // A zero spin axis locks every rotation. An absent axis permits free rotation.
  p[at] = b.spinAxis?.lengthSq() === 0 ? 3 : b.tensor ? 2 : b.radius ? 1 : 0
  if (b.spinAxis) b.spinAxis.toArray(p, at + 1)
  else p.fill(0, at + 1, at + 4)
  if (b.tensor && b.inverseTensor) {
    b.tensor.toArray(p, at + 4)
    b.inverseTensor.toArray(p, at + 13)
  } else b.invInertia.toArray(p, at + 4)
}
function write(b: Body, p: Float64Array, at: number) {
  p[at] = 1
  b.position.toArray(p, at + 1)
  b.velocity.toArray(p, at + 4)
  b.spin.toArray(p, at + 7)
  b.orientation.toArray(p, at + 10)
  b.acceleration.toArray(p, at + 14)
  if (b.moment) b.moment.toArray(p, at + 17)
  else p.fill(0, at + 17, at + 20)
}
function read(b: Body, p: Float64Array, at: number, applied?: number[]) {
  b.position.fromArray(p, at + 1)
  b.velocity.fromArray(p, at + 4)
  b.spin.fromArray(p, at + 7)
  b.orientation.fromArray(p, at + 10)
  b.inverse.copy(b.orientation).invert()
  b.travel.fromArray(p, at + 20)
  if (applied) for (let j = 0; j < 3; j++) applied[j] = p[at + 23 + j]
}
let run: ReturnType<typeof motionKernel> | undefined
function solve(p: Float64Array, h: number) {
  run ??= motionKernel()
  p[0] = h
  if (run(p) < 0) throw Error('Invalid rigid motion batch')
}

// Collision previews and verification use the same solver on one body.
const preview = new Float64Array(1 + properties + state)
export function advance(b: Body, h: number, applied?: number[]) {
  mass(b, preview, 1)
  write(b, preview, 1 + properties)
  solve(preview, h)
  read(b, preview, 1 + properties, applied)
}
export function motionBatch(bodies: Body[]) {
  const base = 1 + properties * bodies.length
  const p = new Float64Array(base + state * bodies.length)
  bodies.forEach((b, i) => mass(b, p, 1 + properties * i))
  return (h: number, drift?: Map<string, JointDrift>, linked?: (b: Body) => boolean) => {
    if (!bodies.length) return
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i],
        at = base + i * state
      if (b.enabled) write(b, p, at)
      else p[at] = 0
    }
    solve(p, h)
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i]
      if (!b.enabled) continue
      let spin: number[] | undefined
      if (drift && linked?.(b)) {
        spin = []
        drift.set(b.instance.name, {
          velocity: b.velocity.toArray(),
          acceleration: b.acceleration.toArray(),
          spin,
        })
      }
      read(b, p, base + i * state, spin)
    }
  }
}
