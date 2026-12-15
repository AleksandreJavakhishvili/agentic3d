import { ballisticSchema, watchBallistic } from './physics/ballistic.js'
import { validateWalkPush, type WalkPushQuery } from './physics/walk-push.js'
import type { TerrainGrid } from './physics/terrain.js'
import { fixedAssembly } from './physics/reference-assembly.js'
import { hingeLoads, type HingeMember } from './physics/reference-loads.js'
import { freeHinge, freeHingeSchema } from './physics/free-hinge.js'
import { freeSliderSchema, freeSlider } from './physics/free-slider.js'
import { supportMonitor, type SupportWatch } from './physics/support.js'
import { meshReader } from './physics/mesh-reader.js'
import { observationTimes } from './physics/observation.js'
import {
  rayTransit,
  validateBeamTarget,
  type TransitWatch,
  type TransitOptions,
} from './physics/ray-transit.js'
import {
  monitorJointResiduals,
  type JointResidualStop,
  type JointResidualSink,
  type projectionCounters,
} from './physics/joint-residual.js'
import { jointMonitor, type JointReadings, type JointThreshold } from './physics/joint-crossing.js'
import { rotationAxis } from './physics/rotation-axis.js'
import {
  expandCompounds,
  colliderGroups,
  prepareAssemblies,
  compoundMass,
  fittedMass,
  type DynamicPiece,
} from './physics/compound.js'
import { vehicles, vehicleSchema, type VehicleInput } from './physics/vehicle.js'
import { walkingSystem, walkSchema, type WalkInput } from './physics/walk.js'
import { sensorSystem } from './physics/sensors.js'
import { restitutionValue, restitutionCurve } from './physics/restitution.js'
import type { FiberProbe } from './physics/fiber-certificate.js'
import { carrierMotion } from './physics/impulse.js'
import type { MechanicalProbe } from './physics/mechanical-certificate.js'
import { energyAudit, type EnergyReading, type MotorImpulse, type MotorSink } from './physics/energy.js'
import type { CarrierProbe } from './physics/carrier-certificate.js'
import { impactLog, type ImpactLogOptions, type ImpactSink } from './physics/impact-log.js'
import type { ContactSink, ImpactReport } from './physics/impact-audit.js'
import { strandSystem } from './physics/strands.js'
import { clothSchema, clothInput, clothSummary } from './physics/cloth.js'
import {
  monitorMotion,
  observedNames,
  type SimulationStop,
  type SimulationHit,
  monitorContact,
  monitorQueries,
  transitOptions,
  monitorSensor,
  monitorViolations,
  solverCounter,
  monitorSolver,
  type SolverStop,
  monitorStrands,
  energyHit,
  isStrandStop,
} from './physics/monitor.js'
import { forceSystem, readLoad, type Loads } from './physics/forces.js'
import {
  mediumSchema,
  forceDuration,
  applicationPoint,
  schedule,
  forceSchedule,
  type LoadCommand,
  type ApplicationPoint,
} from './physics/push.js'
import { boundsReader } from './world-geometry.js'
import { planPath, type PathQuery } from './physics/path.js'
import { prepareShapes, castReport, type ShapeCast } from './physics/shape-casts.js'
import { castRays, prepareRays, type RayBatch } from './physics/rays.js'
import { collisionLayers, layerFields, layerList, canCollide } from './physics/layers.js'
import type { JointObserver } from './physics/joint-audit.js'
import {
  travelPrediction,
  jointSchema,
  prepareJoints,
  jointReadings,
  validateMotorTarget,
} from './physics/joints.js'
import { springSystem, springSchema } from './physics/springs.js'
import { id } from './id.js'
import { driver } from './physics/kinematic.js'
import { poseSampler } from './animated-pose.js'
import { expandedPhysics } from './game/prefabs.js'
import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import type { Frame } from './types.js'

const vector = z.tuple([z.number(), z.number(), z.number()])
const primitive = z.enum(['box', 'sphere', 'cylinder'])
const compoundOf = <T extends z.ZodType>(part: T) =>
  z
    .record(id, part)
    .refine((v) => Object.keys(v).length > 0, 'Expected at least one compound child')
    .optional()
    .describe('Rigid descendant part IDs and fitted collider shapes, in addition to the root shape.')
const compound = compoundOf(primitive)
const dynamicCompound = compoundOf(
  z.union([
    primitive,
    z.strictObject({
      shape: primitive,
      densityScale: z
        .number()
        .positive()
        .describe('Density relative to the root. A shape string uses 1. Total mass stays fixed.'),
    }),
  ]),
)
const contact = {
  ...layerFields,
  sensor: z
    .boolean()
    .optional()
    .describe('Nonblocking trigger for other rigid bodies. Emits begin and end events.'),
  shape: primitive,
  friction: z.number().nonnegative().default(0.5),
  restitution: restitutionValue.default(0),
  restitutionCurve: restitutionCurve.optional(),
}
const contactSurface = z
  .literal('mesh')
  .optional()
  .describe(
    'Use a fixed or animated triangle surface for rigid contacts. Requires a standalone box proxy without a sensor or walking controller.',
  )
const body = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('fixed'), compound, ...contact, contactSurface }),
  z.strictObject({
    type: z.literal('kinematic'),
    compound,
    walk: walkSchema.optional(),
    ...contact,
    contactSurface,
  }),
  z.strictObject({
    type: z.literal('dynamic'),
    compound: dynamicCompound,
    vehicle: vehicleSchema.optional(),
    ...contact,
    mass: z.number().positive().default(1),
    velocity: vector.default([0, 0, 0]),
    rotationAxis: rotationAxis
      .optional()
      .describe(
        'Allow spin around one world axis or lock orientation. Translation stays free. Omit for unrestricted rotation.',
      ),
    angularVelocity: vector.default([0, 0, 0]),
    ccd: z.boolean().default(true),
  }),
])

export const physicsEngineSchema = z.enum(['rapier', 'native'])
export const physicsSchema = z.strictObject({
  backend: physicsEngineSchema.default('rapier'),
  motorStepLimit: z
    .number()
    .positive()
    .max(1)
    .optional()
    .describe(
      'Native motors only. Limit solver interval times max(damping, sqrt(stiffness)). Smaller values increase accuracy and cost. Try 0.1.',
    ),
  contactTiming: z
    .literal('entry')
    .optional()
    .describe(
      'Native only. Resolve new CCD contacts at first entry and integrate supported sphere and sideways cylinder slip transitions within a step.',
    ),
  gravity: vector.default([0, 0, -9810]),
  dt: z
    .number()
    .min(1 / 1000)
    .max(1 / 30)
    .default(1 / 120),
  strandNodeMassKg: z
    .number()
    .min(1e-12)
    .max(1000)
    .optional()
    .describe(
      'Enable attachment loads and root contact impulses. Mass in kg per mobile node at relativeMass 1.',
    ),
  substeps: z
    .int()
    .min(1)
    .max(8)
    .optional()
    .describe('Coupled spring and collision solves per fixed tick, default 1'),
  bodies: z.record(z.string(), body),
  cloth: z.record(id, clothSchema).optional(),
  joints: z.record(id, jointSchema).optional(),
  springs: z.record(id, springSchema).optional(),
  impulses: schedule.optional(),
  forces: forceSchedule.optional(),
  medium: mediumSchema.optional(),
})

