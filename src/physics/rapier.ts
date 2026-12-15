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

function comparePairs([a, b]: [string, string], [c, d]: [string, string]) {
  return compareNames(a, c) || compareNames(b, d)
}

function collider({
  config,
  assembly,
  contactMesh,
  half: { x, y, z },
}: PhysicsInput['instances'][number]) {
  if (contactMesh)
    return RAPIER.ColliderDesc.trimesh(
      new Float32Array(contactMesh.positions),
      new Uint32Array(contactMesh.indices),
      RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES_TWO_SIDED |
        RAPIER.TriMeshFlags.DELETE_DEGENERATE_TRIANGLES |
        RAPIER.TriMeshFlags.DELETE_DUPLICATE_TRIANGLES,
    )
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
      const hingeRates: { a: number; b: number; speed: number }[] = []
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
            const rate = config.type === 'hinge' && 'velocity' in m ? { a, b, speed: 0 } : undefined
            if (rate) hingeRates.push(rate)
            const set = (value: number) => {
              if (rate) rate.speed = Math.abs(value)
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
      function collectContacts() {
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
        return pairs
      }

      const earlier = new Map<string, [string, string]>()
      const mobile = rigid.flatMap((body, i) => (body?.isDynamic() ? [{ body, i }] : []))
      const velocity = new Vector3()
      const angular = { extraSteps: 0, splitIntervals: 0, maxDivisions: 1 }
      // At roughly π/4 radians per interval Rapier starts discarding angular
      // speed even on an unloaded sphere. Bound the input turn before stepping.
      function subdivisions(external?: Loads) {
        let peak = 0
        // Include the first interval of a command from rest. A speed target
        // is a conservative estimate for a motor with limited torque.
        for (const { a, b, speed } of hingeRates)
          if (bodies[a].body.isEnabled() && bodies[b].body.isEnabled()) peak = Math.max(peak, speed)
        for (const { body, i } of mobile) {
          if (!body.isEnabled()) continue
          body.angvel(velocity)
          let speed = velocity.length()
          const torque = external?.get(i)?.moment
          if (torque?.lengthSq()) {
            const { x, y, z } = torque
            const m = body.effectiveWorldInvInertia()
            speed +=
              dt *
              Math.hypot(
                m.m11 * x + m.m12 * y + m.m13 * z,
                m.m21 * x + m.m22 * y + m.m23 * z,
                m.m31 * x + m.m32 * y + m.m33 * z,
              )
          }
          peak = Math.max(peak, speed)
        }
        const count = Math.max(1, Math.ceil((peak * dt) / 0.75))
        if (!Number.isFinite(count) || count > 512)
          throw Error('Rapier angular motion exceeds 512 subdivisions. Reduce dt or speed.')
        return count
      }
      function advance(subdivision: number, count: number, external?: Loads) {
        if (!impacts) return world.step()
        if (loaded) {
          loaded.clear()
          if (external) for (const i of external.keys()) loaded.add(bodies[i].body)
          for (const { body, axis, spin } of rotors) spin.setScalar(0)[axis] = body.angvel()[axis]
        }
        impacts.run(subdivision, count)
        if (loaded)
          for (const { body, spin, axis } of rotors) {
            if (loaded.has(body)) spin[axis] = body.angvel()[axis]
            body.setAngvel(spin, false)
          }
      }
      return {
        angularProfile: () => ({ ...angular }),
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
        step(seconds, external, _probe, interior) {
          earlier.clear()
          const count = subdivisions(external)
          if (count > 1) {
            angular.extraSteps += count - 1
            angular.splitIntervals++
            angular.maxDivisions = Math.max(count, angular.maxDivisions)
            world.timestep = dt / count
          }
          try {
            // Rapier retains applied forces until reset. Apply them once for
            // the whole public interval, including every internal subdivision.
            if (external)
              for (const [index, { force, moment }] of external) {
                const { body } = bodies[index]
                body.addForce(force, true)
                body.addTorque(moment, true)
              }
            for (let part = 1; part <= count; part++) {
              const time = seconds - dt * ((count - part) / count)
              for (const { body, instance } of driven) {
                const target = instance.drive!(time)
                // Walking supplies only the end pose. Move an equal share
                // of the remaining distance in each internal interval.
                const position =
                  instance.walkTarget && part < count
                    ? new Vector3()
                        .copy(body.translation())
                        .lerp(target.position, 1 / (count - part + 1))
                    : target.position
                if (!body.isEnabled()) {
                  body.setTranslation(position, false)
                  body.setRotation(target.rotation, false)
                }
                body.setNextKinematicTranslation(position)
                body.setNextKinematicRotation(target.rotation)
              }
              advance(part, count, external)
              if (part < count) interior?.(part / count)
              if (part < count) for (const pair of collectContacts()) earlier.set(pair.join(':'), pair)
            }
          } finally {
            if (count > 1) world.timestep = dt
            if (external)
              for (const index of external.keys()) {
                const { body } = bodies[index]
                body.resetForces(false)
                body.resetTorques(false)
              }
          }
        },
        contacts() {
          const pairs = collectContacts()
          if (earlier.size) {
            const all = new Map(earlier)
            for (const pair of pairs) all.set(pair.join(':'), pair)
            return [...all.values()].sort(comparePairs)
          }
          return pairs.sort(comparePairs)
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
