import { Box3, Matrix4, Quaternion, Vector3 } from 'three'
import { z } from 'zod'
import type { Frame } from './types.js'

const vector = z.tuple([z.number(), z.number(), z.number()])
const contact = {
  shape: z.enum(['box', 'sphere', 'cylinder']),
  friction: z.number().nonnegative().default(0.5),
  restitution: z.number().min(0).max(1).default(0),
}
const body = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('fixed'), ...contact }),
  z.strictObject({
    type: z.literal('dynamic'),
    ...contact,
    mass: z.number().positive().default(1),
    velocity: vector.default([0, 0, 0]),
    angularVelocity: vector.default([0, 0, 0]),
    ccd: z.boolean().default(true),
  }),
])

export const physicsEngineSchema = z.enum(['rapier', 'native'])
export const physicsSchema = z.strictObject({
  backend: physicsEngineSchema.default('rapier'),
  gravity: vector.default([0, 0, -9810]),
  dt: z
    .number()
    .min(1 / 1000)
    .max(1 / 30)
    .default(1 / 120),
  bodies: z.record(z.string(), body),
})

function prepare(frame: Frame) {
  if (!('physics' in frame.scene) || frame.scene.physics === undefined) return
  const { gravity, dt, bodies, backend } = physicsSchema.parse(frame.scene.physics)
  const names = Object.keys(bodies).sort()
  if (!names.length) throw Error('Physics needs at least one body')
  const bounds = new Map<string, Box3>()
  const instances = names.map((name) => {
    if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown physics object ' + name)
    const config = bodies[name]
    if (
      backend === 'native' &&
      !(config.shape === 'sphere' || (config.shape === 'box' && config.type === 'fixed'))
    )
      throw Error(
        'Native physics supports moving spheres and fixed spheres or boxes. Select rapier for ' + name,
      )
    const { mesh, matrix } = frame.model.objects[name]
    const position = new Vector3()
    const rotation = new Quaternion()
    const scale = new Vector3()
    new Matrix4().fromArray(matrix).decompose(position, rotation, scale)

    // Mesh vertices are local. Scale the collider once, keeping its offset from the object origin.
    let box = bounds.get(mesh)
    if (!box) {
      box = new Box3().setFromArray(frame.model.meshes[mesh].positions)
      bounds.set(mesh, box)
    }
    const center = box.getCenter(new Vector3()).multiply(scale)
    const half = box.getSize(new Vector3()).multiply(scale).multiplyScalar(0.5)
    if (!half.toArray().every((v) => Number.isFinite(v) && v > 0))
      throw Error('Invalid physics dimensions for ' + name)
    return {
      name,
      config: bodies[name],
      matrix: matrix.slice(),
      position,
      rotation,
      scale,
      center,
      half,
    }
  })
  return { gravity, dt, instances, backend }
}

export function validatePhysics(frame: Frame): void {
  prepare(frame)
}

export type PhysicsInput = Omit<NonNullable<ReturnType<typeof prepare>>, 'backend'>
type Transforms = Record<string, number[]>
export type PhysicsBackend = {
  name: string
  create(input: PhysicsInput): Promise<{
    step(): void
    contacts(): [string, string][]
    transforms(): Transforms
    free(): void
  }>
}

export async function simulate(frame: Frame, steps: number, stride: number) {
  if (!Number.isSafeInteger(steps) || steps < 0) throw Error('Expected nonnegative integer steps')
  if (!Number.isSafeInteger(stride) || stride < 1) throw Error('Expected positive integer stride')
  const input = prepare(frame)
  if (!input) throw Error('Scene has no physics')
  const { backend } =
    input.backend === 'native'
      ? await import('./physics/native.js')
      : await import('./physics/rapier.js')
  const world = await backend.create(input)
  try {
    const frames = [
      {
        step: 0,
        contacts: [] as [string, string][],
        transforms: Object.fromEntries(input.instances.map(({ name, matrix }) => [name, matrix])),
      },
    ]
    for (let step = 1; step <= steps; step++) {
      world.step()
      if (step % stride === 0 || step === steps)
        frames.push({ step, contacts: world.contacts(), transforms: world.transforms() })
    }
    return { backend: backend.name, dt: input.dt, frames }
  } finally {
    world.free()
  }
}
