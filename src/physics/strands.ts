import { Matrix4, Vector3 } from 'three'
import { poseSampler } from '../animated-pose.js'
import { fiberGeometry } from '../fibers.js'
import type { Frame, Geometry, Scene } from '../types.js'
import type { PhysicsInput, Solver } from '../physics.js'

type Recipe = NonNullable<Scene['fibers']>[string]
const center = (xyz: number[], i: number) =>
  new Vector3(
    (xyz[i] + xyz[i + 3] + xyz[i + 6]) / 3,
    (xyz[i + 1] + xyz[i + 4] + xyz[i + 7]) / 3,
    (xyz[i + 2] + xyz[i + 5] + xyz[i + 8]) / 3,
  )

// Follow the generated rest geometry, including the accepted samples after
// avoidance. The two moving nodes are ring center and tip, in world mm.
function strands(
  asset: Geometry,
  settings: NonNullable<Recipe['dynamics']>,
  initial: Matrix4,
  dt: number,
  gravity: Vector3,
) {
  const xyz = asset.positions
  const drag = Math.exp(-settings.damping * dt)
  const spring = (2 * Math.PI * settings.frequencyHz * dt) ** 2
  const acceleration = gravity.clone().multiplyScalar(dt * dt)
  const edge = new Vector3(),
    other = new Vector3(),
    normal = new Vector3()
  const nodes = Array.from({ length: xyz.length / 21 }, (_, i) => {
    const k = i * 21
    const root = center(xyz, k),
      joint = center(xyz, k + 9),
      tip = new Vector3().fromArray(xyz, k + 18)
    const n = new Vector3()
      .crossVectors(edge.fromArray(xyz, k).sub(root), other.fromArray(xyz, k + 3).sub(root))
      .normalize()
    function node(p: Vector3) {
      const x = p.clone().applyMatrix4(initial)
      return { rest: p, x, previous: x.clone() }
    }
    return {
      root,
      n,
      joint: node(joint),
      tip: node(tip),
      a: root.distanceTo(joint),
      b: joint.distanceTo(tip),
    }
  })
  const previousPose = initial.clone(),
    inverse = initial.clone().invert()
  const base = new Vector3(),
    travel = new Vector3(),
    target = new Vector3()
  const mid = new Vector3(),
    end = new Vector3(),
    correction = new Vector3()
  type Node = (typeof nodes)[number]['joint']
  function predict(p: Node, pose: Matrix4, out: Vector3) {
    // Verlet step with drag relative to the moving groom and an implicit
    // restoring spring. The prior position carries inertia between ticks.
    target.copy(p.rest).applyMatrix4(pose)
    travel.copy(p.rest).applyMatrix4(previousPose).sub(target)
    out.subVectors(p.x, p.previous).add(travel).multiplyScalar(drag)
    out
      .sub(travel)
      .add(p.x)
      .add(acceleration)
      .addScaledVector(target, spring)
      .divideScalar(1 + spring)
  }
  // Keep the two parallel rings ordered along the outward normal, even
  // during large accelerations. This also prevents inverted tube faces.
  function constrain(origin: Vector3, p: Vector3, length: number) {
    edge.subVectors(p, origin)
    const height = edge.dot(normal)
    const min = 0.12 * length
    if (height < 0.12 * edge.length()) {
      edge.addScaledVector(normal, -height)
      if (edge.lengthSq() < 1e-20) edge.copy(normal).multiplyScalar(length)
      else edge.setLength(Math.sqrt(length * length - min * min)).addScaledVector(normal, min)
    } else if (!edge.lengthSq()) edge.copy(normal).multiplyScalar(length)
    else edge.setLength(length)
    p.copy(origin).add(edge)
  }
  let maxTipDisplacementMm = 0
  function reset(pose: Matrix4, motion?: ReturnType<Solver['motion']>) {
    previousPose.copy(pose)
    inverse.copy(pose).invert()
    maxTipDisplacementMm = 0
    for (const s of nodes)
      for (const node of [s.joint, s.tip]) {
        node.x.copy(node.rest).applyMatrix4(pose)
        node.previous.copy(node.x)
        // Inherit the velocity at the attachment, including angular motion.
        if (motion) {
          travel.subVectors(node.x, motion.position)
          edge.crossVectors(motion.spin, travel).add(motion.velocity)
          node.previous.addScaledVector(edge, -dt)
        }
      }
  }
  function step(pose: Matrix4) {
    let peak = 0
    for (const s of nodes) {
      base.copy(s.root).applyMatrix4(pose)
      normal.copy(s.n).transformDirection(pose)
      predict(s.joint, pose, mid)
      predict(s.tip, pose, end)
      for (let pass = 0; pass < 4; pass++) {
        constrain(base, mid, s.a)
        correction.subVectors(end, mid)
        const distance = correction.length()
        if (!distance) break
        correction.multiplyScalar((0.5 * (distance - s.b)) / distance)
        mid.add(correction)
        end.sub(correction)
      }
      constrain(base, mid, s.a)
      constrain(mid, end, s.b)
      s.joint.previous.copy(s.joint.x)
      s.tip.previous.copy(s.tip.x)
      s.joint.x.copy(mid)
      s.tip.x.copy(end)
      peak = Math.max(peak, end.distanceToSquared(target))
    }
    if (!Number.isFinite(peak)) throw Error('Nonfinite strand displacement')
    maxTipDisplacementMm = Math.sqrt(peak)
    previousPose.copy(pose)
    inverse.copy(pose).invert()
  }
  function geometry() {
    const positions = xyz.slice()
    for (const [i, s] of nodes.entries()) {
      const k = i * 21
      mid.copy(s.joint.x).applyMatrix4(inverse).sub(s.joint.rest)
      for (let j = k + 9; j < k + 18; j += 3) edge.fromArray(xyz, j).add(mid).toArray(positions, j)
      end
        .copy(s.tip.x)
        .applyMatrix4(inverse)
        .toArray(positions, k + 18)
    }
    return { positions, indices: asset.indices.slice() }
  }
  return { step, geometry, reset, summary: () => ({ count: nodes.length, maxTipDisplacementMm }) }
}

