import type { Body } from './native.js'
import type { JointDrift } from './joint-audit.js'
import { fixedBatch, motionLayout } from './rigid-runtime.js'

// motion_v1 | h | N immutable mass records | N writable motion records
const { properties, state } = motionLayout
export function packInertia(
  b: Pick<Body, 'tensor' | 'inverseTensor' | 'radius' | 'invInertia'> & { spinAxis?: Body['spinAxis'] },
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
// bounds_v1 packs only active rotations. A compound shares one root row.
export function rotationBatch(capacity: number) {
  const stride = properties + 12
  const offsets = new Map<Body, number>()
  let batch: ReturnType<typeof fixedBatch> | undefined
  return {
    include(b: Body) {
      if (offsets.has(b)) return
      const at = 2 + stride * offsets.size
      const p = (batch ??= fixedBatch('bounds_v1', 2 + capacity * stride)).packet
      offsets.set(b, at + properties + 10)
      if (b.invMass) packInertia(b, p, at)
      else p[at] = 4 // prescribed rotation
      b.orientation.toArray(p, at + properties)
      b.spin.toArray(p, at + properties + 4)
      if (b.moment) b.moment.toArray(p, at + properties + 7)
      else p.fill(0, at + properties + 7, at + properties + 10)
    },
    run(h: number) {
      if (!batch || !offsets.size) return
      batch.packet[0] = h
      batch.packet[1] = offsets.size
      if (batch.run() < 0) throw Error('Invalid rotation bounds')
    },
    speed(b: Body) {
      return batch!.packet[offsets.get(b)!]
    },
    curvature(b: Body) {
      return batch!.packet[offsets.get(b)! + 1]
    },
    reset() {
      offsets.clear()
    },
  }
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

// schedule_v2 owns the common CCD and motor time grid. Cache immutable mass
// data once per world and sample both sides of a reversible drive prediction.
export function tickSchedule(
  mobile: Body[],
  dt: number,
  limit: number | undefined,
  mounts?: {
    motorCount: number
    sampleMotor(index: number, p: Float64Array, at: number): void
    travel?: { predictTravel(h: number): void; restoreTravel(h: number): void }
  },
) {
  const bodies = mobile.filter(({ instance: { config } }) => config.type === 'dynamic' && config.ccd)
  const motors = limit === undefined ? 0 : (mounts?.motorCount ?? 0)
  const header = 16
  const stride = properties + 24
  const offset = header + stride * bodies.length
  const motorWidth = 12 + 22 + 24
  const { packet: p, run } = fixedBatch('schedule_v3', offset + motorWidth * motors)
  p[0] = dt
  p[2] = limit ?? 1
  p[3] = bodies.length
  bodies.forEach((b, i) => {
    const at = header + i * stride
    packInertia(b, p, at)
    p[at + properties + 1] = b.radius ? 0 : b.bound
  })
  function command(mode: 0 | 1 | 2, fraction = 1) {
    p[7] = mode
    p[8] = fraction
    const result = run()
    if (result === -2)
      throw Error('Native motion requires more than 512 subdivisions. Reduce dt or speed.')
    if (result === -3)
      throw Error(
        'Native motor requires more than 512 subdivisions. Increase motorStepLimit or substeps, or reduce dt.',
      )
    if (result === 1 && mode === 2) return false
    if (result !== 0) throw Error('Invalid rigid tick schedule')
    return true
  }
  // A single world-owned cursor. A split clips the proposed interval,
  // then the next proposal starts at the accepted time.
  const cursor = {
    get count() {
      return p[5]
    },
    get base() {
      return p[9]
    },
    get start() {
      return p[10]
    },
    get boundary() {
      return p[11]
    },
    get subdivision() {
      return p[12]
    },
    get end() {
      return p[13]
    },
    get duration() {
      return p[14]
    },
    get within() {
      return p[15]
    },
    split(fraction: number) {
      command(1, fraction)
      return p[13] < p[11]
    },
    next() {
      return p[13] !== p[5] && command(2)
    },
  }
  // With no CCD or motor rows, every tick uses the same single interval.
  if (!bodies.length && !motors) {
    command(0)
    return () => cursor
  }
  return (obstacle: number, stats: { motorExtraSteps?: number; motorRelaxedIntervals?: number }) => {
    p[1] = obstacle
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i],
        at = header + i * stride + properties
      p[at] = b.enabled ? b.size : 0
      if (!b.enabled) continue
      b.acceleration.toArray(p, at + 2)
      b.orientation.toArray(p, at + 5)
      if (b.moment) b.moment.toArray(p, at + 9)
      else p.fill(0, at + 9, at + 12)
      b.velocity.toArray(p, at + 12)
      b.spin.toArray(p, at + 15)
    }
    if (mounts?.travel && bodies.length) {
      const preview = mounts.travel
      preview.predictTravel(dt)
      try {
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i],
            at = header + i * stride + properties
          b.velocity.toArray(p, at + 18)
          b.spin.toArray(p, at + 21)
        }
      } finally {
        preview.restoreTravel(0)
      }
    }
    for (let i = 0; i < motors; i++) mounts!.sampleMotor(i, p, offset + motorWidth * i)
    command(0)
    if (motors) {
      stats.motorExtraSteps! += p[5] - p[4]
      stats.motorRelaxedIntervals! += p[6]
    }
    return cursor
  }
}

// Cache the pre-solve state for isolated contacts only. A second contact
// invalidates the first even if the second is not a rolling support.
export function rollingBatch(capacity: number) {
  const stride = 27
  let batch: ReturnType<typeof fixedBatch> | undefined
  const slots = new Map<Body, number>()
  const active: Body[] = []
  return {
    reset() {
      slots.clear()
      active.length = 0
    },
    observe(b: Body, normal?: Body['position'], friction = 0) {
      if (slots.has(b) || !normal) {
        slots.set(b, -1)
        return
      }
      batch ??= fixedBatch('rolling_v3', 2 + stride * capacity)
      const at = 2 + stride * active.length
      const p = batch.packet
      slots.set(b, at)
      active.push(b)
      const { x, y } = b.instance.half
      p[at] = b.radius || (b.cylinder && friction > 0 && !b.moment?.lengthSq() ? -Math.max(x, y) : 0)
      p[at + 26] = friction
      normal.toArray(p, at + 1)
      b.velocity.toArray(p, at + 4)
      b.spin.toArray(p, at + 7)
    },
    apply(h: number) {
      if (!active.length || !batch) return
      const p = batch.packet
      let count = 0
      for (const b of active) {
        const source = slots.get(b)!
        if (source < 0) continue
        const at = 2 + stride * count
        if (at !== source) {
          p.copyWithin(at, source, source + 10)
          p[at + 26] = p[source + 26]
        }
        active[count++] = b
        b.velocity.toArray(p, at + 10)
        b.spin.toArray(p, at + 13)
        b.acceleration.toArray(p, at + 16)
        b.position.toArray(p, at + 19)
        b.orientation.toArray(p, at + 22)
      }
      if (!count) return
      p[0] = h
      p[1] = count
      if (batch.run() !== count) throw Error('Invalid rolling pose batch')
      for (let i = 0; i < count; i++) {
        const at = 2 + stride * i,
          b = active[i]
        b.position.fromArray(batch.packet, at + 19)
        b.orientation.fromArray(batch.packet, at + 22)
        b.inverse.copy(b.orientation).invert()
      }
    },
  }
}
