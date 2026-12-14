import type { FiberProbe } from './fiber-certificate.js'
import { strandSolids, minimumRise } from './strand-solid.js'
import type { CarrierProbe } from './carrier-certificate.js'
import { reactionImpulse } from './rotation-axis.js'
import { carrierMotion, massProperties, spinMomentum } from './impulse.js'
import { strandLoads } from './strand-load.js'
import { strandReaction } from './strand-reaction.js'
import { layout, strandContacts } from './strand-contact.js'
import { Matrix4, Vector3 } from 'three'
import { poseSampler } from '../animated-pose.js'
import { fiberGeometry } from '../fibers.js'
import type { Frame, Geometry, Scene } from '../types.js'
import type { PhysicsInput, Solver } from '../physics.js'

type Recipe = NonNullable<Scene['fibers']>[string]
const center = (xyz: number[], i: number) =>
  new Vector3(
    (xyz[i] + xyz[i + 3] + xyz[i + 6]) / 3,
    (xyz[i + 1] + xyz[i + 4] + xyz[i + 7]) / 3,
    (xyz[i + 2] + xyz[i + 5] + xyz[i + 8]) / 3,
  )

// Location of the joint along the rest arc, independent of the tessellation.
function jointFraction(data: Float64Array, j: number) {
  const length = data[j] + data[j + 1]
  return length ? data[j] / length : 0.5
}

