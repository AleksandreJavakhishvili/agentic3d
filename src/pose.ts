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
