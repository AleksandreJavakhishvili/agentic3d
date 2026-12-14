import { Vector3, Color, Quaternion, Matrix4 } from 'three'
import type { Scene } from './types.js'
export function basis(position: number[], target: number[], roll = 0) {
  const forward = new Vector3().fromArray(target).sub(new Vector3().fromArray(position)).normalize()
  const right = new Vector3()
    .crossVectors(forward, Math.abs(forward.z) > 0.999999 ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1))
    .normalize()
    .applyAxisAngle(forward, (-roll * Math.PI) / 180)
  const up = right.clone().cross(forward)
  return { right, up, forward }
}
export function rotationOf({ right, up, forward }: ReturnType<typeof basis>) {
  return new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(right, up, forward.clone().negate()),
  )
}
export function panels(scene: Scene) {
  return Object.values(scene.lights).map((l) => {
    const { right, up, forward } = basis(l.position, l.target ?? [0, 0, 0], l.roll)
    const height = l.height ?? l.size
    const radiance = new Color(l.color).multiplyScalar(l.power / (Math.PI * height * l.size))
    const rotation = rotationOf({ right, up, forward })
    return { ...l, height, radiance, right, up, rotation }
  })
}
