import type { Body } from './native.js'
import type { JointDrift } from './joint-audit.js'
import { fixedBatch, motionLayout } from './rigid-runtime.js'

// motion_v1 | h | N immutable mass records | N writable motion records
const { properties, state } = motionLayout
export function packInertia(
  b: Pick<Body, 'spinAxis' | 'tensor' | 'inverseTensor' | 'radius' | 'invInertia'>,
  p: Float64Array,
  at: number,
) {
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
function motionBuffer(count: number) {
  const { packet, run } = fixedBatch('motion_v1', 1 + count * (properties + state))
  return {
    packet,
    step(h: number) {
      packet[0] = h
      if (run() < 0) throw Error('Invalid rigid motion batch')
    },
  }
}

// A probe can run between live substeps and must leave the world buffer intact.
let probe: ReturnType<typeof motionBuffer> | undefined
export function advance(b: Body, h: number, applied?: number[]) {
  const { packet: preview, step } = (probe ??= motionBuffer(1))
  packInertia(b, preview, 1)
  write(b, preview, 1 + properties)
  step(h)
  read(b, preview, 1 + properties, applied)
}
export function motionBatch(bodies: Body[]) {
  const base = 1 + properties * bodies.length
  if (!bodies.length) return () => {}
  const { packet: p, step } = motionBuffer(bodies.length)
  bodies.forEach((b, i) => packInertia(b, p, 1 + properties * i))
  return (h: number, drift?: Map<string, JointDrift>, linked?: (b: Body) => boolean) => {
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i],
        at = base + i * state
      if (b.enabled) write(b, p, at)
      else p[at] = 0
    }
    step(h)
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

// path_v1 | tick duration | fraction (-1 prepares) | body (-1 selects all)
// Each row holds one tick's path and a separate sample for contact queries.
export function kinematicPaths(bodies: Body[], dt: number) {
  if (!bodies.length) return
  const stride = 38
  const { packet: p, run } = fixedBatch('path_v1', 3 + stride * bodies.length)
  const indices = new Map<Body, number>()
  p[0] = dt
  bodies.forEach((b, i) => {
    indices.set(b, i)
    const at = 3 + i * stride
    b.instance.center.toArray(p, at)
    p[at + 3] = b.instance.half.length() + b.instance.center.length()
  })
  function evaluate(u: number, index = -1) {
    p[1] = u
    p[2] = index
    if (run() < 0) throw Error('Invalid kinematic path')
  }
  function readSample(b: Body, i: number) {
    const at = 3 + i * stride
    b.position.fromArray(p, at + 25)
    b.orientation.fromArray(p, at + 28)
    b.inverse.copy(b.orientation).invert()
    b.velocity.fromArray(p, at + 32)
    b.travel.fromArray(p, at + 35)
  }
  return {
    prepare(seconds: number) {
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i],
          at = 3 + i * stride
        const target = b.instance.drive!(seconds)
        b.position.toArray(p, at + 4)
        b.orientation.toArray(p, at + 7)
        target.position.toArray(p, at + 11)
        target.rotation.toArray(p, at + 14)
      }
      evaluate(-1)
      let sweep = 0
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i],
          at = 3 + i * stride
        b.spin.fromArray(p, at + 21)
        if (b.enabled) sweep = Math.max(sweep, p[at + 24])
      }
      return sweep
    },
    probe(source: Body, copy: Body, u: number) {
      const i = indices.get(source)!
      evaluate(u, i)
      readSample(copy, i)
    },
    apply(u: number) {
      evaluate(u)
      for (let i = 0; i < bodies.length; i++) readSample(bodies[i], i)
    },
  }
}