export const bodyMasses = z
  .record(id, z.number().positive())
  .describe('Replace total mass in kg on named top-level dynamic bodies, including compound roots.')
export function withMasses(physics: Frame['scene']['physics'], massesKg: z.output<typeof bodyMasses>) {
  if (!physics) throw Error('Scene has no physics')
  const bodies = { ...physics.bodies }
  for (const [id, mass] of Object.entries(massesKg)) {
    const body = bodies[id]
    if (!Object.hasOwn(bodies, id) || body.type !== 'dynamic')
      throw Error('Mass override requires a dynamic body: ' + id)
    bodies[id] = { ...body, mass }
  }
  return { ...physics, bodies }
}

export const solverSettings = z.strictObject({
  contactTiming: physicsSchema.shape.contactTiming
    .nullable()
    .describe(
      'Set entry timing for native CCD. Use null to remove the native-only option, or omit to inherit.',
    ),
  backend: physicsEngineSchema.optional(),
  substeps: physicsSchema.shape.substeps,
  predictTravel: z
    .record(id, travelPrediction.unwrap())
    .optional()
    .describe(
      'Set travel integration by top-level velocity motor joint name. Use false to restore the default.',
    ),
})
export function withSolver(
  physics: Frame['scene']['physics'],
  settings: z.input<typeof solverSettings>,
) {
  if (!physics) throw Error('Scene has no physics')
  const joints = { ...physics.joints }
  for (const [name, predictTravel] of Object.entries(settings.predictTravel ?? {})) {
    const joint = joints[name]
    if (
      !Object.hasOwn(joints, name) ||
      !('motor' in joint) ||
      !joint.motor ||
      !('velocity' in joint.motor)
    )
      throw Error('Expected top-level velocity motor joint ' + name)
    joints[name] = { ...joint, motor: { ...joint.motor, predictTravel } }
  }
  const result = {
    ...physics,
    ...(settings.predictTravel && { joints }),
    ...(settings.backend !== undefined && { backend: settings.backend }),
    ...(settings.substeps !== undefined && { substeps: settings.substeps }),
  }
  if (settings.contactTiming === null) delete result.contactTiming
  else if (settings.contactTiming !== undefined) result.contactTiming = settings.contactTiming
  return result
}

function prepare(frame: Frame) {
  const config = expandedPhysics(frame.scene)
  const dynamic = Object.values(frame.scene.fibers ?? {}).filter((f) => f.dynamics)
  if (dynamic.length) {
    if (!config) throw Error('Dynamic fibers require scene.physics')
    for (const f of dynamic) {
      if (f.dynamics?.solidFriction && !f.dynamics.solidContacts)
        throw Error('solidFriction requires solidContacts')
      for (const name of f.dynamics?.solidContacts ?? []) {
        if (config.bodies[name]?.sensor) throw Error('Strand solid contact cannot target sensor ' + name)
        if (!Object.hasOwn(config.bodies, name)) throw Error('Unknown strand contact body: ' + name)
        if (f.compressAgainst === name)
          throw Error('Choose simulated contact or visual compression for ' + name)
      }
    }
    if (dynamic.some((f) => f.supportPlane))
      throw Error('Dynamic fibers cannot use a static support plane')
    const game = frame.scene.game
    if (game && (!('mode' in game) || game.mode !== 'sandbox'))
      throw Error('Dynamic fibers require studio or sandbox playback')
  }
  if (!config) return
  const parsed = physicsSchema.parse(config)
  const { gravity, dt, bodies, backend, medium, joints, impulses = [], forces = [] } = parsed
  const motors = Object.values(joints ?? {}).flatMap((j) => ('motor' in j && j.motor ? [j.motor] : []))
  if (backend !== 'native' && motors.some((m) => 'predictTravel' in m && m.predictTravel))
    throw Error('predictTravel requires native physics')
  if (parsed.motorStepLimit === undefined && motors.some((m) => m.settleSpeed !== undefined))
    throw Error('settleSpeed requires motorStepLimit')
  if (parsed.motorStepLimit !== undefined) {
    if (backend !== 'native') throw Error('motorStepLimit requires native physics')
    if (!motors.length) throw Error('motorStepLimit requires a motorized joint')
  }
  if (parsed.contactTiming && backend !== 'native') throw Error('contactTiming requires native physics')
  for (const { target } of impulses) {
    if (bodies[target]?.type !== 'dynamic')
      throw Error('Scheduled impulse requires dynamic body ' + target)
  }
  for (const { target } of forces)
    if (bodies[target]?.type !== 'dynamic')
      throw Error('Scheduled force requires dynamic body ' + target)
  for (const target of Object.keys(medium?.dragAreaMm2 ?? {}))
    if (bodies[target]?.type !== 'dynamic') throw Error('Drag requires dynamic body ' + target)
  const ids = new Set(Object.keys(bodies))
  const owners = expandCompounds(frame.scene, parsed, ids)
  const names = Object.keys(bodies).sort()
  const childPose = owners.size ? poseSampler(frame.scene, new Set()) : undefined
  const clothNames = Object.keys(config.cloth ?? {}).sort()
  const game = frame.scene.game
  if (clothNames.length && game && (!('mode' in game) || game.mode !== 'sandbox'))
    throw Error('Cloth requires a studio or sandbox scene')
  if (clothNames.length > 8) throw Error('Limit of eight cloth parts')
  const groups = collisionLayers({ ...bodies, ...config.cloth })
  const cloth = clothNames.map((name) => {
    if (Object.hasOwn(bodies, name)) throw Error('Cloth cannot also be a rigid body: ' + name)
    const layer = config.cloth![name]
    if (layer.selfCollision && backend !== 'native')
      throw Error('Cloth selfCollision requires native physics: ' + name)
    return clothInput(frame, name, layer, groups(layer, layer.collidesWith), ids)
  })
  if (!names.length && !cloth.length && !dynamic.length) throw Error('Physics needs at least one body')
  const bounds = boundsReader()
  let compile: ReturnType<typeof poseSampler> | undefined
  const instances = names.map((name) => {
    if (backend !== 'native' && bodies[name].restitutionCurve)
      throw Error('restitutionCurve requires native physics: ' + name)
    if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown physics object ' + name)
    const { mesh, matrix } = frame.model.objects[name]
    const position = new Vector3()
    const rotation = new Quaternion()
    const scale = new Vector3()
    new Matrix4().fromArray(matrix).decompose(position, rotation, scale)

    const config = bodies[name]
    if (
      config.type === 'dynamic' &&
      config.rotationAxis &&
      config.angularVelocity.some((v, i) => v !== 0 && config.rotationAxis !== 'xyz'[i])
    )
      throw Error(name + ' angularVelocity violates rotationAxis')
    const walkTarget =
      config.type === 'kinematic' && config.walk
        ? { position: position.clone(), rotation: rotation.clone() }
        : undefined
    if (walkTarget) {
      if (config.sensor || gravity[0] || gravity[1] || gravity[2] >= 0)
        throw Error('Walking requires a solid body and downward Z gravity: ' + name)
      const pose = (compile ??= poseSampler(frame.scene, ids))(name)
      if (pose.root || pose.driven)
        throw Error('Walking conflicts with a moving parent or animation: ' + name)
    }
    const motion = walkTarget
      ? { drive: (_: number) => walkTarget, turn: undefined }
      : config.type === 'kinematic'
        ? driver(
            frame.scene,
            name,
            owners.has(name) ? childPose! : (compile ??= poseSampler(frame.scene, ids)),
          )
        : undefined
    const drive = motion?.drive
    if (drive) {
      const start = drive(0)
      position.copy(start.position)
      rotation.copy(start.rotation)
    }

    // Mesh vertices are local. Scale the collider once, keeping its offset from the object origin.
    const box = bounds(frame.model.meshes[mesh])
    const center = box.getCenter(new Vector3()).multiply(scale)
    const half = box.getSize(new Vector3()).multiply(scale).multiplyScalar(0.5)
    const meshSurface = config.type !== 'dynamic' && config.contactSurface === 'mesh'
    if (
      !half.toArray().every((v) => Number.isFinite(v) && (v > 0 || (meshSurface && v === 0))) ||
      half.toArray().filter((x) => x > 0).length < 2
    )
      throw Error('Invalid physics dimensions for ' + name)
    const shape = mesh.startsWith('procedural-')
      ? frame.scene.shapes?.[mesh.slice('procedural-'.length)]
      : undefined
    const grid =
      shape?.kind === 'heightfield' && scale.x > 0 && scale.y > 0 && scale.z > 0
        ? { rows: shape.heights.length, cols: shape.heights[0].length }
        : undefined
    let contactMesh: { positions: number[]; indices: number[]; grid?: TerrainGrid } | undefined
    if (meshSurface) {
      if (config.shape !== 'box' || config.sensor || config.compound || owners.has(name) || walkTarget)
        throw Error(
          'Mesh contacts require a standalone box proxy without sensor or walking controller: ' + name,
        )
      const geometry = frame.model.meshes[mesh]
      contactMesh = {
        ...(grid && { grid }),
        positions: geometry.positions.map(
          (x, i) => x * scale.getComponent(i % 3) - center.getComponent(i % 3),
        ),
        indices: geometry.indices,
      }
    }
    return {
      name,
      ...(contactMesh && { contactMesh }),
      ...(grid && { grid }),
      assembly: undefined as DynamicPiece | undefined,
      owner: owners.get(name) ?? name,
      config: bodies[name],
      groups: groups(bodies[name], bodies[name].collidesWith),
      drive,
      ...(motion?.turn && { turn: motion.turn, keyTimes: motion.keyTimes }),
      ...(walkTarget ? { walkTarget } : {}),
      matrix: drive ? new Matrix4().compose(position, rotation, scale).toArray() : matrix.slice(),
      position,
      rotation,
      scale,
      center,
      half,
    }
  })
  if (owners.size) prepareAssemblies(instances)
  if (instances.some((i) => i.assembly)) {
    if (backend === 'native' && cloth.length) throw Error('Native cloth cannot use dynamic compounds')
    if (dynamic.length) throw Error('Dynamic strands cannot use dynamic compounds')
  }
  return {
    gravity,
    dt,
    ...(parsed.motorStepLimit && { motorStepLimit: parsed.motorStepLimit }),
    ...(parsed.contactTiming && { contactTiming: parsed.contactTiming }),
    instances,
    backend,
    groups,
    cloth,
    ...(joints ? { joints: prepareJoints(joints, instances) } : {}),
    springs: config.springs,
    forces,
    medium,
    impulses: impulses.sort((a, b) => a.step - b.step),
  }
}

