import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { physicsSchema, type PhysicsInput } from '../src/physics.js'
import { strandReaction } from '../src/physics/strand-reaction.js'
import { backend as native } from '../src/physics/native.js'
import { backend as rapier } from '../src/physics/rapier.js'

for (const backend of [native, rapier])
  test(backend.name + ' two roots on one rotating carrier transfer a pure couple', async (t) => {
    // Solid sphere, I = 2/5 m r² = 8 kg mm². Opposite impulses at
    // y = ±2 mm have zero net force but reinforce each other's torque.
    const { bodies } = physicsSchema.parse({
      bodies: { ball: { type: 'dynamic', shape: 'sphere', mass: 5, angularVelocity: [0, 0, 3] } },
    })
    const dt = 1 / 480
    const input: PhysicsInput = {
      dt,
      gravity: [0, 0, 0],
      cloth: [],
      springs: undefined,
      instances: [
        {
          name: 'ball',
          owner: 'ball',
          assembly: undefined,
          config: bodies.ball,
          groups: 0x10001,
          drive: undefined,
          matrix: new Matrix4().toArray(),
          position: new Vector3(),
          rotation: new Quaternion(),
          scale: new Vector3(1, 1, 1),
          center: new Vector3(),
          half: new Vector3(2, 2, 2),
        },
      ],
    }
    const solver = await backend.create(input)
    t.after(() => solver.free())
    const disabled = new Set(['ball'])
    const coupling = strandReaction(input, solver, disabled, 1)
    const xyz = new Float64Array([0, 2, 0, 0, -2, 0])
    assert.equal(coupling.root(0, xyz, 0, 0.5), undefined)
    disabled.clear()
    const row = coupling.response(
      new Vector3(1, 0, 0),
      coupling.root(0, xyz, 0, 0.5),
      coupling.root(0, xyz, 3, -0.5),
      1,
    )
    assert.equal(row.speed / dt, -6)
    assert.equal(row.inverseMass, 0.5)
    // The other half of each link is a stationary one kg node.
    const impulse = -row.speed / (row.inverseMass + 0.5)
    row.apply(impulse)
    const { velocity, spin } = solver.motion(0)
    assert.ok(velocity.length() < 1e-6)
    const nodeSpeed = (0.5 * impulse) / dt
    assert.ok(Math.abs(nodeSpeed - 2 * spin.z) < 1e-5)
    const loss = 4 * (9 - spin.lengthSq()) - nodeSpeed ** 2
    assert.ok(Math.abs(loss - 18) < 1e-4)
  })
