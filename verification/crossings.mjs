import { pairSweep } from './pair-sweep.mjs'
import { cylinderEntry } from '../src/physics/cylinder-crossing.ts'
import { readFileSync } from 'node:fs'
import { meshEntry } from '../src/physics/mesh-contact.ts'
import { boxPairEntry } from '../src/physics/box-contact.ts'
import { Quaternion, Vector3 } from 'three'
import { boxEntry, sphereEntry } from '../src/physics/rigid-crossing.ts'

function box(position, [half, rotation]) {
  const orientation = new Quaternion(...rotation).normalize()
  return {
    position,
    orientation,
    inverse: orientation.clone().invert(),
    instance: { half: new Vector3(...half) },
  }
}
const { shape, cases } = JSON.parse(readFileSync(0, 'utf8'))
function entry([p, v, a, ...geometry]) {
  const start = new Vector3(...p),
    velocity = new Vector3(...v),
    curve = new Vector3(...a)
  if (shape.startsWith('mesh-')) {
    const [triangles, solid] = geometry
    const fixed = box(new Vector3(), [
      [0, 0, 0],
      [0, 0, 0, 1],
    ])
    const positions = triangles.flat(2)
    fixed.instance.contactMesh = {
      positions,
      indices: Array.from({ length: positions.length / 3 }, (_, i) => i),
    }
    const moving = box(start, solid)
    const half = moving.instance.half
    moving.cylinder = shape === 'mesh-cylinder'
    moving.radius = shape === 'mesh-sphere' ? half.x : 0
    moving.bound = moving.radius || (moving.cylinder ? Math.hypot(half.x, half.z) : half.length())
    return meshEntry(fixed, moving, velocity, curve)
  }
  if (shape === 'box-box') {
    const [first, second] = geometry
    return boxPairEntry(box(start, first), box(new Vector3(), second), velocity, curve)
  }
  if (shape === 'oblique') {
    const [[r, h], other] = geometry
    const cylinder = box(new Vector3(), [
      [r, r, h],
      [0, 0, 0, 1],
    ])
    return pairSweep({ ...cylinder, cylinder: true }, box(start, other), start, velocity, curve)
  }
  if (shape === 'skew-prisms') {
    const [[r, h], [s, k]] = geometry
    const fixed = box(new Vector3(), [
      [s, s, k],
      [0, 0, 0, 1],
    ])
    const moving = box(start, [
      [r, r, h],
      [1, 0, 0, 1],
    ])
    return pairSweep({ ...fixed, cylinder: true }, { ...moving, cylinder: true }, start, velocity, curve)
  }
  if (shape.endsWith('-cylinder')) {
    const [[r, h], other] = geometry
    if (shape === 'sphere-cylinder') return cylinderEntry(start, velocity, curve, r, h, other)
    if (shape === 'cylinder-cylinder')
      return cylinderEntry(start, velocity, curve, r + other[0], h + other[1])
    if (shape === 'box-cylinder')
      return cylinderEntry(start, velocity, curve, r, h + other[2], 0, other[0], other[1])
  }
  const [radius, half] = geometry
  if (shape === 'sphere-box') return boxEntry(start, velocity, curve, radius, new Vector3(...half))
  if (shape === 'sphere') return sphereEntry(start, velocity, curve, radius)
  throw Error('Unknown pair ' + shape)
}
const results = cases.map((sample) => {
  const time = entry(sample)
  if (time !== undefined && !Number.isFinite(time)) throw Error('Invalid entry time')
  return time ?? null
})
console.log(JSON.stringify(results))
