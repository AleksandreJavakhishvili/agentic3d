import { Vector3 } from 'three'
import { z } from 'zod'
import type { PhysicsInput } from '../physics.js'
import { collider } from './collider.js'
import { sweepConvex } from './convex-cast.js'
import { fitted } from './shape-casts.js'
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
  jumpSpeed: distance.default(0).describe('Upward takeoff velocity in mm/s. Zero disables jumping.'),
})
const axis = z.number().min(-1).max(1)
const command = z.strictObject({ x: axis, y: axis, jump: z.boolean().optional() })
export type WalkInput = z.input<typeof command>
export type WalkState = {
  grounded: boolean
  ground: string | null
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

function advance(
  body: Footprint,
  obstacles: { name: string; body: Footprint; travel?: Vector3 }[],
  config: z.output<typeof walkSchema>,
  state: WalkState,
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
  const targets = obstacles.map(({ name, body }) => ({ name, center: body.center, shape: fitted(body) }))
  function cast(start: Vector3, travel: Vector3, skip?: string) {
    const range = travel.length()
    if (!range) return
    const direction = travel.clone().divideScalar(range)
    let best: { distance: number; normal: Vector3; name: string } | undefined
    for (const target of targets) {
      if (target.name === skip) continue
      const hit = sweepConvex(
        shape,
        start,
        direction,
        target.shape,
        target.center,
        best?.distance ?? range,
      )
      if (!hit || (best && hit.distance >= best.distance)) continue
      if (!hit.normal) throw Error('Walking collider overlaps ' + target.name)
      const normal = new Vector3(...hit.normal)
      if (normal.dot(direction) < -1e-7) best = { distance: hit.distance, normal, name: target.name }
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
  // Semi-implicit vertical motion. Only a grounded walker follows a drop.
  state.ground = null
  state.grounded = false
  if (!grounded || jump) state.verticalSpeed += gravity * dt
  const dz = state.verticalSpeed * dt
  const travel = vertical(
    dz > 0 ? dz : Math.min(dz, -tolerance - (grounded && !jump ? config.snapDistance : 0)),
  )
  const verticalHit = cast(position, travel)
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
            state.grounded = true
            state.ground = stop.name
          }
        }
      } else state.verticalSpeed = 0
    } else position.z += dz
  }
  // Follow a translating platform only while supported. Clip its motion
  // against other solids independently of the character's own command.
  if (state.ground) {
    const travel = obstacles.find((b) => b.name === state.ground)?.travel
    if (travel) {
      const wall = cast(position, travel, state.ground)
      if (wall) state.blocked = true
      position.addScaledVector(travel, wall?.fraction ?? 1)
    }
  }
  return position.sub(body.center)
}

export function walkingSystem(
  instances: Instance[],
  groups: number[],
  disabled: ReadonlySet<string>,
  dt: number,
  gravity: number,
) {
  const walkers = instances.flatMap((b, i) =>
    b.walkTarget && b.config.type === 'kinematic' && b.config.walk
      ? [{ i, name: b.name, target: b.walkTarget, config: b.config.walk, state: initial() }]
      : [],
  )
  if (!walkers.length) return
  const pending = new Map<string, WalkInput>()
  return {
    move(name: string, input: WalkInput) {
      if (!walkers.some((w) => w.name === name)) throw Error('Expected walking character ' + name)
      pending.set(name, command.parse(input))
    },
    snapshot() {
      return Object.fromEntries(walkers.map((w) => [w.name, { ...w.state }]))
    },
    reset(name: string) {
      const w = walkers.find((w) => w.name === name)
      if (!w) return false
      w.target.position.copy(instances[w.i].position)
      w.state = initial()
      pending.delete(name)
      return true
    },
    step(poses: Record<string, number[]>, first: boolean, last: boolean, seconds: number) {
      const shapes = instances.map((b) => collider(b, poses[b.name]))
      const travel = instances.map((b, i) => {
        if (!b.drive || b.walkTarget || b.config.sensor || disabled.has(b.name)) return
        const next = b.drive(seconds)
        if (Math.abs(next.rotation.dot(shapes[i].rotation)) < 1 - 1e-12) return
        return next.position.clone().sub(new Vector3().fromArray(poses[b.name], 12))
      })
      for (const { i, name, target, config, state } of walkers) {
        if (first) state.stepped = state.blocked = false
        if (disabled.has(name)) continue
        const obstacles = instances.flatMap((b, j) =>
          i !== j && !b.config.sensor && !disabled.has(b.name) && canCollide(groups[i], groups[j])
            ? [{ name: b.owner, body: shapes[j], travel: travel[j] }]
            : [],
        )
        const input = pending.get(name) ?? { x: 0, y: 0 }
        const delta = advance(
          shapes[i],
          obstacles,
          config,
          state,
          { ...input, jump: first && input.jump },
          dt,
          gravity,
        )
        target.position.fromArray(poses[name], 12).add(delta)
        // Stable body order keeps later walkers out of positions already taken.
        shapes[i].center.add(delta)
      }
      if (last) pending.clear()
    },
  }
}
