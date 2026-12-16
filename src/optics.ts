import { type RectAreaLight, Vector3, Color, Quaternion, Matrix4 } from 'three'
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
export function orthographicView({ eye, target }: Pick<Scene['camera'], 'eye' | 'target'>) {
  const { right, up, forward } = basis(eye, target)
  if (!forward.lengthSq()) throw Error('Camera eye and target coincide')
  return new Matrix4()
    .makeBasis(right, up, forward.negate())
    .setPosition(...eye)
    .invert()
}
export function rotationOf({ right, up, forward }: ReturnType<typeof basis>) {
  return new Quaternion().setFromRotationMatrix(
    new Matrix4().makeBasis(right, up, forward.clone().negate()),
  )
}
export function viewportExposure(exposure: number) {
  return 2 ** (exposure - 1.35)
}
export function panels(scene: Pick<Scene, 'lights'>) {
  return Object.values(scene.lights).map((l) => {
    const { right, up, forward } = basis(l.position, l.target ?? [0, 0, 0], l.roll)
    const height = l.height ?? l.size
    const radiance = new Color(l.color).multiplyScalar(l.power / (Math.PI * height * l.size))
    const rotation = rotationOf({ right, up, forward })
    return { ...l, height, radiance, right, up, rotation }
  })
}

export function updatePanel(panel: RectAreaLight, light: ReturnType<typeof panels>[number]) {
  panel.position.fromArray(light.position)
  panel.quaternion.copy(light.rotation)
  panel.color.copy(light.radiance)
  panel.width = light.size
  panel.height = light.height
}

export function rotateRig(scene: Scene, degrees: number) {
  const result = structuredClone(scene)
  const a = (degrees * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a)
  function rotate([x, y, z]: number[]): [number, number, number] {
    return [x * c - y * s, x * s + y * c, z]
  }
  for (const light of Object.values(result.lights)) {
    // For vertical panels basis() uses a fixed Y reference instead of world Z.
    const { forward } = basis(light.position, light.target ?? [0, 0, 0])
    if (Math.abs(forward.z) > 0.999999)
      light.roll = ((light.roll ?? 0) - Math.sign(forward.z) * degrees) % 360
    light.position = rotate(light.position)
    if (light.target) light.target = rotate(light.target)
  }
  result.environment = { ...scene.environment, yaw: ((scene.environment?.yaw ?? 0) + degrees) % 360 }
  return result
}
