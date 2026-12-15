import type { strandReaction } from './strand-reaction.js'
import { fixedBatch } from './rigid-runtime.js'
import { type Matrix4, Vector3 } from 'three'

// Two lengths, four world-space rest vectors, then current and previous
// positions of each mobile node.
export const layout = {
  stride: 26,
  baseIndex: 2,
  normalIndex: 5,
  jointTarget: 8,
  tipTarget: 11,
  joint: 14,
  tip: 20,
}
const { stride, baseIndex } = layout

type ContactLayer = {
  name: string
  data: Float64Array
  radius: number
  selfCollision: boolean
  driven?: Matrix4
  body?: number
  relativeMass?: number
  iterations: number
  ccd?: boolean
  velocity?: Float64Array
}

export function strandContacts(inputs: ContactLayer[], reaction?: ReturnType<typeof strandReaction>) {
  const continuous = inputs.some((layer) => layer.ccd)
  let count = 0
  const layers = inputs.map((input) => {
    const start = count
    count += input.data.length / stride
    return {
      ...input,
      inverseMass: 1 / (input.relativeMass ?? 1),
      start,
      previous: continuous || reaction ? new Float64Array(input.data.length) : undefined,
      sweptCorrections: 0,
      sweepLimitHits: 0,
      firstSweepFraction: 1,
      contactingStrands: 0,
      collisionPasses: 0,
      changed: false,
    }
  })
  type Layer = (typeof layers)[number]
  const owners = new Array<Layer>(count)
  for (const layer of layers) owners.fill(layer, layer.start, layer.start + layer.data.length / stride)
  const header = 20
  const nodes = 5 + header * layers.length
  const previous = nodes + count * stride
  const flags = previous + (continuous ? count * stride : 0)
  const events = flags + count
  let capacity = reaction ? Math.max(16, count) : 0
  const freeSweep = continuous && !reaction
  let batch = fixedBatch('pairs_v1', events + (freeSweep ? 6 * count : 8 * capacity))
  const touched = new Float64Array(count)
  const a = new Vector3(),
    b = new Vector3(),
    n = new Vector3()
  let reports: Map<Layer, Residual> | undefined
  let substep = 0,
    substeps = 1
  function reset(clearSweeps = true) {
    reports = undefined
    for (const layer of layers) {
      if (clearSweeps) {
        layer.sweptCorrections = 0
        layer.sweepLimitHits = 0
        layer.firstSweepFraction = 1
      }
      layer.contactingStrands = 0
      layer.collisionPasses = 0
    }
    touched.fill(0)
  }
  function move(data: Float64Array, index: number, weight: number) {
    for (let k = 0; k < 3; k++) data[index + k] += weight * n.getComponent(k)
  }
  // Measure exactly the same tapered-link objective without moving any
  // nodes. One strand pair may have up to four overlapping link pairs.
  type Residual = {
    crossLayerLinks: number
    overlappingLinks: number
    maxSquaredDeficitMm2: number
    worstOverlap?: {
      secondLayer?: string
      firstLink: number
      secondLink: number
      s: number
      t: number
      depthMm: number
    }
  }
  function speed(layer: Layer, i: number, weight: number, coupled: boolean) {
    const k = (i >> 1) * 6
    const middle = a.fromArray(layer.velocity!, k).dot(n)
    if (coupled) {
      if (!layer.driven) return middle * (1 - weight)
      const root = a.fromArray(layer.data, (i >> 1) * stride + baseIndex)
      const drift = root.sub(b.copy(root).applyMatrix4(layer.driven))
      return middle * (1 - weight) + drift.dot(n) * weight
    }
    const end =
      i & 1
        ? a.fromArray(layer.velocity!, k + 3).dot(n)
        : a
            .fromArray(layer.data, (i >> 1) * stride + baseIndex)
            .sub(b.fromArray(layer.previous!, (i >> 1) * stride + baseIndex))
            .dot(n)
    return middle * (1 - weight) + end * weight
  }
  // Positions have already been projected. Ordered reactions read only
  // the fixed roots and velocities, which are unchanged by projection.
  function respond(packet: Float64Array, offset: number) {
    const firstId = packet[offset],
      secondId = packet[offset + 1]
    const left = owners[firstId >> 1],
      right = owners[secondId >> 1]
    const i = firstId - 2 * left.start,
      j = secondId - 2 * right.start
    const ai = (i >> 1) * stride,
      bi = (j >> 1) * stride
    const s = packet[offset + 2],
      t = packet[offset + 3]
    n.fromArray(packet, offset + 4)
    const inverseEffectiveMass = packet[offset + 7]
    const p = 1 - s,
      q = 1 - t,
      r = i & 1 ? s : 0,
      h = j & 1 ? t : 0
    const equal = left.inverseMass === right.inverseMass
    const invLeft = equal ? 1 : left.inverseMass,
      invRight = equal ? 1 : right.inverseMass
    if (!left.velocity || !right.velocity) throw Error('Missing strand velocity')
    const first =
      !(i & 1) && reaction
        ? reaction.root(left.body, left.data, ai + baseIndex, s, left.name)
        : undefined
    const second =
      !(j & 1) && reaction
        ? reaction.root(right.body, right.data, bi + baseIndex, -t, right.name)
        : undefined
    const response =
      first || second
        ? reaction!.response(n, first, second, equal ? (left.relativeMass ?? 1) : 1)
        : undefined
    const approach =
      speed(left, i, s, !!first?.dynamic) -
      speed(right, j, t, !!second?.dynamic) +
      (response?.speed ?? 0)
    if (approach < 0) {
      const impulse = -approach / (inverseEffectiveMass + (response?.inverseMass ?? 0))
      response?.apply(impulse)
      const x = (i >> 1) * 6,
        y = (j >> 1) * 6
      move(left.velocity, x, invLeft * p * impulse)
      move(right.velocity, y, -invRight * q * impulse)
      if (r) move(left.velocity, x + 3, invLeft * r * impulse)
      if (h) move(right.velocity, y + 3, -invRight * h * impulse)
    }
  }

  function scan(iteration: number, inspect = false): boolean {
    const velocities = freeSweep && !inspect && iteration === 0
    const input = batch.packet
    input.set([layers.length, count, inspect ? -1 : iteration, +continuous, Number(!!reaction)])
    for (const [i, layer] of layers.entries()) {
      input.set(
        [
          layer.data.length / stride,
          layer.radius,
          layer.inverseMass,
          +layer.selfCollision,
          Number(!!layer.ccd),
          layer.iterations,
          Number(!!layer.velocity),
        ],
        5 + i * header,
      )
      input.set(layer.data, nodes + layer.start * stride)
      if (velocities && layer.velocity) input.set(layer.velocity, events + layer.start * 6)
      if (continuous && !inspect && iteration === 0)
        input.set(layer.previous!, previous + layer.start * stride)
    }
    input.set(touched, flags)
    const result = batch.run()
    if (result === -2) {
      // Retry before committing any partial motion or reactions.
      capacity *= 2
      batch = fixedBatch('pairs_v1', events + 8 * capacity)
      return scan(iteration, inspect)
    }
    if (result < 0) throw Error('Invalid strand collision group')
    const output = batch.packet
    if (!inspect) touched.set(output.subarray(flags, events))
    let changed = false
    for (const [i, layer] of layers.entries()) {
      const k = 5 + i * header
      if (inspect) {
        const report = reports!.get(layer)!
        report.overlappingLinks = output[k + 11]
        report.crossLayerLinks = output[k + 12]
        report.maxSquaredDeficitMm2 = output[k + 13]
        if (report.overlappingLinks) {
          const other = layers[output[k + 18]]
          report.worstOverlap = {
            firstLink: output[k + 14],
            secondLink: output[k + 15],
            s: output[k + 16],
            t: output[k + 17],
            ...(other === layer ? {} : { secondLayer: other.name }),
            depthMm: output[k + 19],
          }
        }
        continue
      }
      layer.sweptCorrections += output[k + 8]
      layer.sweepLimitHits += output[k + 9]
      if (output[k + 8])
        layer.firstSweepFraction = Math.min(
          layer.firstSweepFraction,
          (substep + output[k + 10]) / substeps,
        )
      if (!output[k + 7]) continue
      layer.changed = changed = true
      const offset = nodes + layer.start * stride
      layer.data.set(output.subarray(offset, offset + layer.data.length))
      layer.contactingStrands += output[k + 11]
      if (velocities && layer.velocity) {
        const start = events + layer.start * 6
        layer.velocity.set(output.subarray(start, start + layer.velocity.length))
      }
    }
    for (let i = 0; i < result; i++) respond(output, events + i * 8)
    return changed
  }
  return {
    reset,
    captureStart:
      continuous || reaction
        ? () => {
            for (const layer of layers) layer.previous!.set(layer.data)
          }
        : undefined,
    solve(correct: (index: number) => void, index = 0, count = 1) {
      substep = index
      substeps = count
      reset(index === 0)
      const cap = layers.reduce((n, l) => Math.max(n, l.iterations), 0)
      for (let pass = 0; pass < cap && scan(pass); pass++) {
        layers.forEach((layer, i) => {
          if (!layer.changed) return
          layer.collisionPasses++
          correct(i)
          layer.changed = false
        })
      }
    },
    summary(index: number) {
      if (!reports) {
        reports = new Map(
          layers.map((layer) => [
            layer,
            { crossLayerLinks: 0, overlappingLinks: 0, maxSquaredDeficitMm2: 0 },
          ]),
        )
        scan(0, true)
      }
      const layer = layers[index]
      return {
        ...(continuous && {
          sweptCorrections: layer.sweptCorrections,
          sweepLimitHits: layer.sweepLimitHits,
          firstSweepFraction: layer.sweptCorrections ? layer.firstSweepFraction : null,
        }),
        collisionPasses: layer.collisionPasses,
        contactingStrands: layer.contactingStrands,
        ...structuredClone(reports.get(layer)!),
      }
    },
  }
}
