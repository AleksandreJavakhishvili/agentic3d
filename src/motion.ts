import { wheelVisuals } from './physics/vehicle.js'
import { applyCloth } from './physics/cloth.js'
import { bakeLayer, fiberMotion } from './fibers.js'
import { contactPair } from './physics/monitor.js'
import { validateBodyTracks } from './animated-pose.js'
import { assetBounds } from './assets.js'
import { deforms, sampleTimes, previewDuration, previewFps, type Clip } from './clip.js'
import { Euler, Vector3, Matrix4 } from 'three'
import { expandedParts, expandedPhysics } from './game/prefabs.js'
import { openPhysics, physicsEngineSchema, type PhysicsWorld } from './physics.js'
import { mediumSchema, forceSchedule, schedule } from './physics/push.js'
import { z } from 'zod'
import { evaluate, frameSampler } from './scene.js'
import type { Scene, Frame } from './types.js'

// An independent collider owns its world pose. A decorative child inherits
// the motion of its closest simulated ancestor, plus its own local tracks.
function bindings(scene: Scene, config: NonNullable<Scene['physics']>) {
  const bodies = new Set([...Object.keys(config.bodies), ...wheelVisuals(config.bodies).keys()])
  const layout = expandedParts(scene)
  validateBodyTracks(scene, config, layout)
  const { parts } = layout
  const attachments = new Map<string, string>()
  for (const [name, part] of Object.entries(parts)) {
    if (bodies.has(name)) continue
    for (let parent = part.parent; parent; parent = parts[parent]?.parent) {
      if (bodies.has(parent)) {
        attachments.set(name, parent)
        break
      }
    }
  }
  return attachments
}

export type TickObserver = (tick: number, world: Pick<PhysicsWorld, 'dt' | 'motion'>) => void

/** Stream absolute times in seconds. Each yielded model has independent world transforms. */
export function motionFrames(
  scene: Scene,
  times: Iterable<number>,
  observe?: TickObserver,
): AsyncGenerator<Frame> {
  return streamMotion(scene, times, undefined, observe)
}

function streamMotion(
  scene: Scene,
  times: Iterable<number>,
  capture?: Pick<z.output<typeof stillSimulation>, 'tick' | 'impactPair'>,
  observe?: TickObserver,
): AsyncGenerator<Frame> {
  const rest = evaluate(scene)
  const sample = frameSampler(rest)
  const deform = fiberMotion(rest)
  const config = expandedPhysics(rest.scene)
  const attachments = config ? bindings(rest.scene, config) : new Map<string, string>()
  return stream()
  async function* stream() {
    const world = config ? await openPhysics(rest) : undefined
    let tick = 0,
      previous = 0
    try {
      if (world) observe?.(0, world)
      let impact: ReturnType<PhysicsWorld['step']>
      for (const target of times) {
        const exact = !!capture
        if (capture && (!Number.isSafeInteger(target) || target > capture.tick))
          throw Error('Expected simulation ticks through ' + capture.tick)
        const impactPair = capture?.tick === target ? capture.impactPair : undefined
        const time = exact && world ? target * world.dt : target
        if (!Number.isFinite(time) || time < previous || (!exact && time > 60))
          throw Error('Expected increasing motion times from 0 to 60 seconds')
        previous = time
        let frame: Frame
        if (world && (exact || time > 0)) {
          const end = exact ? target : Math.round(time / world.dt)
          while (tick < end) {
            impact = world.step(tick + 1 === end ? impactPair : undefined)
            tick++
            observe?.(tick, world)
          }
          if (impactPair && !impact) throw Error('No native impact found at the requested tick')
          frame = sample(impact?.seconds ?? time, (frame) => {
            const transforms = impact?.transforms ?? world.transforms()
            const deltas = new Map<string, Matrix4>()
            for (const [child, parent] of attachments) {
              const objects = frame.model.objects
              let delta = deltas.get(parent)
              if (!delta) {
                delta = new Matrix4()
                  .fromArray(transforms[parent])
                  .multiply(new Matrix4().fromArray(objects[parent].matrix).invert())
                deltas.set(parent, delta)
              }
              objects[child].matrix = new Matrix4()
                .fromArray(objects[child].matrix)
                .premultiply(delta)
                .toArray()
            }
            for (const [name, matrix] of Object.entries(transforms))
              frame.model.objects[name].matrix = matrix.slice()
            if (world.hasCloth) applyCloth(frame, world.clothPositions)
          })
        } else frame = sample(time)
        yield deform(frame, world?.strandGeometry)
      }
    } finally {
      world?.free()
    }
  }
}

