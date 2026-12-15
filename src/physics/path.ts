import { z } from 'zod'
import { Box3, Matrix4, Quaternion, Triangle, Vector2, Vector3 } from 'three'
import type { PhysicsInput } from '../physics.js'
import { collider } from './collider.js'
import { canCollide } from './layers.js'

const coordinate = z.number().min(-10000).max(10000)
export const pathShape = {
  floor: z
    .string()
    .min(1)
    .describe('Enabled horizontal fixed box or upright fixed mesh heightfield supporting a walker.'),
  target: z.tuple([coordinate, coordinate]).describe('Target center on world XY in mm.'),
  margin: z
    .number()
    .min(0)
    .max(10000)
    .default(1)
    .describe('Extra clearance beyond the player radius in mm.'),
}
export const maxSweeps = 16
const query = z.strictObject({
  ...pathShape,
  from: z.string().min(1),
  deferKinematic: z.boolean().optional(),
  sweep: z
    .strictObject({
      bodies: z.array(z.string().min(1)).min(1).max(maxSweeps),
      ticks: z.int().positive().max(12000),
    })
    .optional(),
})
export type PathQuery = z.input<typeof query>
type Shape = Omit<ReturnType<typeof collider>, 'inverse'>
type Plane = { normal: Vector2; limit: number }
type Footprint = { name: string; planes: Plane[]; corners: Vector2[] }
const epsilon = 1e-8

function upright(s: Shape) {
  return Math.abs(new Vector3(0, 0, 1).applyQuaternion(s.rotation).z) > 1 - 1e-12
}

// A rectangle for an upright box and a circumscribed polygon for round
// obstacles. Tilted bodies use a conservative bounding sphere.
function footprint(name: string, s: Shape, padding: number): Footprint {
  const center = new Vector2(s.center.x, s.center.y)
  const vertical = upright(s)
  const rectangle = vertical && s.box
  const radius =
    s.ball ?? (vertical ? s.radius : s.box ? s.half.length() : Math.hypot(s.radius, s.half.z))
  const count = rectangle ? 4 : 16
  const axis = new Vector3(1, 0, 0).applyQuaternion(s.rotation)
  const angle = rectangle ? Math.atan2(axis.y, axis.x) : 0
  const planes: Plane[] = []
  for (let i = 0; i < count; i++) {
    const theta = angle + (2 * Math.PI * i) / count
    const normal = new Vector2(Math.cos(theta), Math.sin(theta))
    const extent = rectangle ? (i % 2 ? s.half.y : s.half.x) : radius
    planes.push({ normal, limit: normal.dot(center) + extent + padding })
  }
  const corners = planes.map(({ normal: a, limit: u }, i) => {
    const { normal: b, limit: v } = planes[(i + 1) % count]
    return new Vector2(u * b.y - v * a.y, v * a.x - u * b.x).divideScalar(a.cross(b))
  })
  return { name, planes, corners }
}

// Clip a segment against the open obstacle interior. Boundary travel and
// touching a corner are valid because footprints already include clearance.
function crosses(a: Vector2, b: Vector2, shape: Footprint) {
  let enter = 0,
    leave = 1
  for (const { normal, limit } of shape.planes) {
    const start = a.dot(normal) - limit + epsilon,
      end = b.dot(normal) - limit + epsilon
    if (start >= 0 && end >= 0) return false
    if (start >= 0) enter = Math.max(enter, start / (start - end))
    else if (end >= 0) leave = Math.min(leave, start / (start - end))
    if (enter >= leave) return false
  }
  return true
}

