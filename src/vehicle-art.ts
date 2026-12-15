import { Euler, Matrix4, Vector3 } from 'three'
import { poseSampler } from './animated-pose.js'
import { expandedParts } from './game/prefabs.js'
import { id, sceneSchema } from './schema.js'
import type { Scene } from './types.js'

// Equal load per spring on level ground. Gravity in mm/s², stiffness in N/m.
export function staticSag(massKg: number, gravityZ: number, springs: number, stiffness: number) {
  if (
    ![massKg, gravityZ, springs, stiffness].every(Number.isFinite) ||
    massKg <= 0 ||
    stiffness <= 0 ||
    !Number.isInteger(springs) ||
    springs < 1
  )
    throw Error('Invalid suspension parameters')
  return (massKg * Math.abs(gravityZ)) / (springs * stiffness)
}

export type VehicleArtOptions = {
  chassis: string
  wheels: readonly { root: string; members: readonly string[] }[]
  scale: number
  yawDeg?: number
  restLength?: number
  groundZ?: number
  exclude?: readonly string[]
  prefix?: string
  materialPrefix?: string
  replaceChildren?: boolean
  hideChassis?: boolean
  bodyLift?: number | { sagMargin: number }
}

function reserve(table: object, name: string, kind: string) {
  id.parse(name)
  if (Object.hasOwn(table, name)) throw Error('Duplicate ' + kind + ' ' + name)
  return name
}

function descendsFrom(parts: NonNullable<Scene['parts']>, key: string, ancestor?: string) {
  const seen = new Set([key])
  for (let parent = parts[key].parent; parent; parent = parts[parent].parent) {
    if (seen.has(parent)) throw Error('Parent cycle at ' + parent)
    if (!parts[parent]) throw Error('Unknown parent ' + parent)
    if (parent === ancestor) return true
    seen.add(parent)
  }
  return false
}

