import { fixedBatch } from '../physics/rigid-runtime.js'
import { rigSampler } from '../animation.js'
import { rigMotion } from '../characters/skin.js'
import { validateWalkPush, type WalkPushQuery, type WalkPush } from '../physics/walk-push.js'
import type { LoadCommand } from '../physics/push.js'
import type { SupportWatch, SupportHit } from '../physics/support.js'
import type { TransitOptions, TransitWatch, RayTransit } from '../physics/ray-transit.js'
import type { SolverStop } from '../physics/monitor.js'
import type { JointResidualStop } from '../physics/joint-residual.js'
import type { Crossing, JointThreshold, JointReadings } from '../physics/joint-crossing.js'
import type { JointObserver } from '../physics/joint-audit.js'
import { matchesImpact, type ImpactSink, type ImpactEvent } from '../physics/impact-log.js'
import { wheelVisuals } from '../physics/vehicle.js'
import { fiberMotion } from '../fibers.js'
import { applyCloth } from '../physics/cloth.js'
import { deforms } from '../clip.js'
import { createFollower } from './follow.js'
import { inputTicks, type Input } from './inputs.js'
import { openPhysics } from '../physics.js'
import { validateSandbox, type GameEvent, type ProbeResult, type RuleDecision } from './rules.js'
import type { Frame } from '../types.js'
import { poseSampler } from '../animated-pose.js'
import { Vector3, Matrix4 } from 'three'

const pairKey = (a: string, b: string) => (a < b ? a + ':' + b : b + ':' + a)
type Observer = {
  auditImpacts?: boolean
  rayTransit?: TransitOptions
  solverStop?: SolverStop
  jointResiduals?: JointResidualStop
  onJointSolve?: JointObserver
  pushStop?: WalkPushQuery
  supportStop?: SupportWatch
  jointStop?: JointThreshold
  onLoadCommand?(command: LoadCommand): void
  onMotorTarget?(joint: string, target: number): void
  onJointMotion?(tick: number, before: JointReadings, after: JointReadings): void
  onImpact?: ImpactSink
  energy?: boolean
  event(event: GameEvent): void
  rule(
    tick: number,
    index: number,
    decision: RuleDecision,
    impact?: ImpactEvent,
    crossing?: Crossing,
    probe?: ProbeResult,
    transit?: RayTransit,
    support?: SupportHit,
    push?: WalkPush,
  ): void
}
export function visibleObjects(
  frame: Frame,
  state: { hidden: string[]; transforms: Record<string, number[]> },
) {
  const objects: Frame['model']['objects'] = {}
  const hidden = new Set(state.hidden)
  for (const [id, obj] of Object.entries(frame.model.objects)) {
    if (!hidden.has(id)) objects[id] = { ...obj, matrix: state.transforms[id] ?? obj.matrix.slice() }
  }
  return objects
}

