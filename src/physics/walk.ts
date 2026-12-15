import { walkPushLog, type WalkPush, type WalkPushQuery } from './walk-push.js'
import { contact, type ContactBody } from './pair-contact.js'
import type { supportMonitor } from './support.js'
import { Line3, Vector3 } from 'three'
import { z } from 'zod'
import type { PhysicsInput } from '../physics.js'
import type { Scene } from '../types.js'
import { animated, animationIntervals, beforeBoundary } from './observation.js'
import { collider } from './collider.js'
import { sweepConvex, type CastContact, type Convex } from './convex-cast.js'
import type { meshReader } from './mesh-reader.js'
import { fitted, meshTargets } from './shape-casts.js'
import { canCollide } from './layers.js'

const distance = z.number().nonnegative().max(1e6)
export const walkSchema = z.strictObject({
  speed: z.number().positive().max(1e6).describe('Horizontal walking speed in mm/s.'),
  stepHeight: distance.default(0).describe('Maximum automatic step up in mm.'),
  snapDistance: distance.default(0).describe('Maximum drop to follow while grounded, in mm.'),
  maxSlope: z
    .number()
    .min(0)
    .max(89)
    .default(45)
    .describe('Steepest walkable surface in degrees from horizontal.'),
  flight: z
    .enum(['ballistic', 'semiImplicit'])
    .default('ballistic')
    .describe('Use semiImplicit to reproduce older walking recordings.'),
  jumpSpeed: distance.default(0).describe('Upward takeoff velocity in mm/s. Zero disables jumping.'),
})
const axis = z.number().min(-1).max(1)
const command = z.strictObject({ x: axis, y: axis, jump: z.boolean().optional() })
export type WalkInput = z.input<typeof command>
export type WalkState = {
  pushes?: WalkPush[]
  grounded: boolean
  ground: string | null
  groundTriangle?: number
  verticalSpeed: number
  stepped: boolean
  blocked: boolean
}
const initial = (): WalkState => ({
  grounded: false,
  ground: null,
  verticalSpeed: 0,
  stepped: false,
  blocked: false,
})
type Instance = PhysicsInput['instances'][number]
type Footprint = ReturnType<typeof collider>
const vertical = (z: number) => new Vector3(0, 0, z)

type Reader = ReturnType<typeof meshReader>
type Platform = { instance: Instance; body: Footprint; reader: Reader; primitive?: Convex }

// Walking follows the same surface selected for rigid contacts. Use the
// current or predicted platform transform even when the deck is pitching.
function sweepPlatform(
  platform: Platform,
  body: Footprint,
  rider: Convex,
  origin: Vector3,
  axis: Vector3,
  travel: number,
  supportBelow?: number,
): (CastContact & { triangle?: number }) | null {
  if (platform.primitive) {
    const target = body === platform.body ? platform.primitive : fitted(body)
    return sweepConvex(rider, origin, axis, target, body.center, travel)
  }
  let best: ReturnType<typeof sweepConvex> = null
  // Coplanar triangles can differ by roundoff between a long sweep and
  // a short support probe. Keep their region id stable across substeps.
  const tie = 1e-9 * rider.bound
  let index = Infinity
  for (const face of meshTargets(platform.reader, body, platform.instance.name, {
    origin,
    axis,
    travel,
    radius: rider.bound,
  })) {
    const hit = sweepConvex(rider, origin, axis, face.fixed, face.center, travel)
    // A downward reseating cast starts above the whole mesh. An overhead
    // deck is a ceiling, even when its top is the first face along that ray.
    if (supportBelow !== undefined && hit?.point && hit.point[2] > supportBelow) continue
    if (!hit || (hit.normal && new Vector3(...hit.normal).dot(axis) >= -1e-7)) continue
    const tied =
      best &&
      (hit.distance === best.distance ||
        (hit.normal &&
          best.normal &&
          Math.abs(hit.distance - best.distance) <= tie &&
          new Vector3(...hit.normal).dot(new Vector3(...best.normal)) > 1 - 1e-9))
    if (!best || (tied ? face.triangle < index : hit.distance < best.distance)) {
      best = hit
      index = face.triangle
    }
  }
  return best && { ...best, triangle: index }
}