function route(start: Vector2, goal: Vector2, floor: Footprint, obstacles: Footprint[]) {
  const inside = (p: Vector2) =>
    floor.planes.every(({ normal, limit }) => normal.dot(p) <= limit + epsilon)
  const blocker = (p: Vector2) =>
    !inside(p) ? floor.name : obstacles.find((o) => crosses(p, p, o))?.name
  const clear = (a: Vector2, b: Vector2) => !obstacles.some((o) => crosses(a, b, o))
  for (const [reason, p] of [
    ['start-blocked', start],
    ['target-blocked', goal],
  ] as const) {
    const body = blocker(p)
    if (body !== undefined) return { reason, body, points: [] }
  }
  if (clear(start, goal)) return { reason: 'found' as const, points: [start, goal] }
  const nodes = [start, goal]
  for (const obstacle of obstacles)
    for (const p of obstacle.corners) {
      if (blocker(p) === undefined) nodes.push(p)
      if (nodes.length > 512) throw Error('Path exceeds 512 visibility nodes')
    }
  // A* on the visibility graph. Stable node order breaks equal-cost ties.
  const cost = nodes.map(() => Infinity),
    parent = nodes.map(() => -1),
    closed = new Set<number>()
  const heuristic = nodes.map((p) => p.distanceTo(goal))
  cost[0] = 0
  while (true) {
    let current = -1,
      best = Infinity
    for (let i = 0; i < nodes.length; i++)
      if (!closed.has(i) && cost[i] + heuristic[i] < best) {
        best = cost[i] + heuristic[i]
        current = i
      }
    if (current < 0) return { reason: 'disconnected' as const, points: [] }
    if (current === 1) {
      const points = []
      for (let i = 1; i !== -1; i = parent[i]) points.push(nodes[i])
      return { reason: 'found' as const, points: points.reverse() }
    }
    closed.add(current)
    for (let i = 0; i < nodes.length; i++) {
      if (closed.has(i)) continue
      const next = cost[current] + nodes[current].distanceTo(nodes[i])
      if (next >= cost[i] || !clear(nodes[current], nodes[i])) continue
      cost[i] = next
      parent[i] = current
    }
  }
}

// Union the fitted collider bounds at each authored physics tick. This box
// is a planning approximation. The solver still checks the actual trajectory.
function motionBounds(
  instance: PhysicsInput['instances'][number],
  shape: Shape,
  start: number,
  ticks: number,
  dt: number,
) {
  const drive = instance.drive!
  const local = new Box3().setFromCenterAndSize(instance.center, shape.half.clone().multiplyScalar(2))
  const bounds = new Box3(),
    pose = new Matrix4(),
    sample = new Box3()
  const center = new Vector3(),
    diameter = new Vector3(),
    axis = new Vector3()
  for (let i = 0; i <= ticks; i++) {
    const { position, rotation } = drive((start + i) * dt)
    if (shape.box) {
      pose.makeRotationFromQuaternion(rotation).setPosition(position)
      bounds.union(sample.copy(local).applyMatrix4(pose))
      continue
    }
    center.copy(instance.center).applyQuaternion(rotation).add(position)
    if (shape.ball) diameter.setScalar(2 * shape.ball)
    else {
      // Project the cylinder's axial segment and circular cap onto each world axis.
      axis.set(0, 0, 1).applyQuaternion(rotation)
      for (let j = 0; j < 3; j++) {
        const cosine = Math.min(1, Math.abs(axis.getComponent(j)))
        diameter.setComponent(
          j,
          2 * (shape.half.z * cosine + shape.radius * Math.sqrt(1 - cosine * cosine)),
        )
      }
    }
    bounds.union(sample.setFromCenterAndSize(center, diameter))
  }
  const size = bounds.getSize(new Vector3()).multiplyScalar(0.5)
  return {
    box: bounds,
    half: size,
    center: bounds.getCenter(new Vector3()),
    rotation: new Quaternion(),
    ball: undefined,
    radius: Math.max(size.x, size.y),
  }
}

// Mark a grid cell unavailable if either top triangle is too steep.
// Merge consecutive runs with identical column extents across rows before
// building visibility nodes. Side walls and underside never provide ground.
function terrainBarriers(
  instance: PhysicsInput['instances'][number],
  deck: Shape,
  maxSlope: number,
  padding: number,
) {
  const { positions: p, indices, grid } = instance.contactMesh!
  if (!grid || new Vector3(0, 0, 1).applyQuaternion(deck.rotation).z < 0)
    throw Error('Walking routes on mesh floors require an upright heightfield')
  const { rows, cols } = grid
  const threshold = Math.cos((maxSlope * Math.PI) / 180)
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    n = new Vector3()
  function steep(i: number) {
    a.fromArray(p, 3 * indices[i])
    b.fromArray(p, 3 * indices[i + 1])
    c.fromArray(p, 3 * indices[i + 2])
    return Triangle.getNormal(a, b, c, n).z < threshold - 1e-7
  }
  type Run = { left: number; right: number; start: number; end: number }
  const runs: Run[] = []
  let prior = new Map<number, Run>()
  let low = Infinity
  for (let i = 0; i < rows * cols; i++) low = Math.min(low, p[i * 3 + 2])
  for (let y = 0; y < rows - 1; y++) {
    const next = new Map<number, Run>()
    let left = -1
    for (let x = 0; x < cols; x++) {
      const i = 6 * (y * (cols - 1) + x)
      if (x < cols - 1 && (steep(i) || steep(i + 3))) {
        if (left < 0) left = x
        continue
      }
      if (left < 0) continue
      const last = prior.get(left)
      const run = last?.right === x ? last : { left, right: x, start: y, end: y + 1 }
      if (run !== last) runs.push(run)
      run.end = y + 1
      next.set(left, run)
      left = -1
    }
    prior = next
  }
  const obstacles = runs.map(({ left, right, start, end }) => {
    const x0 = p[3 * left],
      x1 = p[3 * right],
      y0 = p[3 * cols * start + 1],
      y1 = p[3 * cols * end + 1]
    const center = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, 0)
      .applyQuaternion(deck.rotation)
      .add(deck.center)
    const half = new Vector3((x1 - x0) / 2, (y1 - y0) / 2, 0)
    return footprint(instance.name, { ...deck, center, half }, padding)
  })
  return { obstacles, low: low + deck.center.z, summary: { maxSlope, barriers: obstacles.length } }
}

