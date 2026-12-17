import { plateSchema, plateLayout } from './plate.js'
import { auditGlbSupportRates, rateAuditOptions } from './support-rates.js'
import { motionSummary } from './motion-summary.js'
import { compareGlbMotion, comparisonShape } from './compare-motion.js'
import { smoothMotion, smoothMotionShape } from './smooth-motion.js'
import { fitExcursion, fitExcursionShape } from './fit-excursion.js'
import { routeLimb, routeLimbShape } from './characters/route-limb.js'
import { routeMotion, routeMotionShape } from './route-motion.js'
import { bindParts, bindPartsShape } from './bind-parts.js'
import { balanceExport, balanceExportShape } from './balance-export.js'
import { fitContacts, fitContactsShape } from './characters/fit-contacts.js'
import { auditGlbTrajectory, trajectoryShape } from './trajectory.js'
import { optimizeMotion, optimizeMotionShape } from './optimize-motion.js'
import { animateChains, chainMotionShape } from './chain-motion.js'
import { deliverProduct, deliveryShape } from './delivery.js'
import { groundAssembly, groundShape } from './ground.js'
import { auditSkin, skinAuditShape } from './characters/audit.js'
import { bindArm, reachArm } from './characters/reach.js'
import { armShape, buildArm } from './characters/index.js'
import { ballisticSchema } from './physics/ballistic.js'
import { jumpRoute, jumpRouteSchema } from './game/jump-route.js'
import { heightRead, readHeights } from './heightfield.js'
import {
  reviewJoints,
  reviewJointsShape,
  verifyJoints,
  verifyJointsShape,
} from './physics/joint-replay.js'
import { impactLogSchema } from './physics/impact-log.js'
import { vehicleBudget } from './physics/vehicle.js'
import { sensorBudget } from './physics/sensors.js'
import { reboundShape, calibrateRestitution } from './physics/restitution-calibration.js'
import { calibrationShape, calibrateImpact, calibrationEdit } from './physics/impact-calibration.js'
import {
  certificateSchema,
  contactCertificate,
  reviewImpact,
  reviewImpactShape,
} from './physics/certificate.js'
import { groom, groomRequest } from './groom.js'
import { growFibers, fiberShape } from './fibers.js'
import { simulationStop, observedNames, energyOption } from './physics/monitor.js'
import { joinSweeps, joinSweepsShape } from './join-sweeps.js'
import { readFile } from 'node:fs/promises'
import { balanceMotion, balanceMotionShape } from './balance-motion.js'
import { auditGlbSupport, playbackOptions, auditSupport, supportAuditShape } from './support-audit.js'
import { support, supportShape } from './support.js'
import { describeBoundaries } from './boundaries.js'
import { editableFusion, fuseParts, fusionShape } from './fusion.js'
import { auditGlbGaps, glbGapOptions, auditGaps, gapAuditShape } from './gap-audit.js'
import { surfaceGap, fitGap } from './surface-gap.js'
import { subdivide } from './subdivision.js'
import { compareRenders } from './render-review.js'
import { compareGame, gameComparison } from './game/compare.js'
import { actionTiming, timeAction } from './game/time-action.js'
import { navigationShape, navigateGame } from './game/navigate.js'
import { castsSchema } from './physics/shape-casts.js'
import { raysSchema, rayCount } from './physics/rays.js'
import { observeGame, observationShape, auditShape } from './game/observe.js'
import { recording } from './game/inputs.js'
import { freezeGame } from './game/capture.js'
import type { Scene } from './types.js'
import { jointRecording, jointRequest } from './physics/joint-packet.js'
import { traceShape, traceGame } from './game/trace.js'
import {
  freezeMotion,
  freezeSimulation,
  simulationScene,
  simulationTick,
  stillSimulation,
  simulationOverrides,
} from './motion.js'
import { captureShape } from './timeline.js'
import { glb, interchangeSchema } from './glb.js'
import {
  auditGlbMotion,
  playbackShape,
  auditGlbSelfContact,
  selfSweepOptions,
} from './playback-audit.js'
import { auditGlbVisibility, visibilityOptions } from './motion-visibility.js'
import { stageSampler } from './animation.js'
import { bakeSchema } from './glb-motion.js'
import {
  compareRevisions,
  copyRestorePaths,
  restorePaths,
  reviewEdit,
  revisionResponse,
  selectFields,
} from './revisions.js'
import { qualityShape, renderDimensions } from './tracer.js'
import { labShape, packageLab } from './surfaces/lab.js'
import { fleetShape, simulateFleet } from './drone/fleet.js'
import { validateFlight, validationShape } from './drone/validation.js'
import { flightShape, runShape, sweepShape, fly, sweep, packageDrone } from './drone/run.js'
import { searchShape, screenCuts } from './diamond/search.js'
import { diamondShape, diamondLab, stoneIor } from './diamond/lab.js'
import { expandedPhysics } from './game/prefabs.js'
import { readShot, aspectSchema, fitShot, focusCamera, sceneShot } from './shot.js'
import { lightingShape, optimizeLighting } from './lighting.js'
import { importOBJ } from './assets.js'
import { id } from './schema.js'
import { exportCad } from './cad.js'
import { aperture, sampleScene } from './animation.js'
import { ballisticTuning, tuneBallistic } from './physics/tune-ballistic.js'
import { sliderTuning, tuneSlider, hingeTuning, tuneHinge } from './physics/tune-drive.js'
import { refinePhysics, refinementWatches, refinementOptions } from './physics/refinement.js'
import { inspectMass, simulate, referenceShape, type solverSettings } from './physics.js'
import { inputSchema, playGame, packageGame } from './game.js'
import { movieShape, makeMovie } from './movie.js'
import { join } from 'node:path'
import { shots, folder, snapshot, renderIdPattern } from './gallery.js'
import { prepareNormals } from './mesh.js'
import { inventory, auditMesh } from './inspect.js'
import { productSchema } from './product.js'
import { compileGlb, exportProject } from './export.js'
import { patchSchema, sceneSchema } from './schema.js'
import { z } from 'zod'
import { compileFusion, evaluate, patch, describeGenerators } from './scene.js'
import { render, exposureStudy } from './render.js'
import { studyMeters } from './metering.js'
import type { Store } from './store.js'

const freeze = z
  .boolean()
  .optional()
  .describe('Bake both rigid bodies and keyframes into an editable still at time 0–60 seconds.')
const capture = z
  .boolean()
  .optional()
  .describe(
    'Return a revision-pinned request for sample, render, export, cad, support or surface_gap at the final tick.',
  )