export function strandSystem(frame: Frame, input: PhysicsInput, solver: Solver) {
  const recipes = Object.entries(frame.scene.fibers ?? {}).filter(([, v]) => v.dynamics)
  if (!recipes.length) return
  const ids = new Map(input.instances.map((v, i) => [v.name, i]))
  const compile = poseSampler(frame.scene, new Set(ids.keys()))
  const gravity = new Vector3(...input.gravity)
  const layers = recipes.map(([name, recipe]) => {
    const source = recipe.source
    const local = ids.has(source) ? undefined : compile(source)
    const body = ids.get(local?.root ?? source)
    const matrix = new Matrix4(),
      offset = new Vector3()
    function pose(seconds: number) {
      matrix.identity()
      if (body !== undefined) {
        const { position, orientation } = solver.motion(body)
        offset.copy(input.instances[body].center).applyQuaternion(orientation)
        matrix.makeRotationFromQuaternion(orientation).setPosition(position.sub(offset))
      }
      if (local) matrix.multiply(local.at(seconds))
      return matrix
    }
    const asset = recipe.compressAgainst
      ? fiberGeometry(frame, { ...recipe, compressAgainst: null }).asset
      : frame.model.meshes[frame.model.objects[name].mesh]
    const system = strands(asset, recipe.dynamics!, pose(0), input.dt, gravity)
    function reset(seconds: number) {
      system.reset(pose(seconds), body === undefined ? undefined : solver.motion(body))
    }
    if (body !== undefined && input.instances[body].config.type === 'dynamic') reset(0)
    return { name, pose, system, reset, body }
  })
  return {
    reset(index: number, seconds: number) {
      for (const layer of layers) if (layer.body === index) layer.reset(seconds)
    },
    step(seconds: number) {
      for (const { pose, system } of layers) system.step(pose(seconds))
    },
    geometry(name: string) {
      const layer = layers.find((l) => l.name === name)
      if (!layer) throw Error('Unknown dynamic fiber layer ' + name)
      return layer.system.geometry()
    },
    state: () => Object.fromEntries(layers.map((l) => [l.name, l.system.summary()])),
  }
}
