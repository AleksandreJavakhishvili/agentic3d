import { Matrix3, Vector3, Quaternion } from 'three'
import { massProperties } from './impulse.js'

import { poseSampler } from '../animated-pose.js'
import { expandedParts } from '../game/prefabs.js'
import type { Scene } from '../types.js'
import type { PhysicsInput } from '../physics.js'

type Physics = NonNullable<Scene['physics']>

// Both backends use the same fitted geometry as standalone bodies. The
// child IDs are internal solver handles. Public controls address the root.
export function expandCompounds(scene: Scene, physics: Physics, ids: Set<string>) {
  const { bodies } = physics
  const owners = new Map<string, string>()
  const roots = Object.entries(bodies).filter(([, b]) => b.compound)
  if (!roots.length) return owners
  const layout = expandedParts(scene)
  const sample = poseSampler(scene, ids, layout)
  for (const [name, body] of roots) {
    if (!body.compound) continue
    if (body.type === 'dynamic' && body.vehicle)
      throw Error('Vehicles require a single chassis collider')
    if (body.type === 'kinematic' && body.walk)
      throw Error('Walking requires a single collider: ' + name)
    for (const [child, spec] of Object.entries(body.compound)) {
      const shape = typeof spec === 'string' ? spec : spec.shape
      if (
        !Object.hasOwn(layout.parts, child) ||
        Object.hasOwn(bodies, child) ||
        physics.cloth?.[child] ||
        scene.fibers?.[child]
      )
        throw Error('Compound requires an unused rigid child: ' + child)
      const pose = sample(child)
      if (pose.root !== name || pose.driven)
        throw Error('Compound requires a rigid descendant of ' + name + ': ' + child)
      owners.set(child, name)
      bodies[child] = { ...body, shape, compound: undefined }
    }
  }
  for (const config of [
    ...Object.values(physics.joints ?? {}),
    ...Object.values(physics.springs ?? {}),
  ]) {
    if (owners.has(config.a) || owners.has(config.b))
      throw Error('Connect joints and springs to the compound root')
  }
  return owners
}

export function colliderGroups(instances: PhysicsInput['instances']) {
  const groups = new Map<string, number[]>()
  instances.forEach(({ owner }, i) => {
    const list = groups.get(owner)
    if (list) list.push(i)
    else groups.set(owner, [i])
  })
  return groups
}

export type DynamicPiece = {
  root: number
  rotation: Quaternion
  origin: Vector3
  localCenter: Vector3
  offset: Vector3
  mass: number
  densityScale: number
  center: Vector3
  tensor: Matrix3
  inverseTensor: Matrix3
  bound: number
  size: number
}

type Instances = PhysicsInput['instances']
function volume({ half: { x, y, z }, config }: Instances[number]) {
  switch (config.shape) {
    case 'box':
      return 8 * x * y * z
    case 'sphere':
      return (4 * Math.PI * Math.max(x, y, z) ** 3) / 3
    case 'cylinder':
      return 2 * Math.PI * Math.max(x, y) ** 2 * z
  }
}

// Work in the root's rotated frame with scale already baked into lengths.
// Each fitted primitive contributes once, including any overlapping volume.
export function prepareAssemblies(instances: Instances): void {
  for (const [name, indices] of colliderGroups(instances)) {
    if (indices.length === 1) continue
    const root = indices.find((i) => instances[i].name === name)!
    const base = instances[root],
      config = base.config
    if (config.type !== 'dynamic') continue
    const inverse = base.rotation.clone().invert()
    const weights = indices.map((i) => {
      const instance = instances[i]
      const spec = config.compound?.[instance.name]
      const densityScale = typeof spec === 'object' ? spec.densityScale : 1
      return { i, instance, densityScale, weight: volume(instance) * densityScale }
    })
    const total = weights.reduce((sum, part) => sum + part.weight, 0)
    const center = new Vector3()
    const parts = weights.map(({ i, instance, densityScale, weight }) => {
      const rotation =
        i === root ? inverse.clone().identity() : inverse.clone().multiply(instance.rotation).normalize()
      const origin = instance.position.clone().sub(base.position).applyQuaternion(inverse)
      const localCenter = instance.center.clone().applyQuaternion(rotation).add(origin)
      const mass = (config.mass * weight) / total
      if (!(mass > 0 && Number.isFinite(mass))) throw Error('Invalid compound mass: ' + instance.name)
      center.addScaledVector(localCenter, mass / config.mass)
      return { instance, rotation, origin, localCenter, mass, densityScale }
    })
    const tensor = new Matrix3().multiplyScalar(0)
    let bound = 0,
      size = Infinity
    const pieces = parts.map((part) => {
      const { instance, localCenter, rotation, mass } = part
      const offset = localCenter.clone().sub(center)
      const props = massProperties({ ...config, shape: instance.config.shape, mass }, instance.half)
      bound = Math.max(bound, offset.length() + props.bound)
      size = Math.min(size, props.size)
      // Rotate principal moments and apply the parallel-axis theorem.
      const axes = [0, 1, 2].map((k) => new Vector3().setComponent(k, 1).applyQuaternion(rotation))
      // Sum the transverse squares directly. Subtracting the axial
      // square from the full length loses small offsets on long arms.
      const { x, y, z } = offset
      const transverse = [y * y + z * z, x * x + z * z, x * x + y * y]
      for (let j = 0; j < 3; j++)
        for (let k = 0; k < 3; k++) {
          let value = mass * (j === k ? transverse[j] : -offset.getComponent(j) * offset.getComponent(k))
          axes.forEach(
            (axis, l) =>
              (value +=
                (axis.getComponent(j) * axis.getComponent(k)) / props.invInertia.getComponent(l)),
          )
          tensor.elements[j + 3 * k] += value
        }
      return { ...part, offset }
    })
    const inverseTensor = tensor.clone().invert()
    if (!(tensor.determinant() > 0) || !inverseTensor.elements.every(Number.isFinite))
      throw Error('Invalid compound inertia: ' + name)
    for (const { instance, ...piece } of pieces)
      instance.assembly = { ...piece, root, center, tensor, inverseTensor, size, bound }
  }
}

export function compoundMass(instances: Instances, root: number, indices: number[]) {
  return instances[root].assembly ? fittedMass(instances, root, indices) : null
}

export function fittedMass(instances: Instances, root: number, indices: number[]) {
  const { assembly, config, center, half } = instances[root]
  if (config.type !== 'dynamic') throw Error('Expected dynamic body: ' + instances[root].name)
  const tensor = assembly?.tensor ?? new Matrix3()
  if (!assembly) {
    const { invInertia: v } = massProperties(config, half)
    tensor.set(1 / v.x, 0, 0, 0, 1 / v.y, 0, 0, 0, 1 / v.z)
  }
  return {
    centerLocalMm: (assembly?.center ?? center).toArray(),
    inertiaKgMm2: tensor.toArray(),
    parts: indices.map((j) => {
      const { name, half, config: part, assembly: piece } = instances[j]
      return {
        name,
        massKg: piece?.mass ?? config.mass,
        ...(piece && piece.densityScale !== 1 ? { densityScale: piece.densityScale } : {}),
        shape: part.shape,
        dimensionsMm: half.clone().multiplyScalar(2).toArray(),
        centerLocalMm: (piece?.localCenter ?? center).toArray(),
        orientation: (piece?.rotation ?? new Quaternion()).toArray(),
      }
    }),
  }
}