// Find the highest support below the predicted rider center at a fixed world XY.
// The probe stays upright, including when the deck pitches beneath it.
function seat(
  platform: Platform,
  pose: ReturnType<NonNullable<Instance['drive']>>,
  position: Vector3,
  rider: Convex,
  skin: number,
) {
  const { instance, body } = platform
  const { rotation } = pose
  const center = instance.center.clone().applyQuaternion(rotation).add(pose.position)
  const range = rider.bound + body.half.length() + skin * 5
  const top = position.clone().setZ(center.z + range)
  const predicted = { ...body, center, rotation, inverse: rotation.clone().invert() }
  const hit = sweepPlatform(
    platform,
    predicted,
    rider,
    top,
    vertical(-1),
    2 * range,
    position.z + 5 * skin,
  )
  if (!hit?.normal || hit.normal[2] <= 1e-7) return
  const height = top.z - hit.distance + skin / hit.normal[2]
  // The platform is excluded from the ordinary carry sweep. Check that
  // another face on the same mesh leaves room for the upright rider.
  if (
    !platform.primitive &&
    sweepPlatform(platform, predicted, rider, position.clone().setZ(height), vertical(-1), 0)
  )
    throw Error('Walking character trapped above ' + instance.owner)
  return { height, up: hit.normal[2], triangle: hit.triangle }
}

// Transport the point directly below the center on the contact plane.
// Using the center itself as the pivot makes tall walkers creep sideways.
function platformPath(
  platform: Platform,
  position: Vector3,
  normal: Vector3,
  rider: Convex,
  start: number,
  end: number,
  skin: number,
) {
  const { drive, turn } = platform.instance
  if (!drive || !turn) return []
  const tolerance = 5 * skin
  const initial = drive(start)
  const inverse = initial.rotation.invert()
  const height = (rider.support(normal).dot(normal) + rider.radius + skin) / normal.z
  const local = position.clone().sub(vertical(height)).sub(initial.position).applyQuaternion(inverse)
  const path: Vector3[] = []
  const at = (time: number) => {
    const pose = drive(time)
    const delta = pose.rotation.clone().multiply(inverse)
    const point = local.clone().applyQuaternion(pose.rotation).add(pose.position)
    point.z += height
    if (Math.hypot(delta.x, delta.y) <= 1e-8) return point
    const contact = seat(platform, pose, point, rider, skin)
    if (contact) return point.setZ(contact.height)
  }
  const split = (a: number, p: Vector3, b: number, q: Vector3, depth: number): boolean => {
    if (depth > 16 || path.length >= 1024)
      throw Error('Platform travel exceeds walking sweep budget. Reduce dt or speed.')
    const mid = (a + b) / 2
    const point = at(mid)
    if (!point) return false
    const chord = new Line3(p, q)
    const error = p.equals(q)
      ? p.distanceTo(point)
      : chord.closestPointToPoint(point, true, new Vector3()).distanceTo(point)
    // Authored travel also detects a whole turn hidden between equal poses.
    if (turn(b) - turn(a) > 45 || error > tolerance)
      return split(a, p, mid, point, depth + 1) && split(mid, point, b, q, depth + 1)
    path.push(q)
    return true
  }
  const finish = at(end)
  return finish && split(start, position, end, finish, 0) ? path : []
}