const playback = {
  ...captureShape,
  time: z.number().min(0).optional(),
  freeze,
}
async function still(scene: Scene, a: z.output<z.ZodObject<typeof playback>>, defaultTime?: number) {
  if (a.simulation) {
    if (a.time !== undefined || a.freeze !== undefined || a.replay)
      throw Error('Simulation uses tick. Omit time, freeze and replay.')
    return freezeSimulation(scene, a.simulation)
  }
  if (a.replay) {
    if (a.time !== undefined || a.freeze !== undefined)
      throw Error('Replay uses tick. Omit time and freeze.')
    return freezeGame(scene, a.replay)
  }
  const time = a.time ?? defaultTime
  if (time === undefined) throw Error('Expected time or replay')
  return a.freeze ? freezeMotion(scene, time) : sampleScene(scene, time)
}
const revision = z.number().int().positive()
const renderRef = z.strictObject({ revision, renderId: z.string().regex(renderIdPattern) })
const write = {
  base: revision.describe('Current revision from inspect'),
  label: z.string().trim().min(1).max(120),
}
function command<S extends z.ZodRawShape, R>(
  description: string,
  shape: S,
  fn: (store: Store, args: z.output<z.ZodObject<S>>) => R,
) {
  const schema = z.strictObject(shape)
  return {
    description,
    schema,
    run: async (store: Store, args: unknown) => fn(store, schema.parse(args)),
  }
}
function motionRevision<T extends { changes: { animation: NonNullable<Scene['animation']> } | null }>(
  store: Store,
  base: number,
  label: string,
  preview: boolean,
  { changes, ...report }: T,
) {
  const committed = !preview && changes !== null
  const revision = committed ? store.edit(base, label, changes).revision : base
  return { revision, committed, ...report }
}
async function solverProposal<T extends { changes: { solver: z.input<typeof solverSettings> } | null }>(
  store: Store,
  revision: number | undefined,
  name: string,
  run: (scene: Scene) => Promise<T>,
) {
  const record = store.get(revision)
  const report = await run(record.scene)
  const edit = report.changes
    ? { base: record.revision, label: 'Tune ' + name, changes: report.changes }
    : null
  return { revision: record.revision, ...report, edit }
}
const summaryOnly = z
  .boolean()
  .default(false)
  .describe('Group errors by check and omit individual rows or trial history.')