// Follow the generated rest geometry, including the accepted samples after
// avoidance. The two moving nodes are ring center and tip, in world mm.
function strands(
  asset: Geometry,
  settings: NonNullable<Recipe['dynamics']>,
  initial: Matrix4,
  dt: number,
  gravity: Vector3,
) {
  function store(data: Float64Array, i: number, v: Vector3) {
    data[i] = v.x
    data[i + 1] = v.y
    data[i + 2] = v.z
  }
  const xyz = asset.positions
  const drag = Math.exp(-settings.damping * dt)
  const spring = (2 * Math.PI * settings.frequencyHz * dt) ** 2
  const bend = (2 * Math.PI * (settings.bendHz ?? 0) * dt) ** 2
  const gravityStep = gravity.clone().multiplyScalar(dt * dt)
  const acceleration = gravityStep.clone()
  const edge = new Vector3(),
    other = new Vector3(),
    normal = new Vector3()
  const { stride, baseIndex, normalIndex, jointTarget, tipTarget, joint, tip } = layout
  const count = xyz.length / 21
  const data = new Float64Array(count * stride)
  const rest = new Float64Array(count * 12)
  const base = new Vector3(),
    mid = new Vector3(),
    end = new Vector3()
  const travel = new Vector3(),
    target = new Vector3()
  for (let i = 0; i < count; i++) {
    const k = i * 21,
      r = i * 12,
      j = i * stride
    const root = center(xyz, k),
      middle = center(xyz, k + 9)
    normal
      .crossVectors(edge.fromArray(xyz, k).sub(root), other.fromArray(xyz, k + 3).sub(root))
      .normalize()
    end.fromArray(xyz, k + 18)
    store(rest, r, root)
    store(rest, r + 3, normal)
    store(rest, r + 6, middle)
    store(rest, r + 9, end)
    data[j] = root.distanceTo(middle)
    data[j + 1] = middle.distanceTo(end)
  }
  const previousPose = initial.clone(),
    inverse = initial.clone().invert()
  function transform(i: number, j: number, pose: Matrix4) {
    const r = 12 * i
    store(data, j + baseIndex, base.fromArray(rest, r).applyMatrix4(pose))
    store(data, j + normalIndex, normal.fromArray(rest, r + 3).transformDirection(pose))
    store(data, j + jointTarget, mid.fromArray(rest, r + 6).applyMatrix4(pose))
    store(data, j + tipTarget, end.fromArray(rest, r + 9).applyMatrix4(pose))
  }
  const inv = 1 / (1 + spring)
  // Implicit spring and drag relative to the moving groom. Use the two
  // previous world positions for inertia, even when the carrier is still.
  function component(i: number, goal: number, shift: number, gravityStep: number) {
    const x = data[i],
      previous = data[i + 3]
    data[i + 3] = x
    return ((x - previous + shift) * drag - shift + x + gravityStep + goal * spring) * inv
  }
  function predict(index: number, restIndex: number, oldTarget: Vector3 | undefined, out: Vector3) {
    target.fromArray(data, restIndex)
    if (oldTarget) travel.subVectors(oldTarget, target)
    out.set(
      component(index, target.x, travel.x, acceleration.x),
      component(index + 1, target.y, travel.y, acceleration.y),
      component(index + 2, target.z, travel.z, acceleration.z),
    )
  }
  // Keep parallel rings ordered along the surface normal. Most links
  // need only a length projection. Retain normalization then scaling so
  // rounding agrees with Vector3.setLength.
  function constrain(origin: Vector3, p: Vector3, length: number) {
    const x = p.x - origin.x,
      y = p.y - origin.y,
      z = p.z - origin.z
    const d = Math.sqrt(x * x + y * y + z * z)
    const height = x * normal.x + y * normal.y + z * normal.z
    if (d && height >= minimumRise * d) {
      const reciprocal = 1 / d
      p.set(
        origin.x + x * reciprocal * length,
        origin.y + y * reciprocal * length,
        origin.z + z * reciprocal * length,
      )
      return
    }
    clampDirection(x, y, z, height, length)
    p.copy(origin).add(edge)
  }
  function clampDirection(x: number, y: number, z: number, height: number, length: number) {
    const min = minimumRise * length
    edge.set(x, y, z).addScaledVector(normal, -height)
    if (edge.lengthSq() < 1e-20) edge.copy(normal).multiplyScalar(length)
    else edge.setLength(Math.sqrt(length * length - min * min)).addScaledVector(normal, min)
  }
  // Equal mobile masses. Solve J Jᵀ λ = length error on both links
  // together. The shared joint contributes -cos(angle) off diagonal.
  function projectLengths(j: number) {
    base.fromArray(data, j + baseIndex)
    edge.subVectors(mid, base)
    other.subVectors(end, mid)
    const u = edge.length(),
      v = other.length()
    if (!u || !v) return
    edge.multiplyScalar(1 / u)
    other.multiplyScalar(1 / v)
    const c = edge.dot(other)
    const first = u - data[j],
      second = v - data[j + 1]
    const tipCorrection = (second + c * first) / (2 - c * c)
    mid.addScaledVector(edge, -first - c * tipCorrection).addScaledVector(other, tipCorrection)
    end.addScaledVector(other, -tipCorrection)
  }
  const velocity =
    settings.selfCollision || settings.collisionGroup || settings.solidContacts
      ? new Float64Array(count * 6)
      : undefined
  let corrected = false
  let maxTipDisplacementMm = 0
  function reset(pose: Matrix4, motion?: ReturnType<Solver['motion']>) {
    corrected = false
    previousPose.copy(pose)
    inverse.copy(pose).invert()
    maxTipDisplacementMm = 0
    for (let i = 0, j = 0; i < count; i++, j += stride) {
      transform(i, j, pose)
      for (const index of [j + joint, j + tip]) {
        const point = index === j + joint ? mid : end
        store(data, index, point)
        if (motion) {
          travel.subVectors(point, motion.position)
          edge.crossVectors(motion.spin, travel).add(motion.velocity)
          point.addScaledVector(edge, -dt)
        }
        store(data, index + 3, point)
      }
    }
  }
  reset(initial)
  const oldMid = new Vector3(),
    oldTip = new Vector3()
  const batchSize = 32
  const collapsed = new Uint8Array(batchSize)
  function step(pose: Matrix4, drift?: Vector3) {
    let peak = 0
    const moved = !pose.equals(previousPose)
    if (!moved) travel.set(0, 0, 0)
    // Relative drag compares end velocities. Remove the difference
    // between end velocity times dt and the sampled carrier travel.
    acceleration.copy(gravityStep)
    if (drift) acceleration.sub(drift).multiplyScalar(drag)
    // Solve one pass across a small block before returning to the
    // same strand. This keeps independent roots and divisions in flight.
    for (let first = 0; first < count; first += batchSize) {
      const stop = Math.min(first + batchSize, count)
      for (let i = first; i < stop; i++) {
        const j = i * stride
        if (moved) {
          oldMid.fromArray(data, j + jointTarget)
          oldTip.fromArray(data, j + tipTarget)
          transform(i, j, pose)
        }
        predict(j + joint, j + jointTarget, moved ? oldMid : undefined, mid)
        predict(j + tip, j + tipTarget, moved ? oldTip : undefined, end)
        if (bend) {
          // Rank-one implicit solve for the extra potential proportional to
          // |joint displacement - r * tip displacement|². Apply both
          // increments before link projection, using the same residual.
          const r = jointFraction(data, j)
          const gain = bend / (1 + spring + bend * (1 + r * r))
          edge.fromArray(data, j + jointTarget).sub(mid)
          other.fromArray(data, j + tipTarget).sub(end)
          edge.addScaledVector(other, -r)
          mid.addScaledVector(edge, gain)
          end.addScaledVector(edge, -r * gain)
          // Two Newton updates replace the four sequential projections.
          for (let iteration = 0; iteration < 2; iteration++) projectLengths(j)
        }
        store(data, j + joint, mid)
        store(data, j + tip, end)
      }
      collapsed.fill(0)
      // Both paths finish with the same exact length and tilt limits.
      for (let pass = bend ? 4 : 0; pass <= 4; pass++) {
        for (let i = first; i < stop; i++) {
          if (pass !== 4 && collapsed[i - first]) continue
          const offset = i * stride
          base.fromArray(data, offset + baseIndex)
          normal.fromArray(data, offset + normalIndex)
          mid.fromArray(data, offset + joint)
          end.fromArray(data, offset + tip)
          const a = data[offset],
            b = data[offset + 1]
          constrain(base, mid, a)
          if (pass === 4) {
            constrain(mid, end, b)
            target.fromArray(data, offset + tipTarget)
            peak = Math.max(peak, end.distanceToSquared(target))
          } else {
            const x = end.x - mid.x,
              y = end.y - mid.y,
              z = end.z - mid.z
            const distance = Math.sqrt(x * x + y * y + z * z)
            if (distance) {
              const scale = (0.5 * (distance - b)) / distance
              mid.x += x * scale
              mid.y += y * scale
              mid.z += z * scale
              end.x -= x * scale
              end.y -= y * scale
              end.z -= z * scale
            } else collapsed[i - first] = 1
          }
          store(data, offset + joint, mid)
          store(data, offset + tip, end)
        }
      }
    }
    corrected = false
    if (velocity) {
      // Split positional correction from the velocity estimate. Dense
      // overlapping grooms would otherwise launch their neighbors.
      for (let j = 0, k = 0; j < data.length; j += stride) {
        for (let p = j + joint; p <= j + tip; p += 6)
          for (let axis = p; axis < p + 3; axis++) velocity[k++] = data[axis] - data[axis + 3]
      }
    }
    updatePeak(peak)
    if (moved) {
      previousPose.copy(pose)
      inverse.copy(pose).invert()
    }
  }
  function correct() {
    corrected = true
    let peak = 0
    for (let j = 0; j < data.length; j += stride) {
      base.fromArray(data, j + baseIndex)
      normal.fromArray(data, j + normalIndex)
      mid.fromArray(data, j + joint)
      end.fromArray(data, j + tip)
      constrain(base, mid, data[j])
      constrain(mid, end, data[j + 1])
      store(data, j + joint, mid)
      store(data, j + tip, end)
      peak = Math.max(peak, end.distanceToSquared(target.fromArray(data, j + tipTarget)))
    }
    updatePeak(peak)
  }
  function restoreVelocity() {
    if (corrected && velocity)
      for (let j = 0, k = 0; j < data.length; j += stride) {
        for (let p = j + joint; p <= j + tip; p += 6)
          for (let axis = p; axis < p + 3; axis++) data[axis + 3] = data[axis] - velocity[k++]
      }
  }
  function updatePeak(peak: number) {
    if (!Number.isFinite(peak)) throw Error('Nonfinite strand displacement')
    maxTipDisplacementMm = Math.sqrt(peak)
  }
  function geometry() {
    const positions = xyz.slice()
    for (let i = 0, j = 0; i < count; i++, j += stride) {
      const k = i * 21
      mid
        .fromArray(data, j + joint)
        .applyMatrix4(inverse)
        .sub(other.fromArray(rest, i * 12 + 6))
      for (let v = k + 9; v < k + 18; v += 3) edge.fromArray(xyz, v).add(mid).toArray(positions, v)
      end
        .fromArray(data, j + tip)
        .applyMatrix4(inverse)
        .toArray(positions, k + 18)
    }
    return { positions, indices: asset.indices.slice() }
  }
  return {
    step,
    geometry,
    reset,
    data,
    velocity,
    correct,
    restoreVelocity,
    summary: () => ({ count, maxTipDisplacementMm }),
  }
}