function advance(
  body: Footprint,
  obstacles: Platform[],
  start: number,
  end: number,
  config: z.output<typeof walkSchema>,
  state: WalkState,
  pushes: ReturnType<typeof walkPushLog>,
  substep: number,
  input: WalkInput,
  dt: number,
  gravity: number,
) {
  // Inset the probe slightly so touching the floor permits tangential travel.
  // Stop short by that amount along the contact normal on approach.
  const skin = Math.min(body.half.x, body.half.y, body.half.z) * 1e-4
  const shape = fitted({
    ...body,
    half: body.half.clone().addScalar(-skin),
    ball: body.ball ? body.ball - skin : undefined,
  })
  const slope = Math.cos((config.maxSlope * Math.PI) / 180)
  function cast(start: Vector3, travel: Vector3, skip?: string) {
    const range = travel.length()
    if (!range) return
    const direction = travel.clone().divideScalar(range)
    let best:
      | { distance: number; normal: Vector3; name: string; platform: Platform; triangle?: number }
      | undefined
    for (const platform of obstacles) {
      const name = platform.instance.owner
      if (name === skip) continue
      const hit = sweepPlatform(
        platform,
        platform.body,
        shape,
        start,
        direction,
        best?.distance ?? range,
      )
      if (!hit || (best && hit.distance >= best.distance)) continue
      if (!hit.normal) throw Error('Walking collider overlaps ' + name)
      const normal = new Vector3(...hit.normal)
      if (normal.dot(direction) < -1e-7)
        best = { distance: hit.distance, normal, name, platform, triangle: hit.triangle }
    }
    if (!best) return
    const fraction = Math.max(0, (best.distance - skin / -best.normal.dot(direction)) / range)
    return { ...best, fraction, walkable: best.normal.z >= slope - 1e-7 }
  }
  const position = body.center.clone()
  const tolerance = skin * 5
  const floor = cast(position, vertical(-tolerance))
  const grounded = !!floor?.walkable && state.verticalSpeed <= 0
  const jump = grounded && input.jump && config.jumpSpeed > 0
  if (jump) state.verticalSpeed = config.jumpSpeed
  else if (grounded) state.verticalSpeed = 0
  let remaining = new Vector3(input.x, input.y, 0)
  remaining.multiplyScalar((config.speed * dt) / Math.max(1, remaining.length()))
  for (let pass = 0; pass < 4 && remaining.lengthSq() > 1e-16; pass++) {
    const hit = cast(position, remaining)
    if (!hit) {
      position.add(remaining)
      break
    }
    position.addScaledVector(remaining, hit.fraction)
    remaining.multiplyScalar(1 - hit.fraction)
    const n = hit.normal
    if (hit.walkable) {
      // Preserve the commanded XY speed while following a ramp.
      remaining.z = -(remaining.x * n.x + remaining.y * n.y) / n.z
      continue
    }
    if (grounded && !jump && config.stepHeight > 0 && Math.abs(n.z) < 1e-5) {
      const rise = vertical(config.stepHeight + tolerance)
      const high = position.clone().add(rise)
      const across = remaining.clone().setZ(0)
      const landing = high.clone().add(across)
      const down = vertical(-config.stepHeight - 2 * tolerance)
      if (!cast(position, rise) && !cast(high, across)) {
        const top = cast(landing, down)
        if (top?.walkable) {
          landing.addScaledVector(down, top.fraction)
          if (landing.z > position.z + skin && landing.z - position.z <= config.stepHeight + skin) {
            position.copy(landing)
            state.stepped = true
            break
          }
        }
      }
    }
    state.blocked = true
    const wall = n.clone().setZ(0).normalize()
    remaining.addScaledVector(wall, -remaining.dot(wall))
    if (wall.lengthSq() === 0) break
  }
  // Integrate uniform gravity from the initial speed. Split at the apex
  // so a ceiling above both endpoints still blocks a short jump.
  state.ground = null
  state.grounded = false
  const initialSpeed = state.verticalSpeed
  const acceleration = grounded && !jump ? 0 : gravity
  state.verticalSpeed += acceleration * dt
  const ballistic = config.flight === 'ballistic'
  let dz = ballistic ? (initialSpeed + state.verticalSpeed) * 0.5 * dt : state.verticalSpeed * dt
  const ascending = ballistic && initialSpeed > 0
  if (ascending) {
    const passesApex = state.verticalSpeed < 0
    const rise = vertical(passesApex ? -(initialSpeed ** 2) / (2 * acceleration) : dz)
    const ceiling = cast(position, rise)
    if (ceiling) {
      // Solve h = v t + a t²/2 on the ascending branch. Use the
      // rationalized root so small clearances retain their precision.
      const height = rise.z * ceiling.fraction
      const impactSpeed = Math.sqrt(Math.max(0, initialSpeed ** 2 + 2 * acceleration * height))
      const remainingTime = Math.max(0, dt - (2 * height) / (initialSpeed + impactSpeed))
      position.z += height
      state.blocked = true
      state.verticalSpeed = acceleration * remainingTime
      dz = 0.5 * state.verticalSpeed * remainingTime
    } else if (passesApex) {
      position.add(rise)
      dz = state.verticalSpeed ** 2 / (2 * acceleration)
    }
  }
  const travel = vertical(
    dz > 0 ? dz : Math.min(dz, -tolerance - (grounded && !jump ? config.snapDistance : 0)),
  )
  const verticalHit = ascending && dz > 0 ? undefined : cast(position, travel)
  let support = dz <= 0 ? verticalHit : undefined
  if (verticalHit && dz <= 0 && verticalHit.walkable) {
    position.addScaledVector(travel, verticalHit.fraction)
    state.verticalSpeed = 0
    state.grounded = true
    state.ground = verticalHit.name
  } else if (dz !== 0) {
    if (verticalHit && Math.abs(travel.z * verticalHit.fraction) <= Math.abs(dz)) {
      position.addScaledVector(travel, verticalHit.fraction)
      state.blocked = true
      if (dz < 0 && verticalHit.normal.z > 0) {
        // Project only the unused fall onto a steep face. Sweep that slide
        // too, so a floor or wall at the foot of the slope arrests it.
        const slide = vertical(dz - travel.z * verticalHit.fraction).projectOnPlane(verticalHit.normal)
        const stop = cast(position, slide)
        position.addScaledVector(slide, stop?.fraction ?? 1)
        if (stop) {
          state.verticalSpeed = 0
          if (stop.walkable) {
            support = stop
            state.grounded = true
            state.ground = stop.name
          }
        }
      } else state.verticalSpeed = 0
    } else position.z += dz
  }
  let groundTriangle = support?.triangle
  if (support?.platform.instance.turn && support.platform.instance.drive) {
    const { platform, normal, name } = support
    if (state.grounded) {
      for (const point of platformPath(platform, position, normal, shape, start, end, skin)) {
        const travel = point.sub(position)
        const wall = cast(position, travel, name)
        position.addScaledVector(travel, wall?.fraction ?? 1)
        if (wall) {
          state.blocked = true
          break
        }
      }
    }
    // Recheck the finite face at the actual destination, including a
    // truncated path or a steep surface sliding under an airborne walker.
    const contact = seat(platform, support.platform.instance.drive(end), position, shape, skin)
    groundTriangle = contact?.triangle
    if (contact && contact.height > position.z + tolerance) {
      const rise = vertical(contact.height - position.z)
      const ceiling = cast(position, rise, name)
      if (ceiling) throw Error('Walking character trapped above ' + name)
      position.add(rise)
    }
    if (!contact || contact.up < slope - 1e-7 || position.z - contact.height > tolerance) {
      state.grounded = false
      state.ground = null
    }
  }
  function displace(push: Vector3, owner: string) {
    const stop = cast(position, push, owner)
    if (stop && (1 - stop.fraction) * push.length() > skin * 0.1)
      throw Error('Walking character trapped by ' + owner)
    pushes.add(owner, substep, push, stop?.fraction ?? 1)
    position.addScaledVector(push, stop?.fraction ?? 1)
  }
  // In the obstacle's initial frame, a stationary walker travels in
  // reverse. Map only the normal correction back into world coordinates.
  function pushAlong(
    platform: Platform,
    origin: Vector3,
    relative: Vector3,
    yaw?: { from: Footprint['rotation']; to: Footprint['rotation'] },
  ) {
    const owner = platform.instance.owner
    const range = relative.length()
    if (range < 1e-9) return false
    const verticalOnly = relative.x === 0 && relative.y === 0
    if (!verticalOnly && relative.z !== 0) return false
    const axis = relative.divideScalar(range)
    const hit = sweepPlatform(platform, platform.body, shape, origin, axis, range)
    if (!hit?.normal) return false
    const normal = new Vector3(...hit.normal)
    const closing = -normal.dot(axis)
    if (closing <= 1e-7) return false
    if (verticalOnly ? closing < 1 - 1e-7 : Math.abs(normal.z) > 1e-6) return false
    const depth = (range - hit.distance) * closing + skin
    const push = verticalOnly ? vertical(-Math.sign(axis.z)) : normal.clone()
    if (yaw) {
      // Integrate the changing world normal at the midpoint of contact.
      // Preserve the required separation along the final face normal.
      const final = normal.applyQuaternion(yaw.to)
      const midpoint = yaw.from.slerp(yaw.to, 0.5 * (1 + hit.distance / range))
      push.applyQuaternion(midpoint)
      push.multiplyScalar(depth / push.dot(final))
    } else push.multiplyScalar(depth)
    displace(push, owner)
    if (verticalOnly) {
      const rising = push.z > 0
      state.blocked ||= !rising
      const floor = rising ? undefined : cast(position, vertical(-tolerance), owner)
      state.grounded = rising || !!floor?.walkable
      state.ground = rising ? owner : floor?.walkable ? floor.name : null
      groundTriangle = rising ? hit.triangle : floor?.triangle
      state.verticalSpeed = state.grounded ? 0 : Math.min(0, state.verticalSpeed)
      return false
    }
    state.blocked = true
    return true
  }

  for (const platform of obstacles) {
    const { drive, turn, owner } = platform.instance
    if (!drive || !turn || owner === state.ground) continue
    const initial = drive(start)
    let displaced = false
    if (turn(start) === turn(end)) {
      displaced = pushAlong(platform, position, initial.position.sub(drive(end).position))
    } else {
      if (!body.box && !body.ball && Math.abs(vertical(1).applyQuaternion(body.rotation).z) < 1 - 1e-9)
        continue
      const inverse = initial.rotation.clone().invert()
      type Pose = ReturnType<typeof drive>
      const zero = new Vector3()
      const box: ContactBody | undefined = body.box
        ? {
            instance: { half: body.half, config: { shape: 'box' } },
            position,
            orientation: body.rotation,
            inverse: body.inverse,
            radius: 0,
            cylinder: false,
            bound: body.half.length(),
            velocity: zero,
            spin: zero,
          }
        : undefined
      let budget = 4096
      const arc = (a: number, b: number, left: Pose, right: Pose, depth: number) => {
        if (--budget < 0 || depth > 24)
          throw Error('Rotating push exceeds walking sweep budget. Increase physics substeps.')
        const degrees = turn(b) - turn(a)
        const travel = box
          ? left.position.distanceTo(right.position) +
            ((degrees * Math.PI) / 180) *
              (platform.body.half.length() + platform.instance.center.length())
          : 0
        if (degrees > 0.5 || (box && travel > 0.5 * Math.min(body.half.x, body.half.y, body.half.z))) {
          const mid = (a + b) / 2
          const sample = drive(mid)
          arc(a, mid, left, sample, depth + 1)
          arc(mid, b, sample, right, depth + 1)
          return
        }
        const from = left.rotation.clone().multiply(inverse)
        const to = right.rotation.clone().multiply(inverse)
        if (Math.hypot(from.x, from.y, to.x, to.y) > 1e-9 || left.position.z !== right.position.z) return
        if (box) {
          // A fixed world box changes projected width in the gate frame.
          // Resolve the actual overlap at the end of each short arc.
          const { instance } = platform
          const hit = contact(
            box,
            {
              instance,
              position: instance.center.clone().applyQuaternion(right.rotation).add(right.position),
              orientation: right.rotation,
              inverse: right.rotation.clone().invert(),
              radius: platform.body.ball ?? 0,
              cylinder: instance.config.shape === 'cylinder',
              bound: instance.half.length(),
              velocity: zero,
              spin: zero,
            },
            false,
          )
          if (!hit || hit.overlap <= 0 || Math.abs(hit.n.z) > 1e-6) return
          displace(hit.n.multiplyScalar(hit.overlap), owner)
          state.blocked = displaced = true
          return
        }
        const origin = position
          .clone()
          .sub(left.position)
          .applyQuaternion(from.clone().invert())
          .add(initial.position)
        const relative = position
          .clone()
          .sub(right.position)
          .applyQuaternion(to.clone().invert())
          .add(initial.position)
          .sub(origin)
          .setZ(0)
        if (pushAlong(platform, origin, relative, { from, to })) displaced = true
      }
      const until = beforeBoundary(start, end)
      if (turn(until) > turn(start)) arc(start, until, initial, drive(until), 0)
    }
    if (!displaced) continue
    if (state.grounded && support) {
      const floor = support.platform
      const pose = floor.instance.drive?.(end)
      const below = pose ? seat(floor, pose, position, shape, skin) : undefined
      const foot = pose ? undefined : cast(position, vertical(-tolerance), owner)
      const seated = below
        ? below.up >= slope - 1e-7 && Math.abs(below.height - position.z) <= tolerance
        : foot?.walkable
      state.grounded = !!seated
      state.ground = seated ? (foot?.name ?? support.name) : null
      groundTriangle = below?.triangle ?? foot?.triangle
    }
  }
  if (state.grounded && groundTriangle !== undefined) state.groundTriangle = groundTriangle
  else delete state.groundTriangle
  return position.sub(body.center)
}

