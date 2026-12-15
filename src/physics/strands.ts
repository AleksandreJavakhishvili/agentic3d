import { fixedBatch } from './rigid-runtime.js'
import type { FiberProbe } from './fiber-certificate.js'
import { strandSolids, minimumRise } from './strand-solid.js'
import type { CarrierProbe } from './carrier-certificate.js'
import { reactionImpulse } from './rotation-axis.js'
import { carrierMotion, massProperties, angularChange } from './impulse.js'
import { strandLoads, attachmentSize } from './strand-load.js'
import { strandReaction } from './strand-reaction.js'
import { layout, strandContacts } from './strand-contact.js'
import { Matrix4, Vector3 } from 'three'
import { poseSampler } from '../animated-pose.js'
import { fiberGeometry } from '../fibers.js'
import type { Frame, Geometry, Scene } from '../types.js'
import type { PhysicsInput, Solver } from '../physics.js'

const fiberMode = {
  reset: 0,
  integrate: 1,
  correct: 2,
  restore: 3,
  energy: 4,
  initialize: 5,
  deform: 6,
  capture: 7,
  balance: 8,
  apply: 9,
} as const

type Recipe = NonNullable<Scene['fibers']>[string]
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
  attached: boolean,
) {
  const xyz = asset.positions
  const drag = Math.exp(-settings.damping * dt)
  const spring = (2 * Math.PI * settings.frequencyHz * dt) ** 2
  const bend = (2 * Math.PI * (settings.bendHz ?? 0) * dt) ** 2
  const gravityStep = gravity.clone().multiplyScalar(dt * dt)
  const acceleration = gravityStep.clone()
  const { stride } = layout
  const count = xyz.length / 21
  // The allocation-free integrator owns the backing store. All contact
  // passes read these same views until the world is released.
  const velocities = !!(settings.selfCollision || settings.collisionGroup || settings.solidContacts)
  const header = 40
  const nodes = header + count * 12
  const speeds = nodes + count * stride
  const mesh = speeds + (velocities ? 6 * count : 0)
  const tail = mesh + xyz.length
  const { packet, run } = fixedBatch('fibers_v1', tail + (attached ? attachmentSize : 0))
  packet.set([0, count, minimumRise, dt, drag, spring, bend])
  packet[36] = +velocities
  const data = packet.subarray(nodes, speeds)
  const velocity = velocities ? packet.subarray(speeds, mesh) : undefined
  packet.set(xyz, mesh)
  solve('initialize')
  const previousPose = initial.clone(),
    inverse = initial.clone().invert()
  let corrected = false
  let maxTipDisplacementMm = 0
  function solve(mode: keyof typeof fiberMode) {
    packet[0] = fiberMode[mode]
    if (run() !== 0) throw Error('Invalid or nonfinite strand integration')
  }
  function reset(pose: Matrix4, motion?: ReturnType<Solver['motion']>) {
    corrected = false
    previousPose.copy(pose)
    inverse.copy(pose).invert()
    maxTipDisplacementMm = 0
    packet.set(pose.elements, 8)
    packet.fill(0, 27, 36)
    if (motion) {
      motion.position.toArray(packet, 27)
      motion.velocity.toArray(packet, 30)
      motion.spin.toArray(packet, 33)
    }
    solve('reset')
  }
  reset(initial)
  function step(pose: Matrix4, drift?: Vector3) {
    const moved = !pose.equals(previousPose)
    packet[7] = +moved
    if (moved) {
      packet.set(pose.elements, 8)
      previousPose.copy(pose)
      inverse.copy(pose).invert()
    }
    acceleration.copy(gravityStep)
    if (drift) acceleration.sub(drift).multiplyScalar(drag)
    acceleration.toArray(packet, 24)
    solve('integrate')
    corrected = false
    maxTipDisplacementMm = Math.sqrt(packet[37])
  }
  function correct() {
    solve('correct')
    corrected = true
    maxTipDisplacementMm = Math.sqrt(packet[37])
  }
  function restoreVelocity() {
    if (corrected && velocity) solve('restore')
  }
  function addEnergy(mass: number, total: { kinetic: number; elastic: number; potential: number }) {
    gravity.toArray(packet, 24)
    packet[27] = mass
    packet[28] = mass * (2 * Math.PI * settings.frequencyHz) ** 2
    packet[29] = mass * (2 * Math.PI * (settings.bendHz ?? 0)) ** 2
    packet[37] = total.kinetic
    packet[38] = total.elastic
    packet[39] = total.potential
    solve('energy')
    total.kinetic = packet[37]
    total.elastic = packet[38]
    total.potential = packet[39]
  }
  function geometry() {
    packet.set(inverse.elements, 8)
    packet.set(xyz, mesh)
    solve('deform')
    const positions = Array.from(packet.subarray(mesh, tail))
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
    addEnergy,
    attachment: attached ? { state: packet.subarray(tail), solve } : undefined,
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
    const system = strands(
      asset,
      recipe.dynamics!,
      pose(0),
      input.dt,
      gravity,
      kg !== undefined && body !== undefined,
    )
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
      const total = { kinetic: 0, elastic: 0, potential: 0 }
      for (const { body, settings, system } of layers) {
        if (body !== undefined && disabled.has(input.instances[body].name)) continue
        system.addEnergy(kg! * (settings.relativeMass ?? 1), total)
      }
      return total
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
          const change = angularChange(
            massProperties(config, half),
            state.orientation,
            before.spinRadS,
            state.spin,
          )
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
    solid: (name: string, body?: string) => solids.get(findLayer(name))?.contact(body),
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
