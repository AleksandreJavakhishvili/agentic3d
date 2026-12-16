export { plateLayout } from './plate.js'
// auditGlbSupportRates(bytes,{...support,rates:{fromHz:24,toHz:120}}) checks all integer rates.
// Use the same rates in fitExcursionGlb or optimizeMotion to reject failing deliveries.
export { auditGlbSupportRates } from './support-rates.js'
// With inertial support, timeScales:[1.125,1.25] permits slower retries after a support failure.
// fit.summary.rangesMm.reference and .window give {x,y,z} peak-to-peak travel.
// retryWithoutFade:true allows a failed displacement comparison to retry with fade:0.
// Print fit.summary for concise JSON evidence of travel, geometry errors by kind,
// bend minima, comparison errors by mode, sample counts and support at each rate.
export { motionSummary } from './motion-summary.js'
// fitExcursionGlb(scene, {...settings, referenceGlb: originalBytes, compare: {checks}})
// returns accepted bytes and audit directly. Omit referenceGlb to bake the original scene.
// compareGlbMotion(before, after, {checks:[{objects:['body'],start:1,gain:0.65}]})
// checks original keys. Pass the same settings as fitExcursion's compare option.
// Use geometry.bends to constrain joint direction during fitting.
export { compareGlbMotion } from './compare-motion.js'
// fitExcursion(scene, {object, controls: ['parts.root.position'], reference: {start:0,end:1},
//   window: {start:1,end:2}, ratio, fade:0, motion:{fps}, smooth:true, solve, geometry, support})
// scales a second gesture and checks the exported GLB. Use solve: [{parts:[root,link,joint,link2,end],
// bend:[0,-1,0]}] to keep limbs joined. smooth:true preserves source knots outside the edit
// and inserts cubic samples at a higher fps multiple. For support use rates:[...] instead of hz.
// If passed, export glb(evaluate({...scene,...fit.changes}),fit.options).
export { smoothMotion } from './smooth-motion.js'
export { fitExcursion, fitExcursionGlb } from './fit-excursion.js'
export { routeLimb } from './characters/route-limb.js'
export { routeMotion } from './route-motion.js'
export { auditGlbGaps } from './gap-audit.js'
export { bindParts } from './bind-parts.js'
export { playbackTime, sourceTime } from './animation-clock.js'
export { balanceExport, retimeAnimation } from './balance-export.js'
export { fitContacts } from './characters/fit-contacts.js'
export { auditGlbTrajectory } from './trajectory.js'
export { optimizeMotion } from './optimize-motion.js'
export { auditGlbSupport } from './support-audit.js'
export { fitBalance } from './balance-motion.js'
export { animateChains } from './chain-motion.js'
export { selfContactSampler } from './self-contact.js'
export { groundAssembly, type GroundOptions } from './ground.js'
export { groom, groomGeometry } from './groom.js'
export * from './characters/index.js'
export {
  lattice,
  latticePanel,
  type LatticeNode,
  type LatticeLink,
  type LatticeSpec,
} from './physics/lattice.js'
export { attachVehicleArt, staticSag, type VehicleArtOptions } from './vehicle-art.js'
export {
  crushZone,
  crushBody,
  type CrushZone,
  type ImpactMotion,
  type ImpactContact,
  type ImpactVelocity,
  type ImpactRegion,
  type RegionHit,
} from './physics/crush.js'
export type { SupportWatch, SupportHit } from './physics/support.js'
export type { SolverStop, SolverHit } from './physics/monitor.js'
export type { JointResidualStop, JointResidualHit } from './physics/joint-residual.js'
import type { z } from 'zod'
import { commands, execute } from './commands.js'
import { Store } from './store.js'
export type { Frame, Model, Scene, Geometry } from './types.js'
export { editableFusion, fuseParts } from './fusion.js'
export {
  verifySupportFriction,
  supportFrictionSource,
  type SupportObservation,
} from './support-certificate.js'
export { inspectMass } from './physics.js'
export { evaluate } from './scene.js'
export { sceneSchema, patchSchema } from './schema.js'
export { importOBJ } from './assets.js'