export async function createSession(frame: Frame, observer?: Observer) {
  const { game, bodies, springs, layout, beams } = validateSandbox(frame)
  if (observer?.pushStop) validateWalkPush(bodies, observer.pushStop)
  const wheelParents = wheelVisuals(bodies)
  const ids = new Set([...Object.keys(bodies), ...wheelParents.keys()])
  const compile = poseSampler(frame.scene, ids, layout)
  const connectors = Object.values(springs ?? {}).filter((s) => s.visual)
  const visuals = new Set(connectors.map((s) => s.visual))
  const children = new Map(wheelParents)
  const animated: { id: string; pose: ReturnType<typeof compile>; size: Vector3 }[] = []
  for (const [id, part] of Object.entries(layout.parts)) {
    if (ids.has(id) || visuals.has(id)) continue
    const pose = compile(id)
    if (pose.root) children.set(id, pose.root)
    if (pose.root || pose.driven) animated.push({ id, pose, size: new Vector3(...part.dimensions) })
  }
  const skin = rigMotion(frame),
    rig = rigSampler(frame.scene)
  const deform = fiberMotion(frame)
  const movingSurfaces = Object.keys(frame.model.objects).filter((name) => deforms(frame.scene, name))
  // Match each manifold as it arrives. Keep only the first match per
  // rule, even when a collider rebounds several times within a tick.
  const impactRules = new Map<string, number[]>()
  // Reserve slot zero for the debugger when it requests a joint stop.
  const supportWatches: SupportWatch[] = observer?.supportStop ? [observer.supportStop] : []
  const jointWatches: JointThreshold[] = observer?.jointStop ? [observer.jointStop] : []
  const watchIndex: number[] = []
  const rayWatches: TransitWatch[] = []
  for (const [index, { on }] of game.rules.entries()) {
    if (on.type === 'rayTransit') {
      watchIndex[index] = rayWatches.length
      rayWatches.push(beams.get(index)!)
    }
    if (on.type === 'support') {
      watchIndex[index] = supportWatches.length
      supportWatches.push(on)
    }
    if (on.type === 'joint') {
      watchIndex[index] = jointWatches.length
      jointWatches.push(on)
    }
    if (on.type !== 'impact') continue
    const key = pairKey(on.entity, on.other)
    const indices = impactRules.get(key) ?? []
    indices.push(index)
    impactRules.set(key, indices)
  }
  const hits = new Map<number, ImpactEvent>()
  function acceptImpact(event: ImpactEvent) {
    for (const index of impactRules.get(pairKey(...event.pair)) ?? []) {
      const { on } = game.rules[index]
      if (!hits.has(index) && on.type === 'impact' && matchesImpact(event, on)) hits.set(index, event)
    }
    observer?.onImpact?.(event)
  }
  const world = await openPhysics(frame, {
    auditImpacts: observer?.auditImpacts,
    rayTransit: observer?.rayTransit,
    rayWatches,
    solverStop: observer?.solverStop,
    jointResiduals: observer?.jointResiduals,
    onJointSolve: observer?.onJointSolve,
    supportWatches,
    jointWatches,
    onImpact: impactRules.size ? acceptImpact : observer?.onImpact,
    energy: observer?.energy,
  })
  const probes = game.rules.map(({ probe }) =>
    probe?.kind === 'ray'
      ? world.prepareRays([probe.query])
      : probe
        ? world.prepareShapes([probe.query])
        : undefined,
  )
  function transforms() {
    const matrices = world.transforms()
    const roots = new Map<string, Matrix4>()
    for (const { id, pose, size } of animated) {
      const local = pose.at(ticks * dt).clone()
      if (pose.root) {
        let parent = roots.get(pose.root)
        if (!parent) {
          const body = new Matrix4().fromArray(matrices[pose.root])
          parent = new Matrix4().extractRotation(body).copyPosition(body)
          roots.set(pose.root, parent)
        }
        local.premultiply(parent)
      }
      matrices[id] = local.scale(size).toArray()
    }
    return matrices
  }
  const { dt } = world
  let closed = false,
    pressed = false,
    ticks = 0,
    score = 0
  let status: 'playing' | 'won' | 'lost' = 'playing'
  let poses = transforms()
  const hidden = new Set<string>(),
    inside = new Set<string>(),
    spent = new Set<number>()
  const player = bodies[game.player]
  const vehicle = player.type === 'dynamic' && player.vehicle
  const walking = player.type === 'kinematic' && player.walk
  const components = Object.entries(game.entities)
  const velocities = new Map<string, Vector3>()
  function clearVelocity(id: string) {
    if (!game.entities[id]?.controller) return
    const body = bodies[id]
    if (body.type === 'dynamic') velocities.set(id, new Vector3(...body.velocity))
  }
  for (const [id, c] of components) if (c.controller) clearVelocity(id)
  const controllers = [...velocities.keys()]
  const directional = controllers.length
    ? fixedBatch('controller_v1', 3 + controllers.length * 5)
    : undefined
  controllers.forEach((id, index) => {
    const body = bodies[id]
    const { speed, response } = game.entities[id].controller!
    if (body.type === 'dynamic') directional!.packet.set([speed, response, body.mass], 3 + index * 5)
  })
  const overrides = new Map<string, string[]>()
  const events: GameEvent[] = []
  let touching = new Set<string>()
  const point = (id: string, matrices = poses) =>
    new Vector3().fromArray(matrices[id] ?? frame.model.objects[id].matrix, 12)
  const tracked = game.follow?.entity ?? game.player
  const follow = game.follow && createFollower(frame.scene, game.follow, dt)
  follow?.advance(point(tracked), true)
  function emit(type: GameEvent['type'], entity: string, other?: string) {
    events.push({ type, entity, tick: ticks, ...(other ? { other } : {}) })
    if (observer) observer.event({ ...events[events.length - 1] })
    if (events.length > 128) events.shift()
  }
  function step(input: Input) {
    if (closed) throw Error('Session closed')
    if (status !== 'playing') return
    if (![input.x, input.y].every((v) => Number.isFinite(v) && Math.abs(v) <= 1))
      throw Error('Invalid input axis')
    ticks++
    let snap = false
    const action = !!input.action && !pressed
    pressed = !!input.action
    if (directional) {
      const p = directional.packet
      p[0] = dt
      p[1] = input.x
      p[2] = input.y
      for (const [i, id] of controllers.entries()) {
        const v = velocities.get(id)!
        p[6 + i * 5] = v.x
        p[7 + i * 5] = v.y
      }
      if (directional.run() !== 0) throw Error('Invalid directional controller')
      const result = directional.packet
      for (const [i, id] of controllers.entries())
        if (!hidden.has(id)) world.impulse(id, [result[6 + i * 5], result[7 + i * 5], 0])
    }
    if (vehicle && !hidden.has(game.player))
      world.driveVehicle(game.player, { throttle: input.y, steer: input.x, brake: input.action ? 1 : 0 })
    if (walking && !hidden.has(game.player))
      world.moveCharacter(game.player, { x: input.x, y: input.y, jump: action })
    hits.clear()
    const start = observer?.onJointMotion ? world.jointState() : undefined
    const hiddenAtStep = beams.size ? removedObjects() : undefined
    world.step()
    if (start) observer?.onJointMotion?.(ticks, start, world.jointState())
    const previous = poses
    poses = transforms()
    for (const [id, v] of velocities)
      v.set((poses[id][12] - previous[id][12]) / dt, (poses[id][13] - previous[id][13]) / dt, 0)
    const entered = new Set<string>(),
      exited = new Set<string>()
    function boundary(type: 'enter' | 'exit', id: string, actor: string) {
      const set = type === 'enter' ? entered : exited
      set.add(id)
      set.add(pairKey(id, actor))
      emit(type, id, actor)
    }
    if (world.hasSensors)
      for (const { sensor, other, phase } of world.sensorState()!.events)
        boundary(phase === 'begin' ? 'enter' : 'exit', sensor, other)
    for (const [id, { sensor }] of components) {
      if (!sensor) continue
      const actor = sensor.watch ?? game.player
      const visible = !hidden.has(id) && !hidden.has(actor)
      const end = point(actor).sub(point(id))
      const hit = visible && end.lengthSq() <= sensor.radius ** 2
      // Detect a complete transit even when both endpoints lie outside a small sensor.
      if (visible && !hit && !inside.has(id)) {
        const start = point(actor, previous).sub(point(id, previous))
        const delta = end.clone().sub(start)
        const t = -start.dot(delta) / delta.lengthSq()
        if (t > 0 && t < 1 && start.addScaledVector(delta, t).lengthSq() <= sensor.radius ** 2) {
          boundary('enter', id, actor)
          boundary('exit', id, actor)
        }
      }
      if (hit && !inside.has(id)) {
        inside.add(id)
        boundary('enter', id, actor)
      }
      if (!hit && inside.delete(id)) {
        boundary('exit', id, actor)
      }
    }
    const began = new Set<string>(),
      contacts = new Set<string>()
    for (const [a, b] of world.contacts()) {
      const pair = pairKey(a, b)
      contacts.add(pair)
      if (!touching.has(pair)) {
        began.add(pair)
        emit('contact', a, b)
      }
    }
    touching = contacts
    if (action) emit('action', game.player)
    for (const [
      index,
      { on, actions, once, minScore, probe, touching: required },
    ] of game.rules.entries()) {
      let push: WalkPush | undefined
      let support: SupportHit | undefined
      let crossing: Crossing | undefined
      let transit: RayTransit | null = null
      switch (on.type) {
        case 'rayTransit':
          if ('part' in on.query && hiddenAtStep?.includes(on.query.part)) continue
          transit = world.rayCrossing(watchIndex[index])
          if (!transit) continue
          break
        case 'strandSolid':
          if (!world.strandSolid(on.entity, on.body)) continue
          break
        case 'walkPush':
          push = world.walkPush(on)
          if (!push) continue
          break
        case 'support':
          support = world.supportChange(watchIndex[index])
          if (!support) continue
          break
        case 'joint':
          crossing = world.jointCrossing(watchIndex[index])
          if (!crossing) continue
          break
        case 'timer':
          if (ticks % on.ticks !== 0) continue
          break
        case 'action':
          if (!action) continue
          break
        case 'impact':
          if (!hits.has(index)) continue
          break
        case 'contact':
          if (!began.has(pairKey(on.entity, on.other))) continue
          break
        case 'enter':
        case 'exit': {
          const boundaries = on.type === 'enter' ? entered : exited
          if (!boundaries.has(on.other ? pairKey(on.entity, on.other) : on.entity)) continue
          break
        }
      }
      let decision: RuleDecision = spent.has(index)
        ? 'once'
        : minScore !== undefined && score < minScore
          ? 'minScore'
          : required && !contacts.has(pairKey(...required))
            ? 'touching'
            : 'fired'
      // Query after earlier actions, so a door opened in this tick immediately
      // stops blocking later rules. A disabled source cannot establish clearance.
      let result: ProbeResult | undefined
      if (decision === 'fired' && probe) {
        if (probe.query.from && hidden.has(probe.query.from)) {
          result = { status: 'disabled' }
          decision = 'probe'
        } else {
          const [hit] = probes[index]!()
          result = hit ? { status: 'hit', hit } : { status: 'clear' }
          if (result.status !== probe.expect || (probe.target && hit?.body !== probe.target))
            decision = 'probe'
        }
      }
      observer?.rule(
        ticks,
        index,
        decision,
        hits.get(index),
        crossing,
        result,
        transit ?? undefined,
        support,
        push,
      )
      if (decision !== 'fired') continue
      if (once) spent.add(index)
      const source = 'entity' in on ? on.entity : (transit?.hit.body ?? game.player)
      if (on.type === 'timer') emit('timer', source)
      for (const a of actions) {
        switch (a.type) {
          case 'score':
            score += a.amount
            emit('score', source)
            break
          case 'finish':
            status = a.status
            break
          case 'reset':
            world.reset(a.target)
            if (a.target === (children.get(tracked) ?? tracked)) snap = true
            clearVelocity(a.target)
            poses = transforms()
            emit('reset', a.target)
            break
          case 'motor':
            world.setMotorTarget(a.joint, a.target)
            observer?.onMotorTarget?.(a.joint, a.target)
            emit('motor', a.joint)
            break
          case 'force':
            if (!hidden.has(a.target)) {
              const { type, ...request } = a
              world.force(request)
              observer?.onLoadCommand?.(a)
              emit(type, a.target)
            }
            break
          case 'impulse':
            if (!hidden.has(a.target)) {
              world.impulse(a.target, a.vector, a.at)
              observer?.onLoadCommand?.(a)
              emit('impulse', a.target)
            }
            break
          case 'collisions':
            world.setCollisions(a.target, a.collidesWith)
            if (a.collidesWith) overrides.set(a.target, a.collidesWith)
            else overrides.delete(a.target)
            emit('collisions', a.target)
            break
          case 'enable':
            hiddenCache = renderCache = undefined
            if (a.value) hidden.delete(a.target)
            else hidden.add(a.target)
            if (Object.hasOwn(bodies, a.target)) world.enable(a.target, a.value)
            emit(a.value ? 'enabled' : 'disabled', a.target)
            break
        }
        if (status !== 'playing') break
      }
      if (status !== 'playing') break
    }
    follow?.advance(point(tracked), snap)
    if (status === 'playing' && score >= game.goal) status = 'won'
    if (status !== 'playing') emit(status, game.player)
  }
  let hiddenCache: readonly string[] | undefined
  let renderCache: readonly string[] | undefined
  function hiddenObjects(): readonly string[] {
    if (!game.invisibleMeshes?.length) return removedObjects()
    if (!hiddenCache || !renderCache)
      renderCache = Object.freeze([...new Set([...removedObjects(), ...game.invisibleMeshes])])
    return renderCache
  }
  function removedObjects(): readonly string[] {
    if (hiddenCache) return hiddenCache
    const invisible = new Set(hidden)
    for (const [id, root] of children) if (invisible.has(root)) invisible.add(id)
    for (const [name, layer] of Object.entries(frame.scene.fibers ?? {}))
      if (invisible.has(layer.source)) invisible.add(name)
    for (const { a, b, visual } of connectors)
      if (visual && (hidden.has(a) || hidden.has(b))) invisible.add(visual)
    hiddenCache = Object.freeze([...invisible])
    return hiddenCache
  }
  function outcome() {
    return { ticks, status, score }
  }
  function snapshot() {
    return {
      ...outcome(),
      ...(world.hasVehicles ? { vehicles: world.vehicleState() } : {}),
      ...(world.hasCharacters ? { characters: world.characters() } : {}),
      ...(world.hasSensors ? { sensors: world.sensorState() } : {}),
      ...(world.hasJoints ? { joints: world.jointState() } : {}),
      ...(world.hasStrands ? { strands: world.strandState() } : {}),
      ...(world.hasCloth ? { cloth: world.clothState() } : {}),
      ...(world.hasForces ? { appliedLoads: world.appliedLoads() } : {}),
      ...(follow ? { camera: follow.camera(ticks * dt) } : {}),
      ...(overrides.size ? { collisionOverrides: structuredClone(Object.fromEntries(overrides)) } : {}),
      transforms: structuredClone(poses),
      hidden: [...hiddenObjects()],
      events: events.map((e) => ({ ...e })),
    }
  }
  // Keep vertex buffers out of ordinary replay and agent responses.
  function visualSnapshot() {
    const state = snapshot()
    if (!movingSurfaces.length) return { ...state, positions: undefined }
    const objects = visibleObjects(frame, state)
    const posed = {
      scene: { ...frame.scene, ...rig(ticks * dt) },
      model: { objects, meshes: frame.model.meshes },
    }
    if (world.hasCloth) applyCloth(posed, world.clothPositions)
    skin(posed)
    deform(posed, world.strandGeometry)
    const positions: Record<string, number[]> = {}
    for (const id of movingSurfaces) {
      if (objects[id]) positions[id] = posed.model.meshes[objects[id].mesh].positions
    }
    return { ...state, positions }
  }
  return {
    dt,
    backend: world.backend,
    motion: world.motion,
    energy: world.energy,
    diagnostics: world.diagnostics,
    rayTransit: world.rayTransit,
    solverHit: world.solverHit,
    jointResiduals: world.jointResiduals,
    firstViolation: world.firstViolation,
    sensorState: world.sensorState,
    pushStop: () => (observer?.pushStop ? world.walkPush(observer.pushStop) : undefined),
    supportStop: () => (observer?.supportStop ? world.supportChange(0) : undefined),
    jointStop: () => (observer?.jointStop ? world.jointCrossing(0) : undefined),
    selfContact: world.selfContact,
    strandState: world.strandState,
    strandLoad: world.strandLoad,
    strandSolid: world.strandSolid,
    appliedLoad: world.appliedLoad,
    prepareRays: world.prepareRays,
    prepareShapes: world.prepareShapes,
    castShapes: world.castShapes,
    castReport: world.castReport,
    castRays: world.castRays,
    planPath: world.planPath,
    touching: (a: string, b: string) => touching.has(pairKey(a, b)),
    objectMatrix(name: string) {
      if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown entity ' + name)
      return (poses[name] ?? frame.model.objects[name].matrix).slice()
    },
    playerCenter: () => world.dynamicCenter(game.player),
    playerWalk: () => world.characters()?.[game.player],
    step,
    get finished() {
      return status !== 'playing'
    },
    outcome,
    snapshot,
    hiddenObjects,
    visualSnapshot,
    free() {
      if (!closed) {
        closed = true
        world.free()
      }
    },
  }
}

export function runInputs(
  session: Awaited<ReturnType<typeof createSession>>,
  inputs: (Input & { ticks: number })[],
  after?: (tick: number) => boolean,
) {
  let tick = 0
  for (const axes of inputTicks(inputs)) {
    session.step(axes)
    tick++
    if (after?.(tick) || session.finished) return
  }
}

export async function replay(frame: Frame, inputs: (Input & { ticks: number })[]) {
  const session = await createSession(frame)
  try {
    runInputs(session, inputs)
    const result = session.snapshot()
    return { ...result, won: result.status === 'won', backend: session.backend, dt: session.dt }
  } finally {
    session.free()
  }
}