/** Share geometry with the viewport. Only transfer sampled poses on demand. */
export async function previewClip(scene: Scene, cancelled: () => boolean) {
  const times = sampleTimes(previewDuration(scene), previewFps)
  let contacts: string[] = []
  const clip: Clip = { times, names: [], poses: [] }
  for await (const frame of motionFrames(scene, times)) {
    if (!clip.poses.length) {
      clip.names = Object.keys(frame.model.objects)
      contacts = clip.names.filter((name) => deforms(scene, name))
      const count = contacts.reduce(
        (sum, name) => sum + frame.model.meshes[frame.model.objects[name].mesh].positions.length / 3,
        0,
      )
      if (count * times.length > 1_000_000)
        throw Error('Preview exceeds one million deforming vertices. Reduce vertex count or duration.')
      if ((clip.names.length + Object.keys(scene.lights).length + 1) * times.length > 100000)
        throw Error('Preview exceeds 100,000 node samples. Use a shorter clip.')
    }
    const { camera, lights, exposure } = frame.scene
    clip.poses.push({
      camera,
      lights,
      exposure,
      ...(contacts.length
        ? {
            positions: Object.fromEntries(
              contacts.map((name) => [
                name,
                frame.model.meshes[frame.model.objects[name].mesh].positions,
              ]),
            ),
          }
        : {}),
      matrices: clip.names.map((name) => frame.model.objects[name].matrix),
    })
    if (clip.poses.length % 4 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
    if (cancelled()) return
  }
  return clip
}

// Recover XYZ angles with atan2 even near a vertical Y rotation. Normalize
// signed zero so the SDK and the serialized project have identical values.
function worldAngles(matrix: Matrix4): [number, number, number] {
  const m = new Matrix4().extractRotation(matrix).elements
  const horizontal = Math.hypot(m[0], m[4])
  const degrees = (radians: number) => (radians * 180) / Math.PI + 0
  return [
    degrees(horizontal > 1e-12 ? Math.atan2(-m[9], m[10]) : Math.atan2(m[6], m[5])),
    degrees(Math.atan2(m[8], horizontal)),
    horizontal > 1e-12 ? degrees(Math.atan2(-m[4], m[0])) : 0,
  ]
}

export const simulationOverrides = {
  backend: physicsEngineSchema.optional(),
  medium: mediumSchema.nullable().optional().describe('Override uniform flow or disable drag with null'),
  forces: forceSchedule.optional().describe('Replace sustained forces for this simulation only'),
  impulses: schedule.optional().describe('Replace the scene impulse schedule for this run only'),
}
export const simulationTick = z.int().min(0).max(12000)
export const stillSimulation = z.strictObject({
  tick: simulationTick,
  impactPair: contactPair.optional(),
  ...simulationOverrides,
})

export function simulationScene(
  scene: Scene,
  { backend, forces, impulses, medium }: Omit<z.input<typeof stillSimulation>, 'tick'>,
): Scene {
  if (!scene.physics) throw Error('Scene has no physics')
  return {
    ...scene,
    physics: {
      ...scene.physics,
      ...(backend !== undefined ? { backend } : {}),
      ...(medium !== undefined ? { medium: medium ?? undefined } : {}),
      ...(forces !== undefined ? { forces } : {}),
      ...(impulses !== undefined ? { impulses } : {}),
    },
  }
}

/** Stream ordered absolute ticks. Only the capture tick can use a fractional impact pose. */
export function simulationFrames(
  scene: Scene,
  request: z.input<typeof stillSimulation>,
  ticks: Iterable<number>,
) {
  const { tick, impactPair, ...overrides } = stillSimulation.parse(request)
  return streamMotion(simulationScene(scene, overrides), ticks, { tick, impactPair })
}

/** Replay from spawn with the original fixed timestep and optional run-only inputs. */
export async function freezeSimulation(
  scene: Scene,
  request: z.input<typeof stillSimulation>,
): Promise<Scene> {
  for await (const frame of simulationFrames(scene, request, [request.tick])) return freezeFrame(frame)
  throw Error('Missing simulation frame')
}

/** Make a static, independently editable scene that reproduces the sampled pose. */
export async function freezeMotion(scene: Scene, time: number): Promise<Scene> {
  for await (const frame of motionFrames(scene, [time])) {
    return freezeFrame(frame)
  }
  throw Error('Missing motion frame')
}

export function freezeFrame(frame: Frame): Scene {
  const frozen = structuredClone(frame.scene)
  delete frozen.animation
  delete frozen.game
  delete frozen.physics
  if (frame.scene.physics) {
    const { parts } = expandedParts(frozen)
    const links = new Set(
      Object.values(expandedPhysics(frame.scene)?.springs ?? {}).map((s) => s.visual),
    )
    for (const [name, part] of Object.entries(parts)) {
      if (frozen.fibers?.[name]) {
        delete parts[name]
        if (!Object.hasOwn(frame.model.objects, name)) delete frozen.fibers[name]
        continue
      }
      if (!Object.hasOwn(frame.model.objects, name)) {
        delete parts[name]
        if (frozen.rigs) delete frozen.rigs[name]
        continue
      }
      if (frame.scene.physics.cloth?.[name]) {
        const assets = (frozen.assets ??= {})
        let asset = 'clothPose'
        for (let i = 1; assets[asset] || frozen.fusions?.[asset] || frozen.fibers?.[asset]; i++)
          asset = 'clothPose' + i
        const geometry = frame.model.meshes[frame.model.objects[name].mesh]
        assets[asset] = {
          ...structuredClone(geometry),
          reference: { min: [-0.5, -0.5, -0.5], extent: [1, 1, 1] },
        }
        parts[name] = { ...part, asset }
      }
      const matrix = new Matrix4().fromArray(frame.model.objects[name].matrix)
      parts[name] = {
        ...parts[name],
        ...(links.has(name)
          ? {
              dimensions: new Vector3()
                .setFromMatrixScale(matrix)
                .clampScalar(0.001, Infinity)
                .toArray(),
            }
          : {}),
        parent: null,
        position: new Vector3().setFromMatrixPosition(matrix).toArray(),
        rotation: worldAngles(matrix),
      }
    }
    // A generated object has no editable part. Bake its shared geometry
    // once and undo the asset loader's centering and unit normalization.
    if (frozen.generator !== 'assembly') {
      frozen.generator = 'assembly'
      frozen.parameters = {}
      const assets = (frozen.assets ??= {})
      const meshes = new Map<string, { asset: string; bounds: ReturnType<typeof assetBounds> }>()
      for (const [name, obj] of Object.entries(frame.model.objects)) {
        if (Object.hasOwn(parts, name) || frozen.fibers?.[name]) continue
        const geometry = frame.model.meshes[obj.mesh]
        let shared = meshes.get(obj.mesh)
        if (!shared) {
          let asset = 'baked' + meshes.size
          while (Object.hasOwn(assets, asset)) asset += 'x'
          shared = { asset, bounds: assetBounds(geometry.positions) }
          meshes.set(obj.mesh, shared)
          assets[asset] = structuredClone(geometry)
        }
        const {
          asset,
          bounds: { min, extent },
        } = shared
        const matrix = new Matrix4().fromArray(obj.matrix)
        parts[name] = {
          shape: 'mesh',
          material: obj.material,
          asset,
          dimensions: new Vector3()
            .setFromMatrixScale(matrix)
            .multiply(new Vector3(...extent.map((v) => v || 1)))
            .toArray(),
          rotation: worldAngles(matrix),
          position: new Vector3(...min.map((x, i) => x + extent[i] / 2)).applyMatrix4(matrix).toArray(),
        }
      }
    }
    frozen.parts = parts
    delete frozen.instances
    delete frozen.prefabs
  }
  // Keep the original rest-pose exclusions even when the blocker moved
  // or disappeared during playback. Bake only those dependent layers.
  for (const [name, layer] of Object.entries(frozen.fibers ?? {})) {
    if (!layer.avoid?.length && !layer.compressAgainst && !layer.dynamics) continue
    delete frozen.fibers![name]
    const object = frame.model.objects[name]
    if (!object) continue
    const asset = structuredClone(frame.model.meshes[object.mesh])
    const assets = (frozen.assets ??= {})
    assets[name] = asset
    frozen.parts![name] = bakeLayer(layer.source, name, object.material, asset)
  }
  return evaluate(frozen).scene
}