/** Fitted mass properties at the authored pose, before solver integration. */
export function inspectMass(frame: Frame, names: readonly string[]) {
  const input = prepare(frame)
  if (!input) throw Error('Scene has no physics')
  const { instances } = input
  const groups = colliderGroups(instances)
  return Object.fromEntries(
    names.map((name) => {
      const members = groups.get(name)
      if (!members) throw Error('Unknown physics body: ' + name)
      const root = members.find((i) => instances[i].name === name)!
      const { config, rotation, position } = instances[root]
      if (config.type !== 'dynamic') throw Error('Expected dynamic body: ' + name)
      const report = fittedMass(instances, root, members)
      const centerWorldMm = new Vector3(...report.centerLocalMm)
        .applyQuaternion(rotation)
        .add(position)
        .toArray()
      return [name, { massKg: config.mass, centerWorldMm, ...report }] as const
    }),
  )
}

export function validatePhysics(frame: Frame): void {
  const input = prepare(frame)
  if (input) vehicles(frame, input)
  if (input)
    springSystem(frame, input)?.place(
      (name) => frame.model.objects[name].matrix,
      (name, matrix) => {
        frame.model.objects[name].matrix = matrix
      },
    )
}

export type PhysicsInput = Omit<
  NonNullable<ReturnType<typeof prepare>>,
  'backend' | 'groups' | 'impulses' | 'forces' | 'medium'
> & {
  auditSubsteps?: number
  onImpact?: ImpactSink
  onContact?: ContactSink
  onJointSolve?: JointObserver
  onJointResidual?: JointResidualSink
}
type Transforms = Record<string, number[]>
type Impulse = [number, number, number]
type ImpactProbe = {
  pairs: [number, number][]
  hit?: {
    fraction: number
    normal: number[]
    points: number[][]
    overlapMm: number
    transforms: Transforms
  }
}
export type Solver = {
  selfContacts?: ReadonlySet<string>
  clothPositions?(name: string): Float32Array
  supportsImpact?: boolean
  motion(index: number): { position: Vector3; orientation: Quaternion; velocity: Vector3; spin: Vector3 }
  firstViolation?(): ImpactReport['firstViolation']
  angularProfile?(): { extraSteps: number; splitIntervals: number; maxDivisions: number }
  diagnostics?(): Partial<typeof projectionCounters> & {
    substeps: number
    motorExtraSteps?: number
    motorRelaxedIntervals?: number
    sphereSplits: number
    boxSplits: number
    cylinderSplits: number
    broadphase?: string
    directPasses: number
    sweepPasses: number
    pairChecks: number
    narrowPhaseTests: number
    peakFactorEntries: number
    normalBlocks: number
    frictionBlocks: number
    peakFrictionEntries: number
    frictionBudgetHits: number
    velocityPasses: number
    velocityLimitHits: number
    impacts?: ImpactReport
  }
  step(
    seconds: number,
    external?: Loads,
    probe?: ImpactProbe,
    interior?: (fraction: number) => void,
  ): void
  contacts(): [string, string][]
  transforms(): Transforms
  free(): void
  impulse(index: number, delta: Impulse, point?: Vector3, moment?: Vector3): void
  observeMotors?(sink: (sample: Omit<MotorImpulse, 'workJ'>) => void): void
  setMotorTarget?(name: string, target: number): void
  reset(index: number): void
  setGroups(index: number, groups: number): void
  setClothGroups?(name: string, groups: number): void
  enable(index: number, enabled: boolean): void
}
export type PhysicsBackend = {
  name: string
  create(input: PhysicsInput): Promise<Solver>
}

