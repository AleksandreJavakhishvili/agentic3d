import { Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import { id } from '../id.js'
import type { Solver } from '../physics.js'

const component = z.number().min(-1e6).max(1e6)
const vector = z.tuple([component, component, component])
const common = {
  a: id,
  b: id,
  anchorA: vector
    .default([0, 0, 0])
    .describe(
      'Millimetres from A’s collider centre in A-local axes. B’s mount is inferred from the starting pose.',
    ),
  contacts: z.boolean().default(false),
}
const drive = {
  settleSpeed: z
    .number()
    .positive()
    .max(1e6)
    .optional()
    .describe(
      'Native motorStepLimit only. Relax extra subdivisions near the target within this speed tolerance in mm/s or rad/s.',
    ),
  damping: z.number().positive().max(1e8),
  maxEffort: z
    .number()
    .positive()
    .max(1e15)
    .describe('Maximum torque in kg mm²/s² for a hinge or force in kg mm/s² for a slider.'),
}
export const travelPrediction = z
  .union([z.boolean(), z.literal('exponential'), z.literal('sustained')])
  .optional()
  .describe(
    'Native only. Use true for implicit travel prediction, exponential for integrated velocity and travel, or sustained to distribute resting contact impulses over the interval.',
  )
const axial = {
  ...common,
  axis: vector.refine((v) => Math.hypot(...v) > 1e-9, 'Expected a nonzero local axis'),
  limits: z
    .tuple([component, component])
    .optional()
    .describe('Minimum and maximum relative to the starting pose. Radians for hinges, mm for sliders.'),
  motor: z
    .union([
      z.strictObject({
        ...drive,
        velocity: component,
        predictTravel: travelPrediction,
      }),
      z.strictObject({ ...drive, position: component, stiffness: z.number().positive().max(1e8) }),
    ])
    .optional(),
}
function travel(j: { type: 'slider' | 'hinge'; limits?: [number, number] }) {
  const span = j.type === 'hinge' ? Math.PI : 1e6
  const [lo, hi] = j.limits ?? [-span, span]
  return { span, lo, hi, contains: (value: number) => value >= lo && value <= hi }
}

export const jointSchema = z
  .discriminatedUnion('type', [
    z.strictObject({ ...common, type: z.literal('fixed') }),
    z.strictObject({ ...common, type: z.literal('ball') }),
    z.strictObject({ ...axial, type: z.literal('hinge') }),
    z.strictObject({ ...axial, type: z.literal('slider') }),
  ])
  .superRefine((j, ctx) => {
    if (j.a === j.b) ctx.addIssue({ code: 'custom', message: 'Joint requires distinct bodies' })
    if (!('axis' in j)) return
    const { span, lo, hi, contains } = travel(j)
    if (lo >= hi || lo > 0 || hi < 0 || lo < -span || hi > span)
      ctx.addIssue({
        code: 'custom',
        message: 'Joint limits must increase, include zero and stay within travel',
      })
    if (j.motor && 'position' in j.motor && !contains(j.motor.position))
      ctx.addIssue({ code: 'custom', message: 'Motor target outside joint travel' })
  })

type Instance = {
  assembly?: { center: Vector3 }
  name: string
  config: { type: string }
  position: Vector3
  rotation: Quaternion
  center: Vector3
}
type Joint = z.output<typeof jointSchema>

export function validateMotorTarget(j: Joint | undefined, target: number) {
  if (!j || !('axis' in j) || !j.motor) throw Error('Expected a motorized joint')
  component.parse(target)
  if ('position' in j.motor && !travel(j).contains(target))
    throw Error('Motor target outside joint travel')
}

export function prepareJoints(joints: Record<string, Joint>, instances: Instance[]) {
  const names = Object.keys(joints).sort()
  if (names.length > 512) throw Error('Limit of 512 joints')
  const indices = new Map(instances.map((body, i) => [body.name, i]))
  return names.map((name) => {
    const config = joints[name]
    const a = indices.get(config.a),
      b = indices.get(config.b)
    if (a === undefined || b === undefined) throw Error('Unknown joint body in ' + name)
    const first = instances[a],
      second = instances[b]
    if (first.config.type !== 'dynamic' && second.config.type !== 'dynamic')
      throw Error('Joint needs a dynamic body: ' + name)
    const offsetA = new Vector3(...config.anchorA)
    const anchorA = offsetA.clone().add(first.assembly?.center ?? first.center)
    const inverse = second.rotation.clone().invert()
    const anchorB = anchorA
      .clone()
      .applyQuaternion(first.rotation)
      .add(first.position)
      .sub(second.position)
      .applyQuaternion(inverse)
    const offsetB = anchorB.clone().sub(second.assembly?.center ?? second.center)
    // Both frames start coincident even for rotated bodies and prefab placements.
    const frameA = new Quaternion()
    if ('axis' in config) {
      const axis = new Vector3(...config.axis).normalize()
      // Near -X the usual 1+x loses precision and setFromUnitVectors
      // can snap to a half turn. Rationalize the scalar component.
      const { x, y, z } = axis
      const transverse = Math.hypot(y, z)
      if (x < -0.99999 && transverse > 0)
        frameA.set(0, -z / transverse, y / transverse, transverse / (1 - x)).normalize()
      else frameA.setFromUnitVectors(new Vector3(1, 0, 0), axis)
    }
    const frameB = inverse.multiply(first.rotation).multiply(frameA).normalize()
    return { name, config, a, b, anchorA, anchorB, offsetA, offsetB, frameA, frameB }
  })
}

export type JointReading = {
  active: boolean
  gapMm: number
  rotationErrorRad?: number
  axisErrorRad?: number
  angleRad?: number
  speedRadS?: number
  travelMm?: number
  speedMmS?: number
}

export function hingeAngle(relative: Quaternion) {
  const { x, w } = relative
  // Choose the same half-angle ray for q and -q. At an exact half turn
  // use +π for either sign. The zero projection has no defined twist.
  if (x === 0) return 0
  if (w === 0) return Math.PI
  return 2 * Math.atan2(w < 0 ? -x : x, Math.abs(w))
}

// Half-angle ratios retain small rotations even if a dot product rounds
// to one. A hinge/direction lock ignores twist around frame-local X.
export function jointRotationError(relative: Quaternion, type: Joint['type']) {
  if (type === 'ball') return 0
  const { x, y, z, w } = relative
  return type === 'hinge'
    ? 2 * Math.atan2(Math.hypot(y, z), Math.hypot(w, x))
    : 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w))
}