/** Return an independent vehicle scene. Wheel groups follow physics wheel order. */
export function attachVehicleArt(course: unknown, assembly: unknown, options: VehicleArtOptions): Scene {
  const scene = sceneSchema.parse(course)
  const art = sceneSchema.parse(assembly)
  const { chassis, wheels, scale, yawDeg = 0, prefix = '', materialPrefix = prefix } = options
  id.parse(chassis)
  const physics = scene.physics
  const body = physics?.bodies[chassis]
  const parts = scene.parts
  if (!physics || !parts?.[chassis] || body?.type !== 'dynamic' || !body.vehicle)
    throw Error('Expected dynamic vehicle chassis ' + chassis)
  if (art.generator !== 'assembly' || !art.parts) throw Error('Expected vehicle assembly')
  const vehicle = body.vehicle
  if (wheels.length !== vehicle.wheels.length) throw Error('Wheel count must match vehicle')
  const rest = options.restLength ?? vehicle.restLength
  const lift = options.bodyLift ?? 0
  const bodyLift =
    typeof lift === 'number'
      ? lift
      : staticSag(body.mass, physics.gravity[2], wheels.length, vehicle.stiffness) + lift.sagMargin
  if (!(scale > 0 && rest > 0) || ![scale, rest, yawDeg, bodyLift].every(Number.isFinite))
    throw Error('Invalid vehicle scale, rest length, yaw or lift')

  const layout = expandedParts(art)
  const source = layout.parts
  const pose = poseSampler(art, new Set(), layout)
  const excluded = new Set(options.exclude)
  for (const key of excluded) {
    if (!source[id.parse(key)]) throw Error('Unknown excluded part ' + key)
  }
  const occupied = expandedParts(scene).parts
  const names = new Map<string, string>()
  for (const key of Object.keys(source)) {
    if (excluded.has(key)) continue
    descendsFrom(source, key)
    names.set(key, reserve(occupied, prefix + key, 'part'))
  }
  if (options.replaceChildren) {
    const removed = Object.keys(parts).filter((key) => descendsFrom(parts, key, chassis))
    for (const key of removed) {
      if (physics.bodies[key]) throw Error('Cannot remove body ' + key)
      delete parts[key]
    }
  }

  for (const [key, value] of Object.entries(art.materials))
    scene.materials[reserve(scene.materials, materialPrefix + key, 'material')] = value
  for (const [key, value] of Object.entries(art.shapes ?? {})) {
    const shapes = (scene.shapes ??= {})
    shapes[reserve(shapes, prefix + key, 'shape')] = value
  }
  for (const [key, value] of Object.entries(art.assets ?? {})) {
    const assets = (scene.assets ??= {})
    const name = reserve(assets, prefix + key, 'asset')
    reserve(scene.fusions ?? {}, name, 'asset')
    assets[name] = value
    if (art.subdivision?.[key]) (scene.subdivision ??= {})[name] = art.subdivision[key]
  }

  const rotation = new Matrix4().makeRotationZ((yawDeg * Math.PI) / 180)
  // Exact cardinal axes keep tiny trigonometric residuals out of the solver.
  const mountRotation = rotation.clone()
  if (yawDeg % 90 === 0)
    mountRotation.elements.forEach((v, i, a) => {
      a[i] = Math.round(v)
    })
  const groups = new Map<string, string>()
  const inverse = new Map<string, Matrix4>()
  let axleZ = 0
  for (const [index, { root, members }] of wheels.entries()) {
    for (const key of [root, ...members]) {
      if (!names.has(id.parse(key))) throw Error('Unknown or excluded wheel part ' + key)
      if (groups.has(key)) throw Error('Duplicate wheel part ' + key)
      groups.set(key, root)
    }
    const [diameter, height] = source[root].dimensions
    const matrix = pose(root).at(0)
    inverse.set(root, matrix.clone().invert())
    const center = new Vector3()
      .setFromMatrixPosition(matrix)
      .applyMatrix4(mountRotation)
      .multiplyScalar(scale)
    const radius = (diameter / 2) * scale
    if (!index) {
      vehicle.radius = radius
      axleZ = center.z
    }
    if (diameter !== height || radius !== vehicle.radius || Math.abs(center.z - axleZ) > 1e-6)
      throw Error('Expected circular tires of equal radius at a common height: ' + root)
    vehicle.wheels[index].mount = [center.x, center.y, 0]
    vehicle.wheels[index].visual = names.get(root)!
  }
  vehicle.restLength = rest
  if (options.groundZ !== undefined) parts[chassis].position[2] = options.groundZ + rest + vehicle.radius
  const offset = new Vector3(0, 0, -rest - axleZ)
  for (const [key, name] of names) {
    const part = source[key]
    if (!art.materials[part.material]) throw Error('Missing art material ' + part.material)
    if (
      (part.shape === 'procedural' && !art.shapes?.[part.asset!]) ||
      (part.shape === 'mesh' && !art.assets?.[part.asset!])
    )
      throw Error('Missing art geometry for ' + key)
    const root = groups.get(key)
    const child = root && root !== key
    const matrix = pose(key)
      .at(0)
      .clone()
      .premultiply(child ? inverse.get(root)! : rotation)
    const position = new Vector3().setFromMatrixPosition(matrix).multiplyScalar(scale)
    if (!child) position.add(offset)
    if (!root) position.z += bodyLift
    const { x, y, z } = new Euler().setFromRotationMatrix(matrix)
    parts[name] = {
      ...part,
      ...(part.asset && { asset: prefix + part.asset }),
      parent: child ? names.get(root)! : chassis,
      material: materialPrefix + part.material,
      position: position.toArray(),
      dimensions: new Vector3(...part.dimensions).multiplyScalar(scale).toArray(),
      rotation: [(x * 180) / Math.PI, (y * 180) / Math.PI, (z * 180) / Math.PI],
    }
  }
  if (options.hideChassis) {
    const game = scene.game
    if (!game || !('mode' in game) || game.mode !== 'sandbox')
      throw Error('Hiding requires a sandbox game')
    const hidden = (game.invisibleMeshes ??= [])
    if (!hidden.includes(chassis)) hidden.push(chassis)
  }
  expandedParts(scene)
  return sceneSchema.parse(scene)
}