// Vite define for single-file games. Ordinary builds load only the requested module.
declare const __AGENTIC3D_NATIVE_ONLY__: boolean
async function loadBackend(name: PhysicsInputName) {
  if (name === 'native') return (await import('./physics/native.js')).backend
  if (typeof __AGENTIC3D_NATIVE_ONLY__ !== 'undefined' && __AGENTIC3D_NATIVE_ONLY__)
    throw Error('This game was built for native physics only')
  return (await import('./physics/rapier.js')).backend
}
type PhysicsInputName = z.infer<typeof physicsEngineSchema>

/** One fixed-step world. Snapshots belong to the caller. Dispose with free(). */
export async function openPhysics(
  frame: Frame,
  options: {
    energy?: boolean
    onEnergy?: (reading: EnergyReading) => void
    onMotor?: MotorSink
    onJointSolve?: JointObserver
    rayTransit?: TransitOptions
    rayWatches?: readonly TransitWatch[]
    solverStop?: SolverStop
    jointResiduals?: boolean | JointResidualStop
    supportWatches?: readonly SupportWatch[]
    jointWatches?: readonly JointThreshold[]
    auditSprings?: boolean
    auditImpacts?: boolean
    onImpact?: ImpactSink
    onContact?: ContactSink
    fiberProbe?: FiberProbe
    carrierProbe?: CarrierProbe
  } = {},
) {
  const input = prepare(frame)
  if (!input) throw Error('Scene has no physics')
  const support = options.supportWatches?.length
    ? supportMonitor(frame, expandedPhysics(frame.scene)!.bodies, options.supportWatches)
    : undefined
  if (options.onJointSolve && (input.backend !== 'native' || !input.joints?.length))
    throw Error('Joint observations require native joints')
  if ((options.onContact || options.carrierProbe) && input.backend !== 'native')
    throw Error('Contact certificates require native physics')
  if ((options.onContact || options.carrierProbe) && input.joints?.length)
    throw Error('Contact certificates exclude joint impulses')
  if (options.carrierProbe) {
    const name = options.carrierProbe.name
    if (Object.values(frame.scene.fibers ?? {}).some((f) => f.dynamics?.solidContacts?.includes(name)))
      throw Error('Carrier certificates exclude bodies receiving solid strand impacts')
    if (!frame.scene.physics?.strandNodeMassKg)
      throw Error('Carrier certificates require physics.strandNodeMassKg')
    if (!input.instances.some((i) => i.name === name && i.config.type === 'dynamic'))
      throw Error('Expected dynamic carrier: ' + name)
  }
  for (const watch of options.rayWatches ?? [])
    validateBeamTarget(watch, (id) => input.instances.some((b) => b.owner === id))
  const transit = rayTransit(options.rayTransit, options.rayWatches)
  const { instances, dt } = input
  const count = frame.scene.physics?.substeps ?? 1
  if (options.fiberProbe) {
    const { entity, body, link, substep } = options.fiberProbe
    const layer = frame.scene.fibers?.[entity]
    const target = instances.find((i) => i.name === body)
    if (!layer?.dynamics?.ccd || !target || !layer.dynamics.solidContacts?.includes(target.owner))
      throw Error('Fiber certificate requires ccd and a listed solidContacts target')
    if (link >= layer.count * 2 || substep > count) throw Error('Fiber link or substep outside scene')
  }
  const stop = typeof options.jointResiduals === 'object' ? options.jointResiduals : undefined
  const canCheck = input.backend === 'native' && input.joints?.length
  if (stop && !canCheck) throw Error('Joint residual breakpoints require native joints')
  if (stop?.joint !== undefined && !input.joints?.some((j) => j.name === stop.joint))
    throw Error('Unknown joint ' + stop.joint)
  const residuals =
    options.jointResiduals && canCheck ? monitorJointResiduals(dt, count, stop) : undefined
  const integration = {
    ...input,
    instances: instances.map((b) => (b.config.sensor ? { ...b, groups: 0 } : b)),
    dt: dt / count,
    auditSubsteps: options.auditImpacts || options.onContact || options.onImpact ? count : undefined,
    onImpact: options.onImpact,
    onContact: options.onContact,
    onJointSolve: options.onJointSolve,
    onJointResidual: residuals?.record,
  }
  const fleet = vehicles(frame, integration)
  const springs = springSystem(frame, integration)
  const contacts = new Map<string, [string, string]>()
  let loads: Record<string, number> = {}
  const backend = await loadBackend(input.backend)
  const crossings = options.jointWatches?.length
    ? jointMonitor(options.jointWatches, input.joints ?? [])
    : undefined
  const solver = await backend.create(integration)
  const disabled = new Set<string>()
  const strands = strandSystem(frame, integration, solver, disabled)
  let energy: ReturnType<typeof energyAudit> | undefined
  let solverMonitor: ReturnType<typeof monitorSolver> | undefined
  try {
    if (options.solverStop) solverMonitor = monitorSolver(options.solverStop, solver)
    if (options.energy || options.onEnergy || options.onMotor)
      energy = energyAudit(integration, solver, disabled, springs, strands, options.onMotor)
  } catch (error) {
    solver.free()
    throw error
  }
  const indices = new Map(instances.map(({ name }, i) => [name, i]))
  const members = colliderGroups(instances)
  const hasCompounds = members.size !== instances.length
  const forces = forceSystem(input.forces, indices, input)
  let hasForces = input.forces.length > 0 || forces.hasDrag
  let external: Loads | undefined
  // Rigid indices stay stable for ray and path queries. Sheets have
  // their own handles but share the same collision-layer table.
  const activeGroups = [...instances, ...input.cloth].map((body) => body.groups)
  const meshQueries = meshReader(frame.model, instances, indices)
  const walking = walkingSystem(
    meshQueries,
    instances,
    activeGroups,
    disabled,
    integration.dt,
    input.gravity[2],
    frame.scene.animation,
    support,
  )
  const sensors = sensorSystem(instances, activeGroups, disabled, members)
  const observe = sensors || transit ? observationTimes(instances, frame.scene.animation) : undefined
  const selfContacts = new Set<string>()
  const clothByName = new Map(input.cloth.map((c, i) => [c.name, { ...c, index: i + instances.length }]))
  const groupOf = (name: string) => activeGroups[indices.get(name) ?? clothByName.get(name)!.index]
  function clothPositions(name: string) {
    check()
    const layer = clothByName.get(name)
    if (!layer || !solver.clothPositions) throw Error('Unknown cloth part ' + name)
    const positions = ticks ? solver.clothPositions(name) : layer.positions.slice()
    if (!positions.every(Number.isFinite)) throw Error('Nonfinite cloth positions: ' + name)
    return positions
  }
  const invalidated = new Set<string>()
  // Keep authored matrices exact until integration, even for f32 backends.
  const authored = new Set(indices.keys())
  let nextImpulse = 0
  let ticks = 0
  let freed = false
  function check() {
    if (freed) throw Error('Physics world has been freed')
  }
  function index(name: string, dynamic = false) {
    check()
    const i = indices.get(name)
    if (i === undefined || instances[i].owner !== name) throw Error('Unknown physics body ' + name)
    if (dynamic && instances[i].config.type !== 'dynamic') throw Error('Expected dynamic body ' + name)
    return i
  }
  function mobileIndex(name: string) {
    const i = index(name)
    if (!instances[i].walkTarget && instances[i].config.type !== 'dynamic')
      throw Error('Expected dynamic body or walking character ' + name)
    return i
  }
  function apply(i: number, delta: Impulse, at?: ApplicationPoint) {
    if (disabled.has(instances[i].name)) return
    let point: Vector3 | undefined
    if (at && 'local' in at) {
      const { position, orientation } = solver.motion(i)
      point = new Vector3(...at.local).applyQuaternion(orientation).add(position)
    } else if (at) point = new Vector3(...at.world)
    solver.impulse(i, delta, point)
    energy?.boundary()
  }
  function impulse(name: string, delta: Impulse, at?: ApplicationPoint) {
    const i = index(name, true)
    if (
      !Array.isArray(delta) ||
      delta.length !== 3 ||
      !Number.isFinite(delta[0]) ||
      !Number.isFinite(delta[1]) ||
      !Number.isFinite(delta[2])
    )
      throw Error('Expected finite XYZ impulse')
    apply(i, delta, at === undefined ? undefined : applicationPoint.parse(at))
  }
  function transforms() {
    check()
    const matrices = solver.transforms()
    for (const name of authored) matrices[name] = instances[indices.get(name)!].matrix.slice()
    return matrices
  }
  function queryWorld(poses = transforms()) {
    return {
      instances,
      poses,
      meshQueries,
      groups: activeGroups,
      disabled,
      index,
      velocityAt(name: string, center: Vector3) {
        const { position, spin, velocity } = solver.motion(indices.get(name)!)
        return new Vector3().crossVectors(spin, center.clone().sub(position)).add(velocity)
      },
    }
  }
  function withAttachments(matrices: Transforms) {
    if (hasCompounds) for (const b of instances) if (b.owner !== b.name) delete matrices[b.name]
    fleet?.place(matrices)
    springs?.place(
      (name) => matrices[name],
      (name, matrix) => {
        matrices[name] = matrix
      },
    )
    return matrices
  }
  return {
    backend: backend.name,
    energy() {
      check()
      return energy?.read()
    },
    clothPositions,
    hasVehicles: !!fleet,
    driveVehicle(name: string, input: VehicleInput) {
      check()
      if (!fleet) throw Error('Expected vehicle ' + name)
      fleet.drive(name, input)
    },
    vehicleState() {
      check()
      return fleet?.snapshot()
    },
    moveCharacter(name: string, input: WalkInput) {
      check()
      if (!walking) throw Error('Expected walking character ' + name)
      walking.move(name, input)
    },
    hasCharacters: !!walking,
    walkPush(query: WalkPushQuery) {
      check()
      return walking?.push(query)
    },
    characters() {
      check()
      return walking?.snapshot()
    },
    hasSensors: !!sensors,
    sensorState() {
      check()
      return sensors?.state()
    },
    hasCloth: input.cloth.length > 0,
    hasStrands: !!strands,
    strandSolid(name: string, body?: string) {
      check()
      return strands?.solid(name, body)
    },
    strandLoad(name: string) {
      check()
      return strands?.load(name)
    },
    strandState(name?: string) {
      check()
      return strands?.state(name) ?? {}
    },
    colliderParts(name: string) {
      index(name)
      return members.get(name)!.map((i) => {
        const b = instances[i]
        return {
          part: b.name,
          shape: b.config.shape,
          dimensions: b.half.clone().multiplyScalar(2).toArray(),
        }
      })
    },
    colliderDimensions(name: string) {
      check()
      return instances[index(name)].half.clone().multiplyScalar(2).toArray()
    },
    /** Packed joint XYZ then tip XYZ in world mm for each strand. */
    strandPositions(name: string, target?: Float64Array) {
      check()
      if (!strands) throw Error('No dynamic fibers')
      return strands.positions(name, target)
    },
    strandNodes(name: string) {
      check()
      if (!strands) throw Error('No dynamic fibers')
      return strands.nodes(name)
    },
    strandGeometry(name: string) {
      check()
      if (!strands) throw Error('No dynamic fibers')
      return strands.geometry(name)
    },
    selfContact(name: string) {
      check()
      if (!clothByName.get(name)?.config.selfCollision)
        throw Error('Expected cloth with selfCollision enabled: ' + name)
      return selfContacts.has(name)
    },
    clothState: () =>
      Object.fromEntries(
        input.cloth.map((c) => [
          c.name,
          {
            ...clothSummary(c.positions, clothPositions(c.name)),
            ...(c.config.selfCollision ? { selfContact: selfContacts.has(c.name) } : {}),
          },
        ]),
      ),
    hasJoints: !!input.joints?.length,
    jointResiduals: residuals,
    rayTransit: () => transit?.hit() ?? null,
    rayCrossing: (index: number) => (index >= 0 ? (transit?.hit(index + 1) ?? null) : null),
    solverHit: () => solverMonitor?.hit() ?? null,
    setMotorTarget(name: string, target: number) {
      check()
      validateMotorTarget(input.joints?.find((j) => j.name === name)?.config, target)
      if (!solver.setMotorTarget) throw Error('Backend does not support joint motors')
      solver.setMotorTarget(name, target)
    },
    supportChange(index: number) {
      check()
      return support?.hit(index)
    },
    jointCrossing(index: number) {
      check()
      const hit = crossings?.hit(index)
      return hit ? { ...hit } : undefined
    },
    jointState() {
      check()
      return jointReadings(input.joints ?? [], solver, disabled)
    },
    hasSprings: !!springs,
    get hasForces() {
      return hasForces
    },
    force(request: z.input<typeof forceDuration>) {
      const load = forceDuration.parse(request)
      forces.add(load, index(load.target, true), ticks + 1)
      hasForces = true
    },
    appliedLoad(name: string) {
      const i = mobileIndex(name)
      const load = external?.get(i)
      return load && readLoad(load)
    },
    appliedLoads() {
      check()
      return Object.fromEntries(
        Array.from(external ?? [], ([i, load]) => [instances[i].name, readLoad(load)] as const),
      )
    },
    dt,
    supportsImpact: !!solver.supportsImpact,
    step(pair?: [string, string]) {
      check()
      if (pair && pair[0] === pair[1]) throw Error('Contact requires distinct bodies')
      if (pair && !solver.supportsImpact)
        throw Error('Impact capture requires native physics without cloth')
      let probe: ImpactProbe | undefined
      if (pair) {
        const left = instances[index(pair[0])],
          right = instances[index(pair[1])]
        probe = {
          pairs: members
            .get(left.name)!
            .flatMap((i) => members.get(right.name)!.map((j): [number, number] => [i, j])),
        }
      }
      support?.start()
      crossings?.start(solver, disabled)
      while (input.impulses[nextImpulse]?.step === ticks + 1) {
        const { target, vector, at } = input.impulses[nextImpulse++]
        apply(indices.get(target)!, vector, at)
      }
      let observed = sensors || transit ? transforms() : undefined
      if (observed) {
        transit?.start(queryWorld(observed))
        sensors?.start(observed)
      }
      selfContacts.clear()
      external = forces.step(ticks + 1, solver, disabled)
      // Inputs and world-space loads belong to the authored tick. Advance
      // the coupled spring/contact system on a finer clock within it.
      if (count > 1) {
        contacts.clear()
        loads = {}
      }
      for (let i = 0; i < count; i++) {
        const seconds = (ticks * count + i + 1) * integration.dt
        walking?.step(
          i === 0 ? transforms() : solver.transforms(),
          i + 1,
          i === count - 1,
          (ticks * count + i) * integration.dt,
          seconds,
        )
        if (springs) {
          const sample = springs.step(
            solver,
            disabled,
            seconds,
            external,
            energy || options.auditSprings ? { tick: ticks + 1, substep: i + 1 } : undefined,
          )
          if (count === 1) loads = sample
          else
            for (const [name, value] of Object.entries(sample))
              loads[name] = (loads[name] ?? 0) + value / count
        }
        const applied =
          fleet?.step(
            solver,
            {
              instances,
              poses: i === 0 ? transforms() : solver.transforms(),
              groups: activeGroups,
              disabled,
              index,
            },
            external,
            i === count - 1,
          ) ?? external
        const capture = probe?.hit ? undefined : probe
        strands?.captureSolids()
        // Internal solver samples and animation splits share the authored
        // substep clock. Commit sensor state only at its final endpoint.
        let previousFraction = 0
        const sampleMotion = (fraction: number) => {
          if (!observed || (!sensors && transit?.done())) return
          const poses = solver.transforms()
          const span = fraction - previousFraction
          const visit = (sample: Transforms, lo: number, hi: number) => {
            sensors?.sample(sample, i + 1, fraction === 1 && hi === 1)
            transit?.sample(
              sample,
              ticks + 1,
              i + 1,
              count,
              previousFraction + span * lo,
              hi === 1 ? fraction : previousFraction + span * hi,
            )
          }
          if (observe) {
            const base = ticks * count + i
            observe(
              (base + previousFraction) * integration.dt,
              (base + fraction) * integration.dt,
              observed,
              poses,
              visit,
              fraction < 1,
            )
          } else visit(poses, 0, 1)
          previousFraction = fraction
          observed = poses
        }
        solver.step(
          seconds,
          applied,
          capture,
          crossings?.observeSolver || observed
            ? (fraction) => {
                if (crossings?.observeSolver) crossings.sample(solver, disabled, i + 1, count, fraction)
                sampleMotion(fraction)
              }
            : undefined,
        )
        solverMonitor?.record(ticks + 1, i + 1)
        energy?.afterRigid()
        strands?.step(
          seconds,
          i,
          count,
          options.carrierProbe?.tick === ticks + 1 ? options.carrierProbe : undefined,
          energy?.afterAttachment,
          options.fiberProbe?.tick === ticks + 1 && options.fiberProbe.substep === i + 1
            ? options.fiberProbe
            : undefined,
        )
        crossings?.sample(solver, disabled, i + 1, count)
        sampleMotion(1)
        energy?.sample(ticks + 1, i + 1, external)
        if (options.onEnergy) options.onEnergy(energy!.read())
        if (solver.selfContacts) for (const name of solver.selfContacts) selfContacts.add(name)
        if (count > 1) {
          if (capture?.hit) capture.hit.fraction = (i + capture.hit.fraction) / count
          for (const pair of solver.contacts()) contacts.set(pair.join('\0'), pair)
        }
      }
      ticks++
      invalidated.clear()
      for (const name of authored)
        if (!disabled.has(name) || instances[indices.get(name)!].drive) authored.delete(name)
      if (probe?.hit) {
        const hit = probe.hit
        return {
          ...hit,
          seconds: (ticks - 1 + hit.fraction) * dt,
          transforms: withAttachments(hit.transforms),
        }
      }
    },
    springTransfers() {
      check()
      return springs?.transfers()
    },
    springProfile() {
      check()
      return springs?.profile()
    },
    springSolve() {
      check()
      return springs?.read()
    },
    springLoads() {
      check()
      return { ...loads }
    },
    firstViolation() {
      check()
      return solver.firstViolation?.()
    },
    angularProfile: solver.angularProfile,
    diagnostics() {
      check()
      return solver.diagnostics?.()
    },
    contacts() {
      check()
      const pairs = count === 1 ? solver.contacts() : [...contacts.values()].sort()
      const visible = pairs.filter(
        ([a, b]) =>
          !disabled.has(a) &&
          !disabled.has(b) &&
          !invalidated.has(a) &&
          !invalidated.has(b) &&
          canCollide(groupOf(a), groupOf(b)),
      )
      if (!hasCompounds) return visible
      const unique = new Map<string, [string, string]>()
      for (const pair of visible) {
        const names = pair.map((n) => instances[indices.get(n)!]?.owner ?? n).sort() as [string, string]
        if (names[0] !== names[1]) unique.set(names.join('\0'), names)
      }
      return [...unique.values()].sort()
    },
    compoundMass(name: string) {
      const root = index(name)
      return compoundMass(instances, root, members.get(name)!)
    },
    dynamicCenter(name: string) {
      const i = mobileIndex(name)
      const { center, position, rotation, assembly } = instances[i]
      return authored.has(name)
        ? (assembly?.center ?? center).clone().applyQuaternion(rotation).add(position)
        : solver.motion(i).position
    },
    planPath(query: PathQuery) {
      return planPath(query, instances, transforms(), activeGroups, disabled, index, ticks, dt)
    },
    castReport(queries: ShapeCast[]) {
      return castReport(queries, queryWorld())
    },
    castShapes(queries: ShapeCast[]) {
      return prepareShapes(queries)(queryWorld())
    },
    prepareShapes(queries: ShapeCast[]) {
      check()
      const read = prepareShapes(queries)
      return () => read(queryWorld())
    },
    prepareRays(queries: RayBatch) {
      check()
      const read = prepareRays(queries)
      return () => read(queryWorld())
    },
    castRays(queries: RayBatch) {
      return castRays(queries, queryWorld())
    },
    transforms() {
      return withAttachments(transforms())
    },
    /** Apply a world impulse in kg mm/s, optionally away from the center of mass. */
    impulse,
    motion(name: string) {
      const i = index(name)
      const state = solver.motion(i)
      return {
        enabled: !disabled.has(name),
        centerMm: state.position.toArray(),
        ...carrierMotion(state),
      }
    },
    reset(name: string) {
      const i = mobileIndex(name)
      fleet?.reset(name)
      walking?.reset(name)
      solver.reset(i)
      strands?.reset(i, ticks * dt)
      energy?.boundary()
      for (const j of members.get(name)!) {
        authored.add(instances[j].name)
        invalidated.add(instances[j].name)
      }
    },
    /** Change physical interactions without disabling the body. Omit layers to restore the scene filter. */
    setCollisions(name: string, layers?: string[]) {
      check()
      const sheet = clothByName.get(name)
      const i = sheet?.index ?? index(name)
      const collider = sheet ?? instances[i]
      const groups =
        layers === undefined ? collider.groups : input.groups(collider.config, layerList.parse(layers))
      if (groups === activeGroups[i]) return
      if (sheet) {
        if (!solver.setClothGroups) throw Error('Backend cannot change cloth collision layers')
        solver.setClothGroups(name, groups)
        activeGroups[i] = groups
      } else
        for (const j of members.get(name)!) {
          if (!instances[j].config.sensor) solver.setGroups(j, groups)
          activeGroups[j] = groups
        }
    },
    enable(name: string, enabled: boolean) {
      const i = index(name)
      if (typeof enabled !== 'boolean') throw Error('Expected boolean enabled state')
      if (disabled.has(name) === !enabled) return
      for (const j of members.get(instances[i].owner)!) {
        const part = instances[j].name
        solver.enable(j, enabled)
        if (enabled) disabled.delete(part)
        else disabled.add(part)
        invalidated.add(part)
      }
      energy?.boundary()
    },
    free() {
      if (freed) return
      freed = true
      solver.free()
    },
  }
}
export type PhysicsWorld = Awaited<ReturnType<typeof openPhysics>>

