import { Vector3 } from 'three'
import { sample, type characterSculpt, type P, type Space } from './sculpt.js'
const { abs, sin, cos } = Math
const bell = (x: number) => Math.exp(-x * x)
type Sculpt = ReturnType<typeof characterSculpt>
export function sculptTorso(
  { sculpt, form, oval }: Sculpt,
  {
    body,
    neck,
    skin,
    definition = 1,
    breadth = 1,
  }: { body: Space; neck: Space; skin: string; definition?: number; breadth?: number },
) {
  if (!(breadth > 0 && definition >= 0) || !Number.isFinite(breadth + definition))
    throw Error('Invalid torso proportions')
  const place = body
  body = (x, y, z) => place(x, y * breadth, z)
  const ribs = [
    [53, 0, 16, 24],
    [78, 0, 18, 27],
    [92, 1, 19, 28],
    [110, 2, 21, 32],
    [125, 2, 24, 37],
    [139, 1, 26, 40],
    [149, 0, 23, 41],
    [156, -1, 19, 35],
    [163, 4, 14, 18],
    [168, 10, 8, 8],
    [177, 16, 3, 3],
  ]
  const chest = sculpt('torso', skin, 80, 68, (a, t) => {
    const z = 53 + t * 124
    const [, x, w, d] = sample(ribs, z),
      y = d * sin(a),
      v = abs(y)
    const pec = 5.7 * bell(((z - 139 - 0.09 * v) / 13) ** 3) * bell(((v - 17) / 16) ** 2)
    const absPad = (bell((z - 118) / 5.6) + bell((z - 106) / 6) + bell((z - 93) / 7)) * bell((v - 8) / 7)
    const relief =
      pec +
      3 * absPad -
      1.3 * bell(v / 1.8) * bell((z - 120) / 34) +
      2.7 * bell((v - 23 + (123 - z) * 0.32) / 4) * bell((z - 108) / 18)
    return body(x + w * cos(a) + Math.max(0, cos(a)) * relief * definition, y, z)
  })
  const throat = form(neck, 'neck', skin, [
    [-17, 0, 0, 14, 18],
    [-5, 0, 0, 15, 16],
    [12, 0, 0, 13.4, 13.3],
    [29, 0, 0, 12, 12],
    [35, 0, 0, 8, 10],
  ])

  const traps = [-1, 1].map((q) => oval(body, 'trap', skin, [-3, q * 19, 154], [13, 22, 8], 0, 22))
  return [chest, throat, ...traps]
}

export type ArmPose = {
  shoulder: P
  elbow: P
  wrist: P
  skin: string
  girth?: number
  wristInset?: number
}
export function sculptArm(
  { form, oval, space }: Sculpt,
  { shoulder, elbow, wrist: fist, skin, girth = 1, wristInset = 0 }: ArmPose,
) {
  if (!(girth > 0 && wristInset >= 0) || !Number.isFinite(girth + wristInset))
    throw Error('Invalid arm proportions')
  function axis(from: P, to: P) {
    const v = new Vector3(...to).sub(new Vector3(...from)),
      len = v.length()
    if (!Number.isFinite(len) || len < 1e-6) throw Error('Coincident or invalid arm landmarks')
    const pitch = Math.atan2(v.x, v.z),
      roll = -Math.asin(v.y / len)
    return { s: space(...from, 0, pitch, roll), len }
  }
  const lower = axis(elbow, fist),
    l = lower.len
  const upper = axis(elbow, shoulder),
    u: Space = (x, y, z) => upper.s(x * girth, y * girth, z),
    h = upper.len
  if (l <= 41 + wristInset || h <= 18) throw Error('Arm landmarks too close for this profile')
  const upperId = form(
    u,
    'upper',
    skin,
    [
      [-11, 0, 0, 3, 3],
      [-8, 0, 0, 9, 9],
      [4, 0, 0, 12, 12],
      [0.34 * h, -1, 0, 15, 14],
      [0.6 * h, -0.8, 0, 16.8, 15],
      [h - 7, 0, 0, 15, 16],
      [h + 7, 0, 0, 10, 11],
      [h + 13, 0, 0, 2, 2],
    ],
    1,
    32,
    5,
  )
  const deltoid = oval(u, 'deltoid', skin, [0, 0, h - 3], [19, 19, 22], 0.15, 32)
  const biceps = oval(u, 'biceps', skin, [9, -1, h * 0.46], [10, 13, 23], -0.05, 26)
  const triceps = oval(u, 'triceps', skin, [-8, -3, h * 0.51], [10, 12, 24], 0.04, 24)
  const arm: Space = (x, y, z) => lower.s(x * girth, y * girth, z + l)
  const forearm = form(
    arm,
    'forearm',
    skin,
    [
      [-l - 10, 0, 0, 2, 2],
      [-l - 7, 0, 0, 8, 8],
      [-l, 0, 0, 12, 12],
      [13 - l, 0.4, 0, 14.8, 14],
      [23 - l, 1, 0, 13.8, 13.4],
      [-wristInset - 18, 0, 0, 10, 10],
      [-wristInset - 5, 0, 0, 9, 9],
      [-wristInset, 0, 0, 8, 8],
    ],
    1,
    32,
    5,
  )
  const flexor = oval(arm, 'flexor', skin, [-7, -4, 18 - l], [8, 9, 21], 0.11, 24)

  return {
    upper: u,
    distal: arm,
    length: h,
    parts: [upperId, deltoid, biceps, triceps, forearm, flexor],
  }
}
