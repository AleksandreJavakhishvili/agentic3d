import { Box3, Matrix4, Quaternion, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'

type Instance = PhysicsInput['instances'][number]
export function localArm(piece: NonNullable<Instance['assembly']>) {
  return piece.offset.clone().applyQuaternion(piece.rotation.clone().invert())
}

export function collider(instance: Instance, matrix: number[], ownerMatrix?: number[]) {
  const center = new Vector3(),
    rotation = new Quaternion()
  new Matrix4().fromArray(matrix).decompose(center, rotation, new Vector3())
  // Local center and half extents already include object scale.
  center.add(instance.center.clone().applyQuaternion(rotation))
  const { half, config } = instance
  // The solver transports a dynamic assembly about its center of mass.
  // A driven child instead turns around its animated owner's origin.
  let arm: Vector3 | undefined
  if (instance.assembly) {
    arm = localArm(instance.assembly).applyQuaternion(rotation)
  } else if (ownerMatrix && instance.config.type === 'kinematic') {
    arm = center.clone().sub(new Vector3().setFromMatrixPosition(new Matrix4().fromArray(ownerMatrix)))
  }
  return {
    ...(arm?.lengthSq() ? { arm } : {}),
    center,
    rotation,
    inverse: rotation.clone().invert(),
    box: config.shape === 'box' ? new Box3(half.clone().negate(), half) : undefined,
    ball: config.shape === 'sphere' ? Math.max(half.x, half.y, half.z) : undefined,
    radius: Math.max(half.x, half.y),
    half,
  }
}

// Unit quaternions of opposite sign describe the same orientation.
export function sameOrientation(a: Quaternion, b: Quaternion) {
  return a.equals(b) || (a.x === -b.x && a.y === -b.y && a.z === -b.z && a.w === -b.w)
}