export const referenceShape = {
  freeSlider: freeSliderSchema.optional(),
  freeHinge: freeHingeSchema.optional(),
}
type ReferenceOptions = z.input<z.ZodObject<typeof referenceShape>>

function hingeReference(frame: Frame, watch: z.output<typeof freeHingeSchema>) {
  const input = prepare(frame)
  const joint = input?.joints?.find((j) => j.name === watch.joint)
  if (
    !input ||
    !joint ||
    joint.config.type !== 'hinge' ||
    !joint.config.motor ||
    !('velocity' in joint.config.motor)
  )
    throw Error('Expected velocity hinge ' + watch.joint)
  const { instances } = input
  const body = instances[joint.b]
  if (instances[joint.a].config.type !== 'fixed' || body.config.type !== 'dynamic')
    throw Error('Hinge reference requires a fixed A and dynamic B')
  // Use the authored axis directly. Reconstructing it from the solver frame
  // can introduce a transverse gravity moment on a vertical shaft.
  const worldAxis = new Vector3(...joint.config.axis)
    .normalize()
    .applyQuaternion(instances[joint.a].rotation)
  const assembly =
    watch.attachments && fixedAssembly(expandedPhysics(frame.scene)!, body.name, watch.joint)
  const base = instances[joint.a]
  const pivot = joint.anchorA.clone().applyQuaternion(base.rotation).add(base.position)
  const groups = colliderGroups(instances)
  const members = new Map<string, HingeMember>()
  let moment = 0
  for (const name of assembly?.names ?? [body.name]) {
    const indices = groups.get(name)!
    const index = indices.find((i) => instances[i].name === name)!
    const { rotation, position, config } = instances[index]
    if (config.type !== 'dynamic') throw Error('Expected dynamic hinge member ' + name)
    const { inertiaKgMm2, centerLocalMm } = fittedMass(instances, index, indices)
    const inverse = rotation.clone().invert()
    const axis = worldAxis.clone().applyQuaternion(inverse)
    const centerToPivot = pivot
      .clone()
      .sub(position)
      .applyQuaternion(inverse)
      .sub(new Vector3(...centerLocalMm))
    const tensor = new Matrix3().fromArray(inertiaKgMm2)
    moment +=
      axis.dot(axis.clone().applyMatrix3(tensor)) +
      config.mass * centerToPivot.clone().cross(axis).lengthSq()
    members.set(name, { mass: config.mass, rotation, centerToPivot })
  }
  const loads = watch.loads && hingeLoads(input, members, moment, worldAxis, pivot)
  return freeHinge(watch, input.dt, moment, joint.config.motor, loads, assembly)
}