export function strandSystem(
  frame: Frame,
  input: PhysicsInput,
  solver: Solver,
  disabled: ReadonlySet<string>,
) {
  const recipes = Object.entries(frame.scene.fibers ?? {}).filter(([, v]) => v.dynamics)
  if (!recipes.length) return
  const ids = new Map(input.instances.map((v, i) => [v.name, i]))
  const compile = poseSampler(frame.scene, new Set(ids.keys()))
  const gravity = new Vector3(...input.gravity)
  const kg = frame.scene.physics?.strandNodeMassKg
  const layers = recipes.map(([name, recipe]) => {
    const source = recipe.source
    const local = ids.has(source) ? undefined : compile(source)
    const body = ids.get(local?.root ?? source)
    const matrix = new Matrix4(),
      offset = new Vector3()
    // For an animated child, compare both local poses in the same rigid
    // frame. Only the relative animation supplies external work.
    const driven = kg && local?.driven && body !== undefined ? new Matrix4() : undefined
    const inversePose = new Matrix4()
    let lastTime = 0
    function pose(seconds: number) {
      matrix.identity()
      if (body !== undefined) {
        const { position, orientation } = solver.motion(body)
        offset.copy(input.instances[body].center).applyQuaternion(orientation)
        matrix.makeRotationFromQuaternion(orientation).setPosition(position.sub(offset))
      }
      if (driven) driven.copy(matrix).multiply(local!.at(lastTime))
      if (local) matrix.multiply(local.at(seconds))
      if (driven) driven.multiply(inversePose.copy(matrix).invert())
      lastTime = seconds
      return matrix
    }
    const asset = recipe.compressAgainst
      ? fiberGeometry(frame, { ...recipe, compressAgainst: null }).asset
      : frame.model.meshes[frame.model.objects[name].mesh]
    const system = strands(asset, recipe.dynamics!, pose(0), input.dt, gravity)
    function reset(seconds: number) {
      system.reset(pose(seconds), body === undefined ? undefined : solver.motion(body))
    }
    if (body !== undefined && input.instances[body].config.type === 'dynamic') reset(0)
    return {
      name,
      pose,
      system,
      animated: local?.driven,
      reset,
      body,
      driven,
      settings: recipe.dynamics!,
      rootRadius: recipe.radius,
      radius: recipe.radius * 0.6,
    }
  })
  // Separate named groups share no state. A private group retains the
  // original self-contact behavior for layers with no group name.
  type Layer = (typeof layers)[number]
  const groups = new Map<string, Layer[]>()
  for (const layer of layers) {
    const { selfCollision, collisionGroup } = layer.settings
    if (!selfCollision && !collisionGroup) continue
    const key = collisionGroup ?? ':' + layer.name
    const members = groups.get(key) ?? []
    members.push(layer)
    groups.set(key, members)
  }
  const summaries = new Map<Layer, () => ReturnType<ReturnType<typeof strandContacts>['summary']>>()
  const loads = kg ? strandLoads(input, solver, disabled, layers, kg) : undefined
  const reaction = kg ? strandReaction(input, solver, disabled, kg, loads?.impact) : undefined
  const solids = new Map(layers.map((l) => [l, strandSolids(input, solver, disabled, l, reaction)]))
  const activeSolids = Array.from(solids.values()).filter((s) => s !== undefined)
  const solvers = Array.from(groups.values(), (members) => {
    members.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    const contacts = strandContacts(
      members.map(({ name, system, radius, settings, body, driven }) => ({
        driven,
        body,
        name,
        data: system.data,
        velocity: system.velocity,
        radius,
        selfCollision: !!settings.selfCollision,
        ccd: settings.ccd,
        relativeMass: settings.relativeMass,
        iterations: settings.collisionIterations ?? 4,
      })),
      reaction,
    )
    members.forEach((layer, i) => summaries.set(layer, () => contacts.summary(i)))
    return {
      captureStart: contacts.captureStart,
      solve(index: number, count: number) {
        contacts.solve((i) => members[i].system.correct(), index, count)
        for (const layer of members) layer.system.restoreVelocity()
      },
      reset(index: number) {
        if (members.some((layer) => layer.body === index)) contacts.reset()
      },
    }
  })
  function summary(layer: Layer) {
    return {
      ...layer.system.summary(),
      ...loads?.summary(layer.name),
      ...summaries.get(layer)?.(),
      ...solids.get(layer)?.summary(),
    }
  }
  function findLayer(name: string) {
    const layer = layers.find((l) => l.name === name)
    if (!layer) throw Error('Unknown dynamic fiber layer ' + name)
    return layer
  }
  return {
    driven: layers.some((l) => l.animated),
    massKg: kg,
    energy() {
      let kinetic = 0,
        elastic = 0,
        potential = 0
      const { stride, joint, tip, jointTarget, tipTarget } = layout
      const pos = new Vector3(),
        other = new Vector3()
      for (const {
        body,
        settings,
        system: { data },
      } of layers) {
        if (body !== undefined && disabled.has(input.instances[body].name)) continue
        const m = kg! * (settings.relativeMass ?? 1)
        const k = m * (2 * Math.PI * settings.frequencyHz) ** 2
        const kb = m * (2 * Math.PI * (settings.bendHz ?? 0)) ** 2
        for (let j = 0; j < data.length; j += stride) {
          if (kb) {
            let squared = 0
            const r = jointFraction(data, j)
            for (let ax = j; ax < j + 3; ax++) {
              const d =
                data[ax + joint] - data[ax + jointTarget] - r * (data[ax + tip] - data[ax + tipTarget])
              squared += d * d
            }
            elastic += 0.5 * kb * squared
          }
          for (let i = joint; i <= tip; i += 6) {
            pos.fromArray(data, j + i)
            potential -= m * pos.dot(gravity)
            kinetic +=
              (0.5 * m * pos.distanceToSquared(other.fromArray(data, j + i + 3))) / input.dt ** 2
            elastic +=
              0.5 *
              k *
              pos.distanceToSquared(other.fromArray(data, j + (i === joint ? jointTarget : tipTarget)))
          }
        }
      }
      return { kinetic, elastic, potential }
    },
    reset(index: number, seconds: number) {
      loads?.reset(index)
      for (const solid of activeSolids) solid.reset(index)
      for (const layer of layers) if (layer.body === index) layer.reset(seconds)
      for (const group of solvers) group.reset(index)
    },
    captureSolids() {
      for (const solid of activeSolids) solid.capture()
    },
    step(
      seconds: number,
      index: number,
      count: number,
      probe?: CarrierProbe,
      afterAttachment?: () => void,
      fiberProbe?: FiberProbe,
    ) {
      const body = probe ? ids.get(probe.name) : undefined
      const before = body === undefined ? undefined : carrierMotion(solver.motion(body))
      for (const group of solvers) group.captureStart?.()
      loads?.capture(index)
      for (const { pose, system, body } of layers) system.step(pose(seconds), loads?.drift(body))
      loads?.solve(count)
      if (solvers.length || activeSolids.length) afterAttachment?.()
      for (const group of solvers) group.solve(index, count)
      for (const solid of activeSolids) solid.solve(index, count, fiberProbe)
      if (probe && body !== undefined && before && loads) {
        const { config, half } = input.instances[body]
        const observed = layers.filter((l) => l.body === body).map((l) => loads.substep(l.name))
        if (!observed.length || config.type !== 'dynamic')
          throw Error('Expected dynamic carrier with attached fibers: ' + probe.name)
        const state = solver.motion(body)
        const after = carrierMotion(state)
        let reactionKgMm2S
        if (config.rotationAxis) {
          // The attachment and pin impulses are instantaneous at a fixed pose.
          const delta = state.spin.clone().sub(new Vector3(...before.spinRadS))
          const change = spinMomentum(
            massProperties(config, half),
            delta.applyQuaternion(state.orientation.clone().invert()),
          ).applyQuaternion(state.orientation)
          for (const load of observed)
            change.addScaledVector(new Vector3(...load.torqueNmm), -1000 * input.dt)
          reactionKgMm2S = reactionImpulse(config.rotationAxis, change)
        }
        probe.record(
          { substep: index + 1, before, after, loads: observed, reactionKgMm2S },
          {
            rotationAxis: config.rotationAxis,
            mass: config.mass,
            shape: config.shape,
            dimensions: half.clone().multiplyScalar(2).toArray(),
            dt: input.dt,
          },
          count,
        )
      }
      loads?.finish(index, count)
    },
    load: (name: string) => loads?.read(name),
    positions(name: string, target?: Float64Array) {
      const { data } = findLayer(name).system
      const { stride, joint, tip } = layout
      const length = (data.length / stride) * 6
      const xyz = target ?? new Float64Array(length)
      if (xyz.length !== length) throw Error('Expected ' + length + ' fiber coordinates for ' + name)
      for (let i = 0, j = 0; i < data.length; i += stride, j += 6)
        for (let k = 0; k < 3; k++) {
          xyz[j + k] = data[i + joint + k]
          xyz[j + 3 + k] = data[i + tip + k]
        }
      return xyz
    },
    nodes(name: string) {
      const {
        system: { data },
      } = findLayer(name)
      const { stride, joint, tip, jointTarget, tipTarget } = layout
      const xyz = (offset: number): [number, number, number] => [
        data[offset],
        data[offset + 1],
        data[offset + 2],
      ]
      const node = (current: number, target: number) => ({
        positionMm: xyz(current),
        previousMm: xyz(current + 3),
        targetMm: xyz(target),
      })
      return Array.from({ length: data.length / stride }, (_, i) => {
        const base = i * stride
        return {
          jointFraction: jointFraction(data, base),
          joint: node(base + joint, base + jointTarget),
          tip: node(base + tip, base + tipTarget),
        }
      })
    },
    geometry(name: string) {
      return findLayer(name).system.geometry()
    },
    state: (name?: string) =>
      name === undefined
        ? Object.fromEntries(layers.map((l) => [l.name, summary(l)]))
        : { [name]: summary(findLayer(name)) },
  }
}