export function walkingSystem(
  reader: Reader,
  instances: Instance[],
  groups: number[],
  disabled: ReadonlySet<string>,
  dt: number,
  gravity: number,
  animation: Scene['animation'],
  support?: ReturnType<typeof supportMonitor>,
) {
  const walkers = instances.flatMap((b, i) =>
    b.walkTarget && b.config.type === 'kinematic' && b.config.walk
      ? [
          {
            i,
            name: b.name,
            target: b.walkTarget,
            config: b.config.walk,
            state: initial(),
            pushes: walkPushLog(b.name),
          },
        ]
      : [],
  )
  if (!walkers.length) return
  const driven = instances.filter(
    (b, j) => b.turn && !b.config.sensor && walkers.some(({ i }) => canCollide(groups[i], groups[j])),
  )
  const intervals = animation && driven.length ? animationIntervals(driven, animation) : undefined
  const pending = new Map<string, WalkInput>()
  return {
    move(name: string, input: WalkInput) {
      if (!walkers.some((w) => w.name === name)) throw Error('Expected walking character ' + name)
      pending.set(name, command.parse(input))
    },
    snapshot() {
      return Object.fromEntries(
        walkers.map((w) => {
          const pushes = w.pushes.snapshot()
          return [w.name, { ...w.state, ...(pushes && { pushes }) }] as const
        }),
      )
    },
    push(query: WalkPushQuery) {
      return walkers.find((w) => w.name === query.entity)?.pushes.match(query)
    },
    reset(name: string) {
      const w = walkers.find((w) => w.name === name)
      if (!w) return false
      w.target.position.copy(instances[w.i].position)
      w.state = initial()
      pending.delete(name)
      return true
    },
    step(
      poses: Record<string, number[]>,
      substep: number,
      last: boolean,
      start: number,
      seconds: number,
    ) {
      const shapes = instances.map((b) => collider(b, poses[b.name]))
      let budget = 1024
      function segment(a: number, b: number) {
        if (--budget < 0) throw Error('Walking animation budget exceeded. Increase physics substeps.')
        if (a !== start) {
          for (const [j, body] of instances.entries()) {
            if (body.turn) shapes[j] = collider(body, animated(body, a))
          }
        }
        for (const { i, name, target, config, state, pushes } of walkers) {
          const first = substep === 1 && a === start
          if (first) {
            state.stepped = state.blocked = false
            pushes.clear()
          }
          if (disabled.has(name)) continue
          const obstacles = instances.flatMap((b, j) =>
            i !== j && !b.config.sensor && !disabled.has(b.name) && canCollide(groups[i], groups[j])
              ? [
                  {
                    instance: b,
                    body: shapes[j],
                    reader,
                    primitive: b.contactMesh ? undefined : fitted(shapes[j]),
                  },
                ]
              : [],
          )
          const input = pending.get(name) ?? { x: 0, y: 0 }
          const previous = state.ground,
            face = state.groundTriangle
          const delta = advance(
            shapes[i],
            obstacles,
            a,
            b,
            config,
            state,
            pushes,
            substep,
            { ...input, jump: first && input.jump },
            dt * ((b - a) / (seconds - start)),
            gravity,
          )
          support?.inspect(name, previous, face, state, substep)
          if (a === start) target.position.fromArray(poses[name], 12)
          target.position.add(delta)
          // Stable body order keeps later walkers out of positions already taken.
          shapes[i].center.add(delta)
        }
      }
      if (intervals) intervals(start, seconds, segment)
      else segment(start, seconds)
      if (last) pending.clear()
    },
  }
}