export function motionReferences(frame: Frame, options: ReferenceOptions) {
  const slider =
    options.freeSlider &&
    freeSlider(expandedPhysics(frame.scene), freeSliderSchema.parse(options.freeSlider), frame.model)
  const hinge = options.freeHinge && hingeReference(frame, freeHingeSchema.parse(options.freeHinge))
  if (!slider && !hinge) return
  return {
    slider,
    hinge,
    onLoadCommand:
      slider?.onLoadCommand || hinge?.onLoadCommand
        ? (command: LoadCommand) => {
            slider?.onLoadCommand?.(command)
            hinge?.onLoadCommand?.(command)
          }
        : undefined,
    onMotorTarget(name: string, value: number) {
      slider?.onMotorTarget(name, value)
      hinge?.onMotorTarget(name, value)
    },
    onJointMotion(tick: number, before: JointReadings, after: JointReadings) {
      slider?.onJointMotion(tick, before, after)
      hinge?.onJointMotion(tick, before, after)
    },
    report() {
      return {
        ...(slider && { freeSlider: slider.report() }),
        ...(hinge && { freeHinge: hinge.report() }),
      }
    },
  }
}

export async function simulate(
  frame: Frame,
  steps: number,
  stride: number,
  options: ReferenceOptions & {
    ballistic?: z.input<typeof ballisticSchema>
    energy?: boolean
    profile?: boolean
    casts?: ShapeCast[]
    rays?: RayBatch
    observe?: string[]
    stop?: SimulationStop
    impact?: boolean
    impactLog?: ImpactLogOptions
    onJointSolve?: JointObserver
    onContact?: ContactSink
    fiberProbe?: FiberProbe
    carrierProbe?: CarrierProbe
    mechanicalProbe?: MechanicalProbe
  } = {},
) {
  if (!Number.isSafeInteger(steps) || steps < 0) throw Error('Expected nonnegative integer steps')
  if (!Number.isSafeInteger(stride) || stride < 1) throw Error('Expected positive integer stride')
  const start = options.profile ? performance.now() : 0
  const reference = motionReferences(frame, options)
  if (options.stop?.kind === 'walkPush')
    validateWalkPush(expandedPhysics(frame.scene)?.bodies, options.stop)
  const probe = options.mechanicalProbe
  const count = frame.scene.physics?.substeps ?? 1
  if (probe?.substep && probe.substep > count) throw Error('Mechanical substep exceeds scene substeps')
  const log = options.impactLog && impactLog(frame.scene, options.impactLog)
  const world: PhysicsWorld = await openPhysics(frame, {
    onImpact: log?.record,
    onJointSolve: options.onJointSolve,
    rayTransit: transitOptions(options.rays, options.stop),
    solverStop: options.stop?.kind === 'solver' ? options.stop : undefined,
    jointResiduals: options.stop?.kind === 'jointResidual' ? options.stop : options.profile,
    supportWatches: options.stop?.kind === 'support' ? [options.stop] : undefined,
    jointWatches: options.stop?.kind === 'joint' ? [options.stop] : undefined,
    onEnergy: probe
      ? (r) => {
          if (r.samples === (probe.tick - 1) * count + (probe.substep ?? count))
            probe.record(frame.scene, world, r)
        }
      : undefined,
    energy: options.energy || options.stop?.kind === 'energyGain',
    onContact: options.onContact,
    carrierProbe: options.carrierProbe,
    fiberProbe: options.fiberProbe,
    auditSprings: options.profile,
    auditImpacts: options.profile || options.stop?.kind === 'violation',
  })
  const profile = options.profile
    ? {
        setupMs: performance.now() - start,
        stepMs: 0,
        ticksWithContacts: 0,
        contactPairTicks: 0,
        peakPairs: 0,
      }
    : undefined
  try {
    const { stop } = options
    const ballistic = options.ballistic && watchBallistic(frame, world, options.ballistic)
    const fiberStop = isStrandStop(stop) ? monitorStrands(frame, world, stop) : undefined
    const verification = stop?.kind === 'violation' ? monitorViolations(world) : undefined
    if (options.impact && !world.supportsImpact)
      throw Error('Impact capture requires native physics without cloth')
    const pair =
      options.impact && stop?.kind === 'contact' && stop.phase === 'begin' ? stop.pair : undefined
    if (options.impact && !pair) throw Error('Impact capture requires a contact begin breakpoint')
    let impact: ReturnType<typeof world.step>
    const observe = observedNames(options.observe, stop)
    const monitor = monitorMotion(world, observe, stop?.kind === 'physics' ? stop : undefined)
    let breakpoint: SimulationHit | null = null
    const queryStop = monitorQueries(world, options, stop)
    const sensorStop = stop?.kind === 'sensor' ? monitorSensor(frame, world, stop) : undefined
    const contact =
      stop?.kind === 'contact' || stop?.kind === 'selfContact' ? monitorContact(frame, stop) : undefined
    monitor.inspect(0)
    const readRays = options.rays ? world.prepareRays(options.rays) : undefined
    const snapshot = (step: number, contacts = world.contacts()) => ({
      step,
      ...(options.energy || stop?.kind === 'energyGain' ? { energy: world.energy() } : {}),
      contacts,
      ...(world.hasVehicles ? { vehicles: world.vehicleState() } : {}),
      ...(world.hasCharacters ? { characters: world.characters() } : {}),
      ...(world.hasSensors ? { sensors: world.sensorState() } : {}),
      transforms: world.transforms(),
      ...(observe.length ? { motion: monitor.motion() } : {}),
      ...(options.casts ? world.castReport(options.casts) : {}),
      ...(readRays ? { hits: readRays() } : {}),
      ...(world.hasForces ? { appliedLoads: world.appliedLoads() } : {}),
      ...(world.hasStrands ? { strands: world.strandState() } : {}),
      ...(world.hasCloth ? { cloth: world.clothState() } : {}),
      ...(world.hasJoints ? { joints: world.jointState() } : {}),
      ...(world.hasSprings ? { springLoads: world.springLoads() } : {}),
    })
    const frames = [snapshot(0)]
    let previousJoints = frames[0].joints
    for (let step = 1; step <= steps; step++) {
      const before = profile ? performance.now() : 0
      impact = world.step(pair)
      if (profile) profile.stepMs += performance.now() - before
      if (reference) {
        const current = world.jointState()
        reference.onJointMotion(step, previousJoints!, current)
        previousJoints = current
      }
      ballistic?.inspect(step)
      if (observe.length) breakpoint = monitor.inspect(step) ?? null
      if (stop?.kind === 'energyGain') breakpoint = energyHit(stop, world)
      if (stop?.kind === 'walkPush') {
        const hit = world.walkPush(stop)
        if (hit) breakpoint = { kind: 'walkPush', tick: step, ...hit }
      }
      if (stop?.kind === 'support') {
        const hit = world.supportChange(0)
        if (hit) breakpoint = { kind: 'support', tick: step, ...hit }
      }
      if (stop?.kind === 'joint') {
        const hit = world.jointCrossing(0)
        if (hit) breakpoint = { kind: 'joint', tick: step, ...hit }
      }
      if (fiberStop) breakpoint = fiberStop(step)
      if (stop?.kind === 'rayTransit') breakpoint = world.rayTransit()
      if (queryStop) breakpoint = queryStop(step)
      if (sensorStop) breakpoint = sensorStop(step)
      if (verification) breakpoint = verification.inspect()
      if (stop?.kind === 'solver') breakpoint = world.solverHit()
      if (stop?.kind === 'jointResidual') breakpoint = world.jointResiduals!.hit()
      if (contact && stop?.kind === 'selfContact')
        breakpoint = contact(step, world.selfContact(stop.entity))
      const sample = step % stride === 0 || step === steps
      if (!profile && !sample && !breakpoint && stop?.kind !== 'contact') continue
      const contacts = world.contacts()
      if (contact && stop?.kind === 'contact') {
        const [a, b] = stop.pair
        const now = contacts.some(([x, y]) => (x === a && y === b) || (x === b && y === a))
        breakpoint = contact(step, now)
      }
      if (profile) {
        if (contacts.length) profile.ticksWithContacts++
        profile.contactPairTicks += contacts.length
        profile.peakPairs = Math.max(profile.peakPairs, contacts.length)
      }
      if (sample || breakpoint) frames.push(snapshot(step, contacts))
      if (breakpoint) break
    }
    return {
      backend: world.backend,
      dt: world.dt,
      frames,
      ...(observe.length ? { peaks: monitor.peaks } : {}),
      ...(stop ? { breakpoint } : {}),
      ...(stop?.kind === 'solver' ? { solverCounter: solverCounter(world, stop) } : {}),
      ...(world.jointResiduals ? { jointResiduals: world.jointResiduals.summary() } : {}),
      ...(verification ? { impactAudit: verification.summary() } : {}),
      ...reference?.report(),
      ...(ballistic && { ballistic: ballistic.report() }),
      ...(log ? { impactLog: log.result() } : {}),
      ...(pair
        ? {
            impact:
              breakpoint && impact
                ? {
                    seconds: impact.seconds,
                    fraction: impact.fraction,
                    normal: impact.normal,
                    points: impact.points,
                    overlapMm: impact.overlapMm,
                  }
                : null,
          }
        : {}),
      ...(profile
        ? {
            profile: {
              ...profile,
              ...(world.hasSprings ? { springs: world.springProfile() } : {}),
              ...(world.angularProfile ? { angular: world.angularProfile() } : {}),
              diagnostics: world.diagnostics() ?? null,
            },
          }
        : {}),
    }
  } finally {
    world.free()
  }
}