export function jointReadings(
  joints: ReturnType<typeof prepareJoints>,
  solver: Solver,
  disabled: ReadonlySet<string>,
) {
  return Object.fromEntries(
    joints.map(({ name, config, a, b, offsetA, offsetB, frameA, frameB }): [string, JointReading] => {
      const first = solver.motion(a),
        second = solver.motion(b)
      const ra = offsetA.clone().applyQuaternion(first.orientation),
        rb = offsetB.clone().applyQuaternion(second.orientation)
      const delta = second.position.clone().add(rb).sub(first.position).sub(ra)
      const qa = first.orientation.clone().multiply(frameA),
        qb = second.orientation.clone().multiply(frameB)
      const axis = new Vector3(1, 0, 0).applyQuaternion(qa)
      const value = delta.dot(axis)
      const relative = qa.clone().invert().multiply(qb)
      const active = !disabled.has(config.a) && !disabled.has(config.b)
      const gapMm =
        config.type === 'slider' ? delta.addScaledVector(axis, -value).length() : delta.length()
      const base = { active, gapMm }
      if (config.type === 'ball') return [name, base]
      if (config.type === 'fixed')
        return [name, { ...base, rotationErrorRad: jointRotationError(relative, config.type) }]
      if (config.type === 'hinge') {
        return [
          name,
          {
            ...base,
            axisErrorRad: jointRotationError(relative, config.type),
            angleRad: hingeAngle(relative),
            speedRadS: second.spin.clone().sub(first.spin).dot(axis),
          },
        ]
      }
      // Travel is delta · axis. Its time derivative also includes motion
      // of the axis when the two anchors have a lateral residual.
      const axisRate = new Vector3().crossVectors(first.spin, axis)
      const velocity = second.velocity
        .clone()
        .add(new Vector3().crossVectors(second.spin, rb))
        .sub(first.velocity)
        .sub(new Vector3().crossVectors(first.spin, ra))
      return [
        name,
        {
          ...base,
          rotationErrorRad: jointRotationError(relative, config.type),
          travelMm: value,
          speedMmS: velocity.dot(axis) + delta.dot(axisRate),
        },
      ]
    }),
  )
}