export function planPath(
  request: PathQuery,
  instances: PhysicsInput['instances'],
  poses: Record<string, number[]>,
  groups: number[],
  disabled: Set<string>,
  index: (name: string) => number,
  tick: number,
  dt: number,
) {
  const { from, floor, target, margin, deferKinematic, sweep } = query.parse(request)
  const source = index(from),
    base = index(floor)
  const player = collider(instances[source], poses[from])
  const deck = collider(instances[base], poses[floor])
  const config = instances[source].config
  const walker = config.type === 'kinematic' ? config.walk : undefined
  if (config.sensor || disabled.has(from) || (!player.ball && !(walker && upright(player))))
    throw Error('Expected enabled spherical mover or upright walking character')
  if (
    instances[base].config.sensor ||
    !deck.box ||
    !upright(deck) ||
    instances[base].config.type !== 'fixed' ||
    disabled.has(floor) ||
    !canCollide(groups[source], groups[base])
  )
    throw Error('Expected collidable horizontal fixed box floor')
  const reserved = new Set(sweep?.bodies)
  for (const name of reserved)
    if (!instances[index(name)].drive) throw Error('Expected kinematic body for sweep: ' + name)
  const swept: { body: string; min: number[]; max: number[] }[] = []
  const radius = player.ball ?? (player.box ? Math.hypot(player.half.x, player.half.y) : player.radius)
  const padding = radius + margin
  const terrain =
    walker && instances[base].contactMesh
      ? terrainBarriers(instances[base], deck, walker.maxSlope, padding)
      : undefined
  const top = deck.center.z + deck.half.z
  const obstacles: Footprint[] = terrain?.obstacles ?? []
  const deferred: string[] = []
  for (let i = 0; i < instances.length; i++) {
    const body = instances[i]
    if (i === source || body.config.sensor) continue
    if (deferKinematic && body.config.type === 'kinematic') {
      if (body.owner === body.name) deferred.push(body.name)
      if (!reserved.has(body.owner)) continue
    }
    if (i === base || disabled.has(body.name) || !canCollide(groups[source], groups[i])) continue
    let s: Shape = collider(body, poses[body.name])
    if (sweep && reserved.has(body.owner)) {
      const envelope = motionBounds(body, s, tick, sweep.ticks, dt)
      swept.push({
        body: body.owner,
        ...(body.owner === body.name ? {} : { part: body.name }),
        min: envelope.box.min.toArray(),
        max: envelope.box.max.toArray(),
      })
      s = envelope
    }
    const h =
      s.ball ?? (upright(s) ? s.half.z : s.box ? s.half.length() : Math.hypot(s.radius, s.half.z))
    if (
      s.center.z + h <= (terrain?.low ?? top) + epsilon ||
      s.center.z - h >= top + 2 * (player.ball ?? player.half.z) - epsilon
    )
      continue
    obstacles.push(footprint(body.owner, s, padding))
  }
  const { points, ...result } = route(
    new Vector2(player.center.x, player.center.y),
    new Vector2(...target),
    footprint(floor, deck, -padding),
    obstacles,
  )
  return {
    ...result,
    ...(deferKinematic ? { deferred } : {}),
    ...(sweep ? { swept } : {}),
    ...(terrain && { terrain: terrain.summary }),
    clearance: padding,
    distance: points.length
      ? points.reduce((sum, p, i) => (i ? sum + p.distanceTo(points[i - 1]) : 0), 0)
      : null,
    waypoints: points.map((p) => p.toArray()),
  }
}

export type PathPlan = ReturnType<typeof planPath>
