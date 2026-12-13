import RAPIER from '@dimforge/rapier3d-compat'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { PhysicsBackend, PhysicsInput } from '../physics.js'

const ready = RAPIER.init()

function compareNames(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function collider({ config, half: { x, y, z } }: PhysicsInput['instances'][number]) {
  switch (config.shape) {
    case 'box':
      return RAPIER.ColliderDesc.cuboid(x, y, z)
    case 'sphere':
      return RAPIER.ColliderDesc.ball(Math.max(x, y, z))
    case 'cylinder':
      // Rapier's cylinder axis is Y. Studio's is Z.
      return RAPIER.ColliderDesc.cylinder(z, Math.max(x, y)).setRotation(
        new Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2),
      )
  }
}

export const backend: PhysicsBackend = {
  name: 'rapier3d-compat',
  async create({ gravity, dt, instances }) {
    await ready
    const world = new RAPIER.World(new Vector3(...gravity))
    try {
      world.timestep = dt
      // Avoid premature velocity saturation during metre-scale drops. Keep
      // contact error and prediction distances at 0.01 and 0.02 mm.
      world.lengthUnit = 100
      world.integrationParameters.normalizedAllowedLinearError = 0.0001
      world.integrationParameters.normalizedPredictionDistance = 0.0002
      world.numSolverIterations = 8
      const names = new Map<number, string>()
      const bodies = instances.map((instance) => {
        const { config, position, rotation, center } = instance
        const desc =
          config.type === 'fixed'
            ? RAPIER.RigidBodyDesc.fixed()
            : RAPIER.RigidBodyDesc.dynamic()
                .setLinvel(...config.velocity)
                .setAngvel(new Vector3(...config.angularVelocity))
                .setCcdEnabled(config.ccd)
        const body = world.createRigidBody(
          desc.setTranslation(position.x, position.y, position.z).setRotation(rotation),
        )
        const shape = collider(instance)
          .setTranslation(center.x, center.y, center.z)
          .setFriction(config.friction)
          .setRestitution(config.restitution)
        if (config.type === 'dynamic') shape.setMass(config.mass)
        names.set(world.createCollider(shape, body).handle, instance.name)
        return { body, instance }
      })
      return {
        step: () => world.step(),
        contacts(): [string, string][] {
          const pairs: [string, string][] = []
          for (const [handle, name] of names) {
            world.narrowPhase.contactPairsWith(handle, (other) => {
              const peer = names.get(other)!
              if (name >= peer) return
              // The narrow phase also retains nearby pairs without active solver contacts.
              let touching = false
              world.narrowPhase.contactPair(handle, other, world.bodies, (manifold) => {
                if (manifold.numSolverContacts() > 0) touching = true
              })
              if (touching) pairs.push([name, peer])
            })
          }
          return pairs.sort(([a, b], [c, d]) => compareNames(a, c) || compareNames(b, d))
        },
        transforms: () =>
          Object.fromEntries(
            bodies.map(({ body, instance }) => {
              const { name, config, matrix, scale } = instance
              if (config.type === 'fixed') return [name, matrix.slice()]
              const position = new Vector3().copy(body.translation())
              const rotation = new Quaternion().copy(body.rotation()).normalize()
              return [name, new Matrix4().compose(position, rotation, scale).toArray()]
            }),
          ),
        free: () => world.free(),
      }
    } catch (error) {
      world.free()
      throw error
    }
  },
}