type Registry = typeof commands
export type Command = keyof Registry
export type Input<K extends Command> = z.input<Registry[K]['schema']>
type Response<K extends Command> = Awaited<ReturnType<Registry[K]['run']>>
export type Result<K extends Command, A = {}> = K extends 'inspect' | 'edit' | 'restore' | 'replace'
  ? A extends { select: string[] }
    ? Extract<Response<K>, { fields: unknown }>
    : 'select' extends keyof A
      ? Response<K>
      : Extract<Response<K>, { scene: unknown }>
  : K extends 'optimize_lighting'
    ? A extends { winnerOnly: true }
      ? Extract<Response<K>, { previews: number }>
      : A extends { winnerOnly?: false }
        ? Extract<Response<K>, { candidates: unknown }>
        : 'winnerOnly' extends keyof A
          ? Response<K>
          : Extract<Response<K>, { candidates: unknown }>
    : Response<K>

/** Opens the same workspace as the CLI, MCP server and viewer. */
export function openStudio() {
  const store = new Store()
  let closed = false
  return {
    async call<K extends Command, A extends Input<K> = Input<K>>(
      name: K,
      input: Input<K> & A,
    ): Promise<Result<K, A>> {
      if (closed) throw Error('Studio is closed')
      // Dynamic lookup loses the correlation between a command key and its return type.
      return (await execute(store, name, input)) as Result<K, A>
    },
    close() {
      if (!closed) store.close()
      closed = true
    },
  }
}
export { auditGlbVisibility } from './motion-visibility.js'
export { auditGlbMotion, auditGlbSelfContact } from './playback-audit.js'
export { glb } from './glb.js'
export { readShot, fitShot, focusCamera, sceneShot } from './shot.js'
export { createRecorder, type Recording } from './game/inputs.js'
export { compareGame } from './game/compare.js'
export { jumpRoute } from './game/jump-route.js'
export { timeAction } from './game/time-action.js'
export { createSession } from './game/session.js'
export type { PathQuery } from './physics/path.js'
export type { VehicleInput, WheelState } from './physics/vehicle.js'
export type { WalkInput, WalkState } from './physics/walk.js'
export type { WalkPush, WalkPushQuery } from './physics/walk-push.js'
export type { SensorEvent } from './physics/sensors.js'
export type { ShapeCast, ShapeHit, MissCheck, CastOrder } from './physics/shape-casts.js'
export type { RayTransit, TransitOptions, TransitWatch } from './physics/ray-transit.js'
export type { RayHit, RayQuery, RayBatch } from './physics/rays.js'
export type { JointThreshold, Crossing as JointCrossing } from './physics/joint-crossing.js'
export type { JointSolve } from './physics/joint-audit.js'
export type { EnergyReading, MotorImpulse } from './physics/energy.js'
export { jointSource, verifyJointSolves } from './physics/joint-certificate.js'
export { diagnoseImpact } from './physics/certificate.js'
export type { ImpactEvent, ImpactSink } from './physics/impact-log.js'
export { openPhysics } from './physics.js'
export { cutSchema, cutGeometry } from './diamond/cuts.js'
export { analyzeCut } from './diamond/analysis.js'
export { droneSchema } from './drone/scenario.js'
export { createSession as createDroneSession } from './drone/session.js'
export { createHoverEpisode } from './drone/episode.js'
export { motionFrames, simulationFrames, freezeMotion, freezeSimulation } from './motion.js'
export { gameFrames, freezeGame } from './game/capture.js'
export { compose } from './compose.js'

export { traceMetered, traceExposureStudy } from './metering.js'

export { describeInput } from './discovery.js'
export { growFibers } from './fibers.js'
export { tuneSlider, tuneHinge } from './physics/tune-drive.js'
export { refinePhysics } from './physics/refinement.js'

export { tuneBallistic } from './physics/tune-ballistic.js'
export type { ProductOptions } from './product.js'
export { productReview } from './product-review.js'
