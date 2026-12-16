import { Euler, Matrix4 } from 'three'
import type { Scene } from './types.js'
export function localPose(part: Pick<NonNullable<Scene['parts']>[string], 'position' | 'rotation'>) {
  const transform = new Matrix4()
  if (part.rotation) {
    const [x, y, z] = part.rotation.map((deg) => (deg * Math.PI) / 180)
    transform.makeRotationFromEuler(new Euler(x, y, z))
  }
  transform.setPosition(...part.position)
  return transform
}

// XYZ Euler angles for an unscaled rigid transform. Retain small off-axis
// components near a quarter turn instead of snapping to the singular case.
export function rotationDegrees(matrix: Matrix4): [number, number, number] {
  const m = matrix.elements
  const c = Math.hypot(m[0], m[4])
  const x = c > 1e-12 ? Math.atan2(-m[9], m[10]) : Math.atan2(m[6], m[5])
  const y = Math.atan2(m[8], c)
  const z = c > 1e-12 ? Math.atan2(-m[4], m[0]) : 0
  const deg = 180 / Math.PI
  return [x * deg, y * deg, z * deg]
}