const revisionPage = {
  base: revision.describe('Saved revision to compare from'),
  offset: z.int().nonnegative().default(0),
  limit: z.int().min(1).max(100).default(30),
}
const read = { revision: revision.optional() }
const variantRead = {
  ...read,
  changes: patchSchema.optional().describe('Temporary scene edits for this call only'),
}
function variant(scene: Scene, changes?: z.output<typeof patchSchema>) {
  return changes ? patch(scene, changes) : scene
}
const poseRead = { ...variantRead, ...playback }
type PoseRead = z.output<z.ZodObject<typeof poseRead>>
function hasPose(a: PoseRead) {
  return (
    a.time !== undefined ||
    a.freeze !== undefined ||
    a.replay !== undefined ||
    a.simulation !== undefined
  )
}
// Preserve authored transforms and live animation unless a sample was requested.
async function exportFrame(scene: Scene, a: PoseRead) {
  const source = variant(scene, a.changes)
  return evaluate(hasPose(a) ? await still(source, a) : source)
}
const revisionWrite = { ...write, select: selectFields }
const output = {
  interchange: interchangeSchema.optional(),
  motion: bakeSchema
    .optional()
    .describe(
      'Bake animation, simulation or sandbox replay through the captured tick. Zoom, aperture, focus, exposure and power remain static.',
    ),
  shot: z.boolean().optional(),
  product: productSchema.optional(),
  aspect: aspectSchema.optional(),
}
const playbackInput = {
  ...variantRead,
  ...captureShape,
  motion: bakeSchema,
  shot: output.shot,
  aspect: output.aspect,
  interchange: output.interchange,
}
async function bakeForAudit<T extends z.output<z.ZodObject<typeof playbackInput>>>(
  store: Store,
  { revision, changes, motion, shot, aspect, interchange, replay, simulation, ...checks }: T,
) {
  const record = store.get(revision)
  const frame = evaluate(variant(record.scene, changes))
  const bytes = await glb(frame, {
    interchange,
    motion,
    shot,
    aspect,
    replay,
    simulation,
  })
  return { revision: record.revision, bytes, checks, frame }
}
export const commands = {
  authoring_guide: command(
    'Get assembly conventions or a compact runnable example for animated assemblies with GLB export and shot verification.',
    { topic: z.enum(['assembly', 'motion']).default('assembly') },
    async (_, { topic }) => ({
      guide:
        topic === 'motion'
          ? (await readFile(new URL('../examples/motion-starter.ts', import.meta.url), 'utf8')).replace(
              '../src/sdk.js',
              './src/sdk.js',
            )
          : await readFile(new URL('../docs/COMPOSE.md', import.meta.url), 'utf8'),
    }),
  ),
  package_motion_lab: command(
    'Build offline cloth, water and wind simulations.',
    labShape,
    (_, options) => packageLab(options),
  ),
  drone_fleet: command(
    'Replay several virtual vehicles in one shared practice park with pair contact counts. Short recordings continue at neutral controls.',
    fleetShape,
    (_, options) => simulateFleet(options),
  ),
  drone_validate: command(
    'Compare virtual flight with a time-aligned local reference. Return per-channel errors, provenance and optional tolerance checks.',
    { ...read, ...validationShape },
    (store, { revision, ...options }) => validateFlight(store.get(revision), options),
  ),
  drone_simulate: command(
    'Simulate a virtual quadcopter at 120 Hz in SI units. Replay recorded axes or hover for ten seconds. Stride affects telemetry only.',
    { ...read, ...runShape },
    (store, { revision, ...options }) => fly(store.get(revision), options),
  ),
  drone_sweep: command(
    'Compare identical virtual flights in different weather. Native cases run in parallel and results preserve input order.',
    { ...read, ...sweepShape },
    (store, { revision, ...options }) => sweep(store.get(revision), options),
  ),
  package_drone: command(
    'Build a standalone offline WebAssembly flight trainer with an optional recording.',
    { ...read, ...flightShape },
    (store, { revision, ...options }) => packageDrone(store.get(revision), options),
  ),

  add_plate: command(
    'Check and add a rectangular or round plate with through holes, bolt circles or grids. All dimensions in mm. Reports the limiting hole and conservative web after bevel. Preview by default.',
    {
      ...write,
      name: id,
      material: id,
      position: z.tuple([z.number(), z.number(), z.number()]).default([0, 0, 0]),
      ...plateSchema.omit({ kind: true }).shape,
      preview: z.boolean().default(true),
    },
    (store, { base, label, name, material, position, preview, ...options }) => {
      const scene = store.get(base).scene
      if (scene.parts?.[name] || scene.shapes?.[name]) throw Error('Plate name already used: ' + name)
      const shape = { kind: 'plate' as const, ...options }
      const layout = plateLayout(shape)
      if (!layout.passed) return { ...layout, committed: false, revision: base }
      const { profile, ...report } = layout
      const part = {
        shape: 'procedural' as const,
        asset: name,
        material,
        position,
        dimensions: shape.size,
      }
      const candidate = patch(scene, { shapes: { [name]: shape }, parts: { [name]: part } })
      const { model } = evaluate(candidate)
      const { triangles, edges, degenerate } = auditMesh(model.meshes[model.objects[name].mesh])
      if (degenerate || edges.nonManifold || edges.boundary || edges.windingConflicts)
        throw Error('Plate must be a closed consistently wound mesh')
      const revision = preview ? base : store.commit(base, label, candidate).revision
      return { ...report, triangles, committed: !preview, revision }
    },
  ),
  compile_glb: command(
    'Evaluate inline scene JSON and write a single GLB without modifying the project or history.',
    { source: z.string().max(32000000).describe('Agentic3D scene JSON'), ...captureShape, ...output },
    (_, { source, ...options }) => compileGlb(evaluate(JSON.parse(source)), options),
  ),
  groom: command(
    'Attach a seeded, editable bundle of tapered strands along root-to-tip guide curves for hair, fur or brushes. Static geometry follows its parent.',
    { ...write, ...groomRequest },
    (store, { base, label, ...request }) => {
      const { changes, ...report } = groom(store.get(base).scene, request)
      const { revision } = store.edit(base, label, changes)
      return { revision, ...report }
    },
  ),
  grow_fibers: command(
    'Grow seeded tapered strands over a part in local mm. Bake an attached mesh for fur, grass or bristles.',
    { ...write, ...fiberShape },
    (store, a) => {
      const { base, label, ...request } = a
      const { changes, ...report } = growFibers(evaluate(store.get(base).scene), request)
      const { revision } = store.edit(base, label, changes)
      return { revision, name: a.name, count: a.count - (report.omitted ?? 0), ...report }
    },
  ),
  join_sweeps: command(
    'Join matching static circular tubes in path order into one continuous sweep, retaining material bands and object IDs.',
    { ...write, ...joinSweepsShape },
    (store, a) => {
      const changes = joinSweeps(evaluate(store.get(a.base).scene), a.parts, a.asset)
      const { revision } = store.edit(a.base, a.label, changes)
      return { revision, asset: a.asset, parts: a.parts }
    },
  ),
  character_arm: command(
    'Build an editable static arm from shoulder, elbow and wrist in world millimetres. Scale follows the upper arm.',
    { ...write, ...armShape },
    (store, { base, label, ...pose }) => {
      const { changes, ...report } = buildArm(store.get(base).scene, pose)
      const { revision } = store.edit(base, label, changes)
      return { revision, ...report }
    },
  ),
  bind_arm: command(
    'Bind a character_arm for animation. Key rigs.NAME.target and rigs.NAME.pole in mesh-local mm. Returns the bind pose.',
    { ...write, name: id },
    (store, { base, label, name }) => {
      const rig = bindArm(store.get(base).scene, name)
      const { revision } = store.edit(base, label, { rigs: { [name]: rig } })
      return { revision, rig }
    },
  ),
  character_reach: command(
    'Repose a character_arm by targeting a new wrist in world mm. Pole is a world point toward which the elbow bends. Preserves both bone lengths.',
    { ...write, name: id, target: armShape.wrist, pole: armShape.elbow },
    (store, { base, label, name, target, pole }) => {
      const { changes, ...report } = reachArm(store.get(base).scene, name, target, pole)
      const { revision } = store.edit(base, label, changes)
      return { revision, ...report }
    },
  ),
  fuse_parts: command(
    'Fuse closed static parts and optionally subtract retained solids. Sampling may lose small features.',
    {
      ...write,
      ...fusionShape,
      editable: z
        .boolean()
        .default(false)
        .describe('Store source placements and settings as a reusable fusion asset'),
    },
    (store, a) => {
      const { base, label, editable, ...request } = a
      const build = editable ? editableFusion : fuseParts
      const { changes, ...report } = build(evaluate(store.get(base).scene), request)
      const { revision } = store.edit(base, label, changes)
      return { revision, ...report }
    },
  ),
  bake_fusion: command(
    'Replace a fusion recipe with an indexed mesh for vertex editing. Preserve its placements.',
    { ...write, name: id },
    (store, { base, label, name }) => {
      const mesh = compileFusion(store.get(base).scene, name)
      const { revision } = store.edit(base, label, {
        fusions: { [name]: null },
        assets: { [name]: mesh },
      })
      return { revision, name, triangles: mesh.indices.length / 3 }
    },
  ),
  import_obj: command(
    'Import inline OBJ mesh text as a reusable named asset.',
    { ...write, name: id, text: z.string().min(1).max(8000000) },
    (store, a) => {
      const asset = importOBJ(a.text)
      const result = store.edit(a.base, a.label, { assets: { [a.name]: asset } })
      return { revision: result.revision, name: a.name, triangles: asset.indices.length / 3 }
    },
  ),
  cad: command(
    'Export millimetre STEP or binary STL. Optional material selects a subset.',
    { ...poseRead, format: z.enum(['step', 'stl']), material: id.optional() },
    async (store, a) => {
      const r = store.get(a.revision)
      return exportCad(await exportFrame(r.scene, a), r.revision, a.format, a.material)
    },
  ),
  diamond_search: command(
    'Screen a parameter grid by estimated face-up upper exit fraction. Pass returned cuts to diamond_lab for visual review.',
    { ...read, ...searchShape },
    (store, { revision, ...options }) => {
      const entry = store.get(revision)
      return { revision: entry.revision, ...screenCuts(options, stoneIor(entry.scene)) }
    },
  ),
  diamond_lab: command(
    'Compare loose cuts or round eternity-band stones under rotating lights. Returns optical estimates, scene files and an offline report without editing history.',
    { ...read, ...diamondShape },
    (store, { revision, ...options }) => diamondLab(store.get(revision), options),
  ),
  focus_camera: command(
    'Focus a native camera on named objects at a sampled pose. Returns a temporary camera patch and maximum blur diameter in pixels across the selected geometry.',
    {
      ...poseRead,
      subjects: z.array(z.string().min(1)).min(1).max(256),
      aperture,
      height: z.int().min(1).max(4096).default(800),
    },
    async (store, { subjects, aperture, height, ...pose }) => {
      const record = store.get(pose.revision)
      const frame = await exportFrame(record.scene, pose)
      return { revision: record.revision, ...focusCamera(frame, subjects, aperture, height) }
    },
  ),
  exposure_study: command(
    'Compare up to eight exposure meters on one native trace. Returns gallery shots in input order and exposure patches. Use [{},{"objects":"auto"}] for full model and automatic subject.',
    {
      ...poseRead,
      ...qualityShape,
      width: renderDimensions.width.default(800),
      height: renderDimensions.height.default(600),
      samples: renderDimensions.samples.default(16),
      meters: studyMeters,
    },
    async (store, { revision, changes, time, freeze, simulation, replay, meters, ...options }) => {
      const record = store.get(revision)
      const scene = await still(variant(record.scene, changes), { time, freeze, simulation, replay }, 0)
      return exposureStudy(evaluate(scene), record.revision, options, meters)
    },
  ),
  optimize_lighting: command(
    'Compare temporary lighting edits. Set verify to select the winner at final render quality.',
    {
      ...read,
      ...lightingShape,
      winnerOnly: z
        .boolean()
        .optional()
        .describe(
          'Return only the recommended edit, render and measurements. All trials remain in the gallery.',
        ),
    },
    async (store, { revision, winnerOnly, ...options }) => {
      const r = store.get(revision)
      const result = await optimizeLighting(r.scene, r.revision, options)
      if (!winnerOnly) return result
      const { candidates, settings, verification, ...winner } = result
      return { ...winner, previews: candidates.length, verified: verification?.candidates.length ?? 0 }
    },
  ),
  sample: command(
    'Sample animation in seconds or freeze an editable simulation or sandbox replay at an exact tick.',
    poseRead,
    (store, a) => still(variant(store.get(a.revision).scene, a.changes), a),
  ),
  movie: command(
    'Render animation, physics or a sandbox input replay to MP4.',
    { ...variantRead, ...movieShape },
    (store, { revision, changes, ...options }) => {
      const r = store.get(revision)
      return makeMovie(variant(r.scene, changes), r.revision, options)
    },
  ),
  calibrate_restitution: command(
    'Compare constant and linear restitution fits on independent normal impacts with the native solver. Returns an optional scene curve without changing history.',
    reboundShape,
    (_, input) => calibrateRestitution(input),
  ),
  review_joints: command(
    'Check pose or between-solve motion limits on saved native joint observations without running the scene. Export a separate replayable certificate and review manifest.',
    reviewJointsShape,
    (_, input) => reviewJoints(input),
  ),
  verify_joints: command(
    'Replay a pinned native joint certificate from simulate or trace_game using its saved scene and inputs. Require identical observations and optionally verify equations with Lean.',
    verifyJointsShape,
    (_, input) => verifyJoints(input),
  ),
  review_impact: command(
    'Check new formulas against saved rigid contacts or a fiber impulse. Export a separate certificate and review manifest without resimulating or editing history.',
    reviewImpactShape,
    (_, input) => reviewImpact(input),
  ),
  calibrate_impact: command(
    'Fit pair restitution and friction for a solid sphere hitting a fixed plane. Score held-out velocities and spin with the native impulse solver. Leaves scene history unchanged.',
    {
      ...calibrationShape,
      target: z
        .strictObject({ revision, sphere: id, support: id })
        .optional()
        .describe(
          'Optionally propose an edit for a native dynamic sphere and fixed box. Sets both bodies to the pair values, affecting their other contacts.',
        ),
    },
    (store, { target, ...input }) => {
      const report = calibrateImpact(input)
      const edit = target
        ? calibrationEdit(
            store.get(target.revision).scene,
            target.revision,
            target.sphere,
            target.support,
            report,
          )
        : null
      return { ...report, edit }
    },
  ),
  tune_ballistic: command(
    'Check free flight and rebounds against independent trajectories. Propose the fewest configured substeps that pass all tolerances without saving. Game rules do not run.',
    { ...read, ...ballisticTuning.shape },
    (store, { revision, ...request }) =>
      solverProposal(store, revision, 'trajectory settings', (scene) => tuneBallistic(scene, request)),
  ),
  tune_slider: command(
    'Select solver settings against temporary masses, scheduled free slider motion and replay outcomes. Returns a proposed patch without saving.',
    { ...read, ...sliderTuning.shape },
    (store, { revision, ...request }) =>
      solverProposal(store, revision, 'slider ' + request.freeSlider.joint, (scene) =>
        tuneSlider(scene, request),
      ),
  ),
  tune_hinge: command(
    'Select solver settings against temporary masses, scheduled hinge motion, fixed attachment errors and replay outcomes. Returns a proposed patch without saving.',
    { ...read, ...hingeTuning.shape },
    (store, { revision, ...request }) =>
      solverProposal(store, revision, 'hinge ' + request.freeHinge.joint, (scene) =>
        tuneHinge(scene, request),
      ),
  ),
  refine_physics: command(
    'Compare rigid motion, walking support, joint crossings, fibers, cloth and contact timing at 1, 2, 4 and 8 substeps per tick. Peak differences measure timestep sensitivity.',
    {
      ...variantRead,
      ...simulationOverrides,
      steps: simulationTick.min(1),
      jointWatches: refinementWatches.optional(),
      ...refinementOptions.shape,
    },
    async (store, a) => {
      const record = store.get(a.revision)
      return {
        revision: record.revision,
        ...(await refinePhysics(
          evaluate(simulationScene(variant(record.scene, a.changes), a)),
          a.steps,
          a.jointWatches,
          { walk: a.walk, supportWatches: a.supportWatches, ballistic: a.ballistic },
        )),
      }
    },
  ),
  simulate: command(
    'Simulate rigid bodies and Rapier cloth. Report contacts, trigger events, cloth displacement, rigid ray and shape hits, spring loads and motion peaks. Stop at contacts, cast changes or thresholds.',
    {
      ...variantRead,
      ...simulationOverrides,
      certificate: certificateSchema.optional(),
      jointCertificate: jointRequest.optional(),
      ...referenceShape,
      ballistic: ballisticSchema.optional(),
      impactLog: impactLogSchema.optional(),
      capture: z
        .union([z.boolean(), z.literal('impact')])
        .optional()
        .describe(
          'Return a pinned request at tick end (true) or the native substep contact estimate (impact with contact begin stop).',
        ),
      casts: castsSchema.optional(),
      rays: raysSchema.optional(),
      stop: simulationStop.optional(),
      energy: energyOption,
      observe: z
        .array(id)
        .min(1)
        .max(64)
        .optional()
        .describe(
          'Dynamic bodies and walking characters to sample for center, orientation, velocity and angular velocity',
        ),
      profile: z
        .boolean()
        .optional()
        .describe(
          'Measure setup, stepping and contact totals over every tick, including unsampled ticks.',
        ),
      steps: simulationTick,
      stride: z.int().positive().default(10),
    },
    async (store, a) => {
      const record = store.get(a.revision)
      const scene = simulationScene(variant(record.scene, a.changes), a)
      const frame = evaluate(scene)
      const config = expandedPhysics(frame.scene)
      const perFrame =
        vehicleBudget(config?.bodies) +
        sensorBudget(config) +
        Object.keys(config?.bodies ?? {}).length +
        Object.keys(config?.springs ?? {}).length +
        Object.keys(config?.joints ?? {}).length +
        Object.keys(config?.cloth ?? {}).length +
        new Set([
          ...(config?.forces?.map((f) => f.target) ?? []),
          ...Object.keys(config?.medium?.dragAreaMm2 ?? {}),
        ]).size +
        observedNames(a.observe, a.stop).length +
        (a.casts?.length ?? 0) +
        rayCount(a.rays)
      if ((Math.ceil(a.steps / a.stride) + 1) * perFrame > 20000)
        throw Error('Too many poses, increase stride')
      const certificate = a.certificate && contactCertificate(a.certificate, a.steps)
      const joints = a.jointCertificate && jointRecording(frame, a.jointCertificate)
      const result = await simulate(frame, a.steps, a.stride, {
        ...certificate?.probes,
        onJointSolve: joints?.observer,
        energy: a.energy,
        profile: a.profile,
        casts: a.casts,
        rays: a.rays,
        observe: a.observe,
        stop: a.stop,
        impact: a.capture === 'impact',
        impactLog: a.impactLog,
        freeSlider: a.freeSlider,
        freeHinge: a.freeHinge,
        ballistic: a.ballistic,
      })
      const simulation =
        a.capture && (a.capture === true || result.impact)
          ? stillSimulation.parse({
              tick: result.frames.at(-1)!.step,
              ...(result.impact && a.stop?.kind === 'contact' ? { impactPair: a.stop.pair } : {}),
              backend: scene.physics!.backend,
              ...(a.medium !== undefined ? { medium: a.medium } : {}),
              ...(a.forces ? { forces: a.forces } : {}),
              ...(a.impulses ? { impulses: a.impulses } : {}),
            })
          : undefined
      return {
        ...result,
        ...(joints
          ? { jointCertificate: await joints.write(record.revision, result.frames.at(-1)!.step) }
          : {}),
        ...(certificate ? { certificate: await certificate.write(record.revision, scene) } : {}),
        ...(simulation
          ? {
              capture: {
                revision: record.revision,
                ...(a.changes && { changes: a.changes }),
                simulation,
              },
            }
          : {}),
      }
    },
  ),
  audit_game: command(
    'Check sandbox replay visibility and optional WebGL draw and triangle limits in local Chrome. Return visibility summaries, a timeline, and a screenshot at the first failure or last sample.',
    { ...read, ...auditShape },
    (store, { revision, ...options }) => observeGame(store.get(revision), options),
  ),
  observe_game: command(
    'Capture the sandbox WebGL camera at an exact replay tick in local Chrome. Return WebGL draw and triangle counts, a PNG, object mask, pixel bounds, visibility fractions and blockers. Changes are temporary.',
    { ...read, ...observationShape },
    (store, { revision, ...options }) => observeGame(store.get(revision), options),
  ),
  compare_game: command(
    'Replay one sandbox recording twice. Find the first differing game event, rule decision, score, status or watched pose and measure peak drift.',
    { ...variantRead, ...gameComparison.shape },
    async (store, { revision, changes, ...args }) => {
      const r = store.get(revision)
      return { revision: r.revision, ...(await compareGame(evaluate(variant(r.scene, changes)), args)) }
    },
  ),
  time_action: command(
    'Search a sandbox recording for action press ticks that win or fire a rule. Find the widest shared window across payloads, backends and substeps and return its midpoint replay.',
    { ...variantRead, ...actionTiming.shape },
    async (store, { revision, changes, ...args }) => {
      const r = store.get(revision)
      return {
        revision: r.revision,
        ...(changes && { changes }),
        ...(await timeAction(evaluate(variant(r.scene, changes)), args)),
      }
    },
  ),
  jump_route: command(
    'Walk toward XY waypoints and search action ticks to cross gaps or low obstacles. Reports observed landings, trials and a replay.',
    { ...variantRead, ...jumpRouteSchema.shape },
    async (store, { revision, changes, ...args }) => {
      const r = store.get(revision)
      return { revision: r.revision, ...(await jumpRoute(evaluate(variant(r.scene, changes)), args)) }
    },
  ),
  navigate_game: command(
    'Plan and drive a spherical player or walker on a flat floor, or route a walker around steep terrain cells. Set timing to {} to search for safe pauses at moving gates. Returns measured status and replayable inputs.',
    { ...variantRead, ...navigationShape },
    async (store, a) => {
      const r = store.get(a.revision)
      return { revision: r.revision, ...(await navigateGame(evaluate(variant(r.scene, a.changes)), a)) }
    },
  ),
  trace_game: command(
    'Debug a sandbox replay with rules, trigger events, ray and shape hits, poses, peak speeds and loads. Stop at events, cast changes or physical thresholds.',
    { ...variantRead, ...traceShape, jointCertificate: jointRequest.optional(), capture },
    async (store, a) => {
      const r = store.get(a.revision)
      const frame = evaluate(variant(r.scene, a.changes))
      const joints = a.jointCertificate && jointRecording(frame, a.jointCertificate, a.inputs)
      const trace = await traceGame(frame, a, joints?.observer)
      return {
        revision: r.revision,
        ...trace,
        ...(joints
          ? { jointCertificate: await joints.write(r.revision, trace.samples.at(-1)!.tick) }
          : {}),
        ...(a.capture
          ? {
              capture: {
                revision: r.revision,
                ...(a.changes && { changes: a.changes }),
                replay: { inputs: a.inputs, tick: trace.samples.at(-1)!.tick },
              },
            }
          : {}),
      }
    },
  ),
  play: command(
    'Replay fixed ticks from spawn. Sandbox returns body transforms, hidden entities and the latest 128 events.',
    { ...variantRead, inputs: inputSchema },
    (store, a) => playGame(evaluate(variant(store.get(a.revision).scene, a.changes)), a.inputs),
  ),
  package_game: command(
    'Build a standalone offline HTML game. Optionally include a sandbox recording to watch or take over.',
    { ...variantRead, replay: recording.optional() },
    (store, a) => {
      const r = store.get(a.revision)
      return packageGame(evaluate(variant(r.scene, a.changes)), r.revision, a.replay)
    },
  ),
  compare_renders: command(
    'Compare equal-sized saved PNGs by revision and renderId. Return RGB errors, changed bounds and an offline blind review with wipe and difference modes.',
    { first: renderRef, second: renderRef, tolerance: z.int().min(0).max(255).default(0) },
    (store, { first, second, tolerance }) => {
      store.get(first.revision)
      store.get(second.revision)
      return compareRenders(store, first, second, tolerance)
    },
  ),
  renders: command(
    'List completed renders with paths, exposure metrics and optional exact scene snapshots.',
    { revision: revision.optional(), includeScene: z.boolean().default(false) },
    async (store, args) => {
      const { revision } = store.get(args.revision)
      return (await shots(revision, store)).map(({ scene, ...s }) => ({
        ...s,
        scene: args.includeScene ? scene : undefined,
        png: join(folder, s.id, 'render.png'),
      }))
    },
  ),
  audit_meshes: command(
    'Check indexed asset edges and supplied normals against face winding without editing. Triangle indices are zero based.',
    {
      ...read,
      asset: id.optional(),
      planRepairs: z
        .boolean()
        .optional()
        .describe(
          'Return verified recomputeNormals changes for this page, leaving ambiguous topology for review.',
        ),
      evaluated: z
        .boolean()
        .optional()
        .describe(
          'Inspect the subdivided surface instead of the source asset. Omit planRepairs in this mode.',
        ),
      boundaries: z
        .boolean()
        .optional()
        .describe(
          'Trace open loops and report a vertex ID for each of the first 64. Use source mesh IDs for capBoundaries.',
        ),
      changes: patchSchema
        .pick({ assets: true, capBoundaries: true, subdivision: true, recomputeNormals: true })
        .optional(),
      offset: z.int().nonnegative().default(0),
      limit: z.int().min(1).max(64).default(16),
    },
    (store, { revision, asset, offset, limit, changes, planRepairs, evaluated, boundaries }) => {
      const record = store.get(revision)
      if (evaluated && planRepairs) throw Error('Normal repair plans require source assets')
      const scene = variant(record.scene, changes)
      const assets = scene.assets ?? {}
      if (asset && !Object.hasOwn(assets, asset)) throw Error('Unknown mesh asset ' + asset)
      const names = asset ? [asset] : Object.keys(assets).sort()
      const meshes = names.slice(offset, offset + limit).map((name) => {
        const settings = evaluated && scene.subdivision?.[name]
        const mesh = settings ? subdivide(assets[name], settings) : assets[name]
        return {
          name,
          ...auditMesh(mesh),
          ...(boundaries ? { boundaries: describeBoundaries(mesh) } : {}),
        }
      })
      return {
        revision: record.revision,
        total: names.length,
        ...(planRepairs ? { normalPlan: prepareNormals(assets, meshes).normalPlan } : {}),
        meshes,
      }
    },
  ),
  mass_properties: command(
    'Inspect fitted dynamic bodies before simulation. Returns total and per-part kg, local and world centers in mm, and the inertia tensor about the center in root axes (kg mm², column-major).',
    { ...variantRead, bodies: z.array(id).min(1).max(64) },
    (store, a) => {
      const record = store.get(a.revision)
      const scene = variant(record.scene, a.changes)
      return { revision: record.revision, bodies: inspectMass(evaluate(scene), a.bodies) }
    },
  ),
  bind_parts: command(
    'Attach authored parts to a parent or detach them with null. Preserve rest poses and check vertex drift before returning an edit. Existing child transform tracks must be removed first.',
    { ...read, ...bindPartsShape },
    (store, { revision, ...input }) => {
      const record = store.get(revision)
      return { revision: record.revision, ...bindParts(evaluate(record.scene), input) }
    },
  ),
  fit_contacts: command(
    'Fit contact poses and swings from surface anchors or repair repeated holds while checking existing swings. Verify skin and exported motion before returning changes.',
    { ...read, ...fitContactsShape },
    async (store, { revision, ...input }) => {
      const record = store.get(revision)
      return { revision: record.revision, ...(await fitContacts(evaluate(record.scene), input)) }
    },
  ),
  route_limb: command(
    'Steer a two-link limb around obstacles with a world pin. Check sampled skin and clearance, pin drift and continuous GLB gaps before returning edits.',
    { ...read, ...routeLimbShape },
    async (store, { revision, ...input }) => {
      const record = store.get(revision)
      return { revision: record.revision, ...(await routeLimb(evaluate(record.scene), input)) }
    },
  ),
  route_motion: command(
    'Preview a bounded detour for a linearly translating assembly around moving obstacles. Return changes only after checking source poses and continuous GLB clearance.',
    { ...read, ...routeMotionShape },
    async (store, { revision, ...input }) => {
      const record = store.get(revision)
      return { revision: record.revision, ...(await routeMotion(evaluate(record.scene), input)) }
    },
  ),
  balance_export: command(
    'Verify GLB playback at every requested support rate. Optionally fit root keys or retry longer durations. Return changes only for a passing delivery.',
    { ...read, ...balanceExportShape },
    async (store, { revision, ...input }) => {
      const record = store.get(revision)
      return { revision: record.revision, ...(await balanceExport(record.scene, input)) }
    },
  ),
  balance_motion: command(
    'Preview a constant or per-key XY correction to an animated root carrying all loads over planted supports. Recheck sampled support and return edit changes only on success.',
    { ...read, ...balanceMotionShape },
    async (store, a) => {
      const record = store.get(a.revision)
      return { revision: record.revision, ...(await balanceMotion(record.scene, a)) }
    },
  ),
  audit_support: command(
    'Check support margins over motion or replay. Use equilibrium for prescribed acceleration or inertial to estimate reactions from sampled motion. Enable inertial.checkFriction for Lean evidence.',
    { ...variantRead, ...supportAuditShape },
    async (store, a) => {
      const record = store.get(a.revision)
      const scene = variant(record.scene, a.changes)
      return { revision: record.revision, ...(await auditSupport(scene, a)) }
    },
  ),
  audit_skin: command(
    'Measure local volume change, folds and optional triangle self-contact over animation times in seconds. Compare optional blend widths in mm without committing.',
    { ...variantRead, ...skinAuditShape },
    async (store, a) => {
      const record = store.get(a.revision)
      return {
        revision: record.revision,
        ...(await auditSkin(evaluate(variant(record.scene, a.changes)), a)),
      }
    },
  ),
  smooth_motion: command(
    'Smooth evenly keyed part tracks through their original poses. Require exported geometry, clearance or support checks. Preview by default.',
    { ...write, ...smoothMotionShape, preview: z.boolean().default(true) },
    async (store, { base, label, preview, ...input }) => {
      return motionRevision(
        store,
        base,
        label,
        preview,
        await smoothMotion(store.get(base).scene, input),
      )
    },
  ),
  fit_excursion: command(
    'Match the world travel of a rigid point to a fraction of a reference movement. Use solve for linked limbs and smooth for higher-rate playback through the authored poses. Check the GLB and optionally commit a passing edit.',
    { ...write, ...fitExcursionShape, summaryOnly, preview: z.boolean().default(true) },
    async (store, { base, label, preview, summaryOnly, ...input }) => {
      const fit = await fitExcursion(store.get(base).scene, input)
      return motionRevision(store, base, label, preview, summaryOnly ? { ...fit, trials: [] } : fit)
    },
  ),
  animate_chains: command(
    'Bake rigid two-link chains from animated endpoints and check GLB playback. Preview by default. Set preview false to commit only a passing animation.',
    { ...write, ...chainMotionShape, preview: z.boolean().default(true) },
    async (store, { base, label, preview, ...args }) => {
      const { changes, ...report } = await animateChains(store.get(base).scene, args)
      const committed = !preview && report.passed
      const revision = committed ? store.edit(base, label, changes).revision : base
      return { revision, committed, ...report }
    },
  ),
  audit_trajectory: command(
    'Compare source vertices to the rigid or morph-animated GLB at regular intervals and authored key times. Report sampled peak error and first failure. Check world pins across delivered intervals and recheck the source at each reported violation. Set kinematics to compare sampled velocity and acceleration.',
    {
      ...playbackInput,
      ...trajectoryShape,
    },
    async (store, args) => {
      const { revision, frame, bytes, checks } = await bakeForAudit(store, args)
      const { motion, replay, simulation } = args
      return {
        revision,
        ...(await auditGlbTrajectory(frame, bytes, {
          ...checks,
          duration: motion.duration,
          replay,
          simulation,
        })),
      }
    },
  ),
  optimize_motion: command(
    'Find the smallest passing GLB among candidate bake rates. Check trajectories, surface gaps, rigid geometry or multi-rate support. Returns reproducible export options and hashes without saving.',
    { ...variantRead, ...optimizeMotionShape },
    async (store, { revision, changes, ...input }) => {
      const record = store.get(revision)
      return {
        revision: record.revision,
        ...(await optimizeMotion(evaluate(variant(record.scene, changes)), input)),
      }
    },
  ),
  audit_glb_self_contact: command(
    'Check selected animated GLB surfaces for collapse or nonadjacent triangle contact over every morph interval. Unresolved intervals fail.',
    { ...playbackInput, ...selfSweepOptions.shape },
    async (store, args) => {
      const { revision, bytes, checks } = await bakeForAudit(store, args)
      return { revision, ...(await auditGlbSelfContact(bytes, checks)) }
    },
  ),
  audit_glb_gaps: command(
    'Measure unsigned surface distances on GLB playback. Set continuous to check between samples and reject unresolved intervals. Use a positive minimum to reject contacts and crossings.',
    { ...playbackInput, ...glbGapOptions.shape },
    async (store, args) => {
      const { revision, bytes, checks } = await bakeForAudit(store, args)
      return { revision, ...(await auditGlbGaps(bytes, checks)) }
    },
  ),
  audit_support_rates: command(
    'Check GLB support over several observation rates. Returns the earliest failure and lowest margin. Set summaryOnly false for all requested rates.',
    { ...playbackInput, ...rateAuditOptions.shape },
    async (store, args) => {
      const { revision, bytes, checks } = await bakeForAudit(store, args)
      return { revision, ...(await auditGlbSupportRates(bytes, checks)) }
    },
  ),
  audit_glb_support: command(
    'Replay rigid or morph-animated GLB supports and estimate reactions with explicit masses. Rotational inertia requires rigid loads. Compare different bake and observation rates.',
    { ...playbackInput, ...playbackOptions.shape },
    async (store, args) => {
      const { revision, bytes, checks } = await bakeForAudit(store, args)
      return { revision, ...(await auditGlbSupport(bytes, checks)) }
    },
  ),
  audit_motion_visibility: command(
    'Replay baked geometry against orthographic cameras. Rank shots by gesture visibility and identify blockers. Defaults to the authored camera path.',
    { ...playbackInput, ...visibilityOptions.shape },
    async (store, args) => {
      const { revision, bytes, checks, frame } = await bakeForAudit(store, args)
      const sample = stageSampler(frame.scene)
      return {
        revision,
        ...(await auditGlbVisibility(bytes, checks, undefined, (t) => sample(t).camera)),
      }
    },
  ),
  compare_motion: command(
    'Compare rigid world poses or scaled displacement in two revision exports. Optional changes apply only to the delivery.',
    {
      ...variantRead,
      referenceRevision: revision,
      referenceMotion: bakeSchema,
      motion: bakeSchema,
      ...comparisonShape,
      summaryOnly,
    },
    async (
      store,
      { referenceRevision, referenceMotion, motion, revision, changes, summaryOnly, ...checks },
    ) => {
      const source = store.get(referenceRevision)
      const record = store.get(revision)
      const before = await glb(evaluate(source.scene), { motion: referenceMotion, shot: false })
      const after = await glb(evaluate(variant(record.scene, changes)), { motion, shot: false })
      const report = await compareGlbMotion(before, after, checks)
      return {
        referenceRevision,
        revision: record.revision,
        ...report,
        ...(summaryOnly && { results: [], summary: motionSummary(report) }),
      }
    },
  ),
  audit_motion: command(
    'Bake and replay a GLB in memory. Check rigid link endpoints, timed contacts, waypoints, vertex travel, projected lengths and loop closure between exported keys. Returns the GLB digest and errors in mm.',
    { ...playbackInput, ...playbackShape, summaryOnly },
    async (store, { summaryOnly, ...args }) => {
      const { revision, bytes, checks } = await bakeForAudit(store, args)
      const report = await auditGlbMotion(bytes, checks)
      return { revision, ...report, ...(summaryOnly && { results: [], summary: motionSummary(report) }) }
    },
  ),
  audit_gaps: command(
    'Test named mesh pairs against inclusive unsigned distance limits in mm at specified motion times or replay ticks. Zero includes intersections.',
    { ...variantRead, ...gapAuditShape },
    async (store, a) => {
      const record = store.get(a.revision)
      const scene = variant(record.scene, a.changes)
      return { revision: record.revision, ...(await auditGaps(scene, a)) }
    },
  ),
  ground_assembly: command(
    'Place static parts and instances together on one horizontal floor. Defaults to all roots except the floor. Preview leaves history unchanged. Reports lowest points in world mm.',
    { ...write, ...groundShape, preview: z.boolean().default(false) },
    (store, { base, label, preview, ...args }) => {
      const { frame, report } = groundAssembly(evaluate(store.get(base).scene), args)
      if (!preview && report.deltaZ === 0 && store.get().revision !== base)
        throw Error('Revision conflict. Inspect the latest revision before editing.')
      const applied = !preview && report.deltaZ !== 0
      const revision = applied ? store.commit(base, label, frame.scene).revision : base
      return { revision, applied, ...report }
    },
  ),
  support: command(
    'Measure signed clearance and convex support footprint on a horizontal plane. Positive load margin lies inside. Optionally propose verified seating edits for independent static parts.',
    { ...poseRead, ...supportShape },
    async (store, a) => {
      const record = store.get(a.revision)
      const scene = variant(record.scene, a.changes)
      if (a.seat && (a.freeze || a.replay || a.simulation || scene.animation || scene.physics))
        throw Error('Seating requires a static scene')
      const frame = evaluate(await still(scene, a, 0))
      return {
        revision: record.revision,
        units: 'mm',
        planeZ: a.planeZ,
        tolerance: a.tolerance,
        ...support(frame, a, record.scene, a.changes),
      }
    },
  ),
  surface_gap: command(
    'Measure unsigned distance between two rendered mesh surfaces in mm. Zero can indicate contact or intersection. Optionally propose a verified edit moving the first static part closer.',
    {
      ...read,
      ...playback,
      first: id,
      second: id,
      changes: patchSchema.optional(),
      targetGap: z.number().nonnegative().optional(),
    },
    async (store, a) => {
      const record = store.get(a.revision)
      const scene = variant(record.scene, a.changes)
      if (
        a.targetGap !== undefined &&
        (a.freeze || a.replay || a.simulation || scene.animation || scene.physics)
      )
        throw Error('Fit requires a static scene')
      const frame = evaluate(await still(scene, a, 0))
      const gap = surfaceGap(frame.model, a.first, a.second)
      return {
        revision: record.revision,
        units: 'mm',
        ...gap,
        ...(a.targetGap === undefined
          ? {}
          : { fit: fitGap(frame, gap, a.targetGap, record.scene, a.changes) }),
      }
    },
  ),
  objects: command(
    'Inspect instances, world transforms and bounding boxes in millimetres.',
    {
      revision: revision.optional(),
      material: z.string().optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (store, args) => {
      const record = store.get(args.revision)
      return {
        revision: record.revision,
        ...inventory(evaluate(record.scene).model, args.offset, args.limit, args.material),
      }
    },
  ),
  import_shot: command(
    'Preview a GLB shot or current rig. Fill reframes the model and scales panel power. Pass commit to save.',
    {
      glb: z.string().max(32000000).base64().optional(),
      aspect: aspectSchema.optional(),
      fill: z.number().min(0.01).max(1).optional(),
      commit: z.strictObject(write).optional(),
    },
    (store, { glb, commit, fill, aspect }) => {
      const { scene, revision: source } = store.get(commit?.base)
      const original = glb === undefined ? sceneShot(scene) : readShot(Buffer.from(glb, 'base64'))
      original.aspect = aspect ?? original.aspect
      const shot = fill ? fitShot(original, evaluate(scene).model, fill) : original
      if (!commit) return { shot, source }
      const { base, label } = commit
      const { camera, lights, environment, exposure } = shot
      const { revision } = store.commit(base, label, { ...scene, camera, lights, environment, exposure })
      return { shot, revision }
    },
  ),
  deliver_product: command(
    'Render a static design and save editable JSON, product GLB and a replay request without committing. Defaults to 1024 square, 64 samples, filmic. A named grounding floor is automatically excluded unless you specify a selection.',
    { ...variantRead, ...deliveryShape },
    async (store, { revision, changes, ...options }) => {
      const record = store.get(revision)
      const scene = variant(record.scene, changes)
      return deliverProduct(scene, record.revision, options, changes)
    },
  ),
  export: command(
    'Save editable JSON and GLB with camera, approximate spotlights and exact shot metadata.',
    {
      ...poseRead,
      ...output,
      renderId: z
        .string()
        .min(1)
        .optional()
        .describe('Use a saved render snapshot and its aspect ratio'),
    },
    async (store, args) => {
      const record = store.get(args.revision)
      if (args.renderId && (hasPose(args) || args.changes))
        throw Error('A saved render already specifies the scene. Omit changes and playback.')
      if (args.motion && (args.time !== undefined || args.freeze !== undefined))
        throw Error('Choose a single pose or motion export.')
      const saved = await snapshot(store, record, args.renderId)
      const frame = args.motion
        ? evaluate(variant(saved.scene, args.changes))
        : await exportFrame(saved.scene, args)
      return exportProject(frame, record.revision, {
        ...(args.motion && { replay: args.replay, simulation: args.simulation }),
        shot: args.shot,
        product: args.product,
        interchange: args.interchange,
        motion: args.motion,
        aspect: args.aspect ?? saved.aspect,
        renderId: args.renderId,
      })
    },
  ),
  height_region: command(
    'Read a rectangle of samples from a named heightfield shape, including grid dimensions. Coordinates start at column and row zero.',
    { ...variantRead, ...heightRead },
    (store, { revision, changes, name, x, y, width, height }) => {
      const record = store.get(revision)
      const scene = changes ? evaluate(variant(record.scene, changes)).scene : record.scene
      return { revision: record.revision, ...readHeights(scene, { name, x, y, width, height }) }
    },
  ),
  inspect: command(
    'Read a portable scene, its revision and instance counts.',
    { ...read, select: selectFields },
    (store, args) => {
      const record = store.get(args.revision)
      const { model } = evaluate(record.scene)
      const instances = Object.values(model.objects)
      return {
        ...revisionResponse(record, args.select),
        objects: instances.length,
        triangles: instances.reduce((n, o) => n + model.meshes[o.mesh].indices.length / 3, 0),
      }
    },
  ),
  generators: command('List available procedural generators and parameter limits.', {}, () =>
    describeGenerators(),
  ),
  diff: command(
    'Compare two saved revisions by field. Omit revision for the latest. Large values return byte counts and SHA-256.',
    { ...revisionPage, ...read },
    (store, a) => compareRevisions(store, a.base, a.revision, a),
  ),
  review_edit: command(
    'Check a patch authored at base against the latest revision without writing. If canApply, review the changes and use the returned revision as edit base.',
    { ...revisionPage, changes: patchSchema },
    (store, a) => reviewEdit(store, a.base, a.changes, a),
  ),
  history: command(
    'List recent scene revisions, newest first.',
    { limit: z.number().int().min(1).max(500).default(30) },
    (store, args) => store.history(args.limit),
  ),
  edit: command(
    'Commit a partial scene change atomically. Named materials and lights merge field by field.',
    { ...revisionWrite, changes: patchSchema },
    (store, a) => revisionResponse(store.edit(a.base, a.label, a.changes), a.select),
  ),
  replace: command(
    'Load a complete scene as a new revision.',
    { ...revisionWrite, scene: sceneSchema },
    (store, a) => revisionResponse(store.commit(a.base, a.label, a.scene), a.select),
  ),
  restore: command(
    'Restore a revision as a new revision. Optionally specify only or keep, never both. Paths must be disjoint JSON Pointers. Dependencies are not copied automatically.',
    {
      ...revisionWrite,
      revision,
      only: restorePaths.describe('Copy these paths from revision into base.'),
      keep: restorePaths.describe('Copy these paths from base into revision.'),
    },
    (store, a) => {
      if (a.only && a.keep) throw Error('Specify only or keep, never both')
      const saved = store.get(a.revision).scene
      let scene = saved
      if (a.only) scene = copyRestorePaths(saved, store.get(a.base).scene, a.only)
      if (a.keep) scene = copyRestorePaths(store.get(a.base).scene, saved, a.keep)
      return revisionResponse(store.commit(a.base, a.label, scene), a.select)
    },
  ),
  render: command(
    'Render native PNG and report whole-image exposure metrics. Optional changes are temporary.',
    {
      ...qualityShape,
      normalPolicy: z
        .enum(['preserve', 'check', 'repair'])
        .default('preserve')
        .describe(
          'Check supplied asset normals and return a verified patch. Repair also applies it to the temporary render only.',
        ),
      label: z.string().trim().min(1).max(64).default('Studio render'),
      revision: revision.optional(),
      changes: patchSchema.optional(),
      width: renderDimensions.width.default(800),
      height: renderDimensions.height.default(600),
      samples: renderDimensions.samples.default(16),
      ...playback,
    },
    async (store, a) => {
      const record = store.get(a.revision)
      const scene = variant(record.scene, a.changes)
      const snapshot = await still(scene, a, 0)
      // Subdivision generates normals from the refined surface. Splitting the
      // control cage for shading would change its connectivity.
      const prepared =
        a.normalPolicy === 'preserve'
          ? undefined
          : prepareNormals(
              Object.fromEntries(
                Object.entries(snapshot.assets ?? {}).filter(([id]) => !snapshot.subdivision?.[id]),
              ),
            )
      const preview =
        a.normalPolicy === 'repair' && prepared && snapshot.assets
          ? { ...snapshot, assets: { ...snapshot.assets, ...prepared.repaired } }
          : snapshot
      const result = await render(evaluate(preview), record.revision, a)
      return { ...result, ...(prepared ? { normalPlan: prepared.normalPlan } : {}) }
    },
  ),
}
export function execute(store: Store, name: string, input: unknown) {
  if (!Object.hasOwn(commands, name)) throw Error('Unknown command ' + name)
  return commands[name as keyof typeof commands].run(store, input)
}
