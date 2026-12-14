import type { Loads } from './forces.js'
import { axialInertia, bodyProperties } from './impulse.js'
import { rapierImpacts } from './rapier-impact.js'
import RAPIER from '@dimforge/rapier3d-compat'
import { Matrix4, Quaternion, Vector3 } from 'three'
import type { PhysicsBackend, PhysicsInput } from '../physics.js'

const ready = RAPIER.init()

function compareNames(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function collider({ config, assembly, half: { x, y, z } }: PhysicsInput['instances'][number]) {
  const rotation = assembly?.rotation.clone() ?? new Quaternion()
  switch (config.shape) {
    case 'box':
      return RAPIER.ColliderDesc.cuboid(x, y, z).setRotation(rotation)
    case 'sphere':
      return RAPIER.ColliderDesc.ball(Math.max(x, y, z))
    case 'cylinder':
      // Rapier's cylinder axis is Y. Studio's is Z.
      return RAPIER.ColliderDesc.cylinder(z, Math.max(x, y)).setRotation(
        rotation.multiply(new Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2)),
      )
  }
}

export const backend: PhysicsBackend = {
  name: 'rapier3d-compat',
  async create({ gravity, dt, instances, cloth, joints, onImpact, auditSubsteps = 1 }) {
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
      // Slow motors can run below the sleep threshold indefinitely.
      const drivenByMotor = new Set(
        joints?.flatMap(({ a, b, config }) => ('motor' in config && config.motor ? [a, b] : [])),
      )
      const names = new Map<number, string>()
      const rigid = instances.map((instance, index) => {
        if (instance.assembly && instance.assembly.root !== index) return
        const { config, position, rotation } = instance
        const desc =
          config.type === 'fixed'
            ? RAPIER.RigidBodyDesc.fixed()
            : config.type === 'kinematic'
              ? RAPIER.RigidBodyDesc.kinematicPositionBased()
              : RAPIER.RigidBodyDesc.dynamic()
                  // Slow assemblies can still have considerable tip speed.
                  .setCanSleep(!config.rotationAxis && !instance.assembly && !drivenByMotor.has(index))
                  .setLinvel(...config.velocity)
                  .setAngvel(new Vector3(...config.angularVelocity))
                  .setCcdEnabled(config.ccd)
        if (config.type === 'dynamic' && config.rotationAxis) {
          const axis = config.rotationAxis
          desc.enabledRotations(axis === 'x', axis === 'y', axis === 'z')
          if (axis !== 'locked') {
            // Only one degree of freedom remains. Isotropic principal moments
            // avoid off-axis gyroscopic drift on tilted and compound rotors.
            const props = bodyProperties(instance)
            const inertia = axialInertia(props, props.spinAxis!, rotation.clone().invert())
            desc.setAdditionalMassProperties(
              config.mass,
              instance.assembly?.center ?? instance.center,
              new Vector3().setScalar(inertia),
              rotation.clone().invert(),
            )
          }
        }
        return world.createRigidBody(
          desc.setTranslation(position.x, position.y, position.z).setRotation(rotation),
        )
      })
      const bodies = instances.map((instance, index) => {
        const { config, assembly } = instance
        const center = assembly?.localCenter ?? instance.center
        const body = rigid[assembly?.root ?? index]!
        const shape = collider(instance)
          .setCollisionGroups(instance.groups)
          .setTranslation(center.x, center.y, center.z)
          .setFriction(config.friction)
          .setRestitution(config.restitution)
        if (config.type === 'dynamic')
          shape.setMass(
            config.rotationAxis && config.rotationAxis !== 'locked'
              ? 0
              : (assembly?.mass ?? config.mass),
          )
        if (
          onImpact ||
          (config.type === 'dynamic' && config.rotationAxis && config.rotationAxis !== 'locked')
        )
          shape.setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        const physical = world.createCollider(shape, body)
        names.set(physical.handle, instance.assembly ? instance.owner : instance.name)
        return { body, instance, physical }
      })
      for (const body of rigid) if (body?.isDynamic()) body.recomputeMassPropertiesFromColliders()
      const motors = new Map<string, (value: number) => void>()
      const silent = new Set<string>()
      for (const { name, a, b, config, anchorA, anchorB, frameA, frameB } of joints ?? []) {
        const first = bodies[a],
          second = bodies[b]
        const axis = new Vector3(1, 0, 0)
        const data =
          config.type === 'fixed'
            ? RAPIER.JointData.fixed(anchorA, frameA, anchorB, frameB)
            : config.type === 'ball'
              ? RAPIER.JointData.spherical(anchorA, anchorB)
              : config.type === 'hinge'
                ? RAPIER.JointData.revolute(anchorA, anchorB, axis)
                : RAPIER.JointData.prismatic(anchorA, anchorB, axis)
        const joint = world.createImpulseJoint(data, first.body, second.body, true)
        joint.setContactsEnabled(config.contacts)
        if (!config.contacts) silent.add([config.a, config.b].sort().join(':'))
        if ('axis' in config) {
          joint.setLocalFrame1(anchorA, frameA)
          joint.setLocalFrame2(anchorB, frameB)
          const unit = joint as RAPIER.UnitImpulseJoint
          if (config.limits) unit.setLimits(...config.limits)
          const m = config.motor
          if (m) {
            const set = (value: number) => {
              if ('velocity' in m) unit.configureMotorVelocity(value, m.damping)
              else unit.configureMotorPosition(value, m.stiffness, m.damping)
              unit.setMotorMaxForce(m.maxEffort)
              for (const { body } of [first, second]) if (body.isDynamic()) body.wakeUp()
            }
            set('velocity' in m ? m.velocity : m.position)
            motors.set(name, set)
          }
        }
      }
      const sheets = new Map<string, RAPIER.SoftBody>()
      for (const { name, config, positions, indices, groups } of cloth) {
        const desc = RAPIER.SoftBodyDesc.trimesh(positions, indices)
        if (!desc) throw Error('Cannot build cloth ' + name)
        const body = world.createSoftBody(
          desc
            .setPinnedParticles(config.pins)
            .setParticleRadius(config.radius)
            .setMass(config.mass)
            .setLinearDamping(config.damping)
            .setSurfaceCollider(
              RAPIER.ColliderDesc.ball(config.radius)
                .setFriction(config.friction)
                .setCollisionGroups(groups),
            ),
        )
        const surface = body.meshCollider(0)
        if (!surface || body.numParticles() * 3 !== positions.length)
          throw Error('Invalid cloth topology ' + name)
        for (const [target, vertices] of Object.entries(config.attachments ?? {})) {
          const anchor = bodies.find((b) => b.instance.name === target)!.body
          for (const vertex of vertices) body.attachParticle(vertex, anchor)
        }
        sheets.set(name, body)
        names.set(surface.handle, name)
      }
      function wakeContacts() {
        for (const { body } of bodies) if (body.isDynamic() && body.isSleeping()) body.wakeUp()
        for (const sheet of sheets.values()) if (sheet.isSleeping()) world.wakeUpSoftBody(sheet, true)
      }
      const driven = bodies.filter((b) => b.instance.drive)
      // A free one-axis rotor has constant scalar angular momentum. Rapier
      // accumulates roundoff when rotating its inertia tensor each step.
      // Preserve free spin only when no solver or external load could change it.
      const rotors = rigid.flatMap((body, i) => {
        const { config } = instances[i]
        if (
          !body ||
          config.type !== 'dynamic' ||
          !config.rotationAxis ||
          config.rotationAxis === 'locked' ||
          sheets.size ||
          joints?.some(({ a, b }) => a === i || b === i)
        )
          return []
        return [{ body, axis: config.rotationAxis, spin: new Vector3() }]
      })
      const loaded = rotors.length ? new Set<RAPIER.RigidBody>() : undefined
      const impacts =
        onImpact || loaded
          ? rapierImpacts(world, bodies, dt, auditSubsteps, onImpact, loaded)
          : undefined
      function advance(external?: Loads) {
        if (!impacts) return world.step()
        if (loaded) {
          loaded.clear()
          if (external) for (const i of external.keys()) loaded.add(bodies[i].body)
          for (const { body, axis, spin } of rotors) spin.setScalar(0)[axis] = body.angvel()[axis]
        }
        impacts.run()
        if (loaded)
          for (const { body, spin, axis } of rotors) {
            if (loaded.has(body)) spin[axis] = body.angvel()[axis]
            body.setAngvel(spin, false)
          }
      }
      return {
        clothPositions: (name) => sheets.get(name)!.particlePositions(),
        motion(i) {
          const { body } = bodies[i]
          return {
            position: new Vector3().copy(body.worldCom()),
            orientation: new Quaternion().copy(body.rotation()).normalize(),
            velocity: new Vector3().copy(body.linvel()),
            spin: new Vector3().copy(body.angvel()),
          }
        },
        impulse(i, delta, point, moment) {
          const push = new Vector3(...delta)
          if (moment) bodies[i].body.applyTorqueImpulse(moment, true)
          if (point) bodies[i].body.applyImpulseAtPoint(push, point, true)
          else bodies[i].body.applyImpulse(push, true)
        },
        setMotorTarget(name, target) {
          motors.get(name)!(target)
        },
        reset(i) {
          const {
            body,
            instance: { position, rotation, config },
          } = bodies[i]
          if (bodies[i].instance.walkTarget) {
            body.setTranslation(position, true)
            body.setNextKinematicTranslation(position)
            body.setLinvel(new Vector3(), true)
            return
          }
          if (config.type !== 'dynamic') return
          body.setTranslation(position, true)
          body.setRotation(rotation, true)
          body.setLinvel(new Vector3(...config.velocity), true)
          body.setAngvel(new Vector3(...config.angularVelocity), true)
        },
        setGroups(i, groups) {
          bodies[i].physical.setCollisionGroups(groups)
          // Removing a supporting surface must also wake sleepers resting on it.
          wakeContacts()
        },
        setClothGroups(name, groups) {
          sheets.get(name)!.meshCollider(0)!.setCollisionGroups(groups)
          wakeContacts()
        },
        enable(i, enabled) {
          const { body } = bodies[i]
          body.setEnabled(enabled)
          if (enabled && body.isDynamic()) body.wakeUp()
        },
        step(seconds, external) {
          for (const { body, instance } of driven) {
            const target = instance.drive!(seconds)
            if (!body.isEnabled()) {
              body.setTranslation(target.position, false)
              body.setRotation(target.rotation, false)
            }
            body.setNextKinematicTranslation(target.position)
            body.setNextKinematicRotation(target.rotation)
          }
          if (!external?.size) return advance()
          try {
            for (const [index, { force, moment }] of external) {
              const { body } = bodies[index]
              body.addForce(force, true)
              body.addTorque(moment, true)
            }
            advance(external)
          } finally {
            // Rapier user forces persist until explicitly cleared.
            for (const index of external.keys()) {
              const { body } = bodies[index]
              body.resetForces(false)
              body.resetTorques(false)
            }
          }
        },
        contacts(): [string, string][] {
          const pairs: [string, string][] = []
          for (const [handle, name] of names) {
            world.narrowPhase.contactPairsWith(handle, (other) => {
              const peer = names.get(other)!
              if (!peer || name >= peer || (silent.size && silent.has(name + ':' + peer))) return
              // The narrow phase can retain stale solver contacts after separation.
              // Query the current shapes, also keeping short impacts within this tick.
              let touching = !!world.getCollider(handle).contactCollider(world.getCollider(other), 0.02)
              if (!touching)
                world.narrowPhase.contactPair(handle, other, world.bodies, (manifold) => {
                  for (let i = 0; i < manifold.numContacts(); i++) {
                    if (manifold.contactImpulse(i) > 0) touching = true
                  }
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
              if (instance.assembly) {
                position.add(instance.assembly.origin.clone().applyQuaternion(rotation))
                rotation.multiply(instance.assembly.rotation)
              }
              return [name, new Matrix4().compose(position, rotation, scale).toArray()]
            }),
          ),
        free: () => {
          impacts?.free()
          world.free()
        },
      }
    } catch (error) {
      world.free()
      throw error
    }
  },
}
