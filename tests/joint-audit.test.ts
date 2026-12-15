import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { openPhysics, evaluate, type JointSolve, verifyJointSolves, jointSource } from '../src/sdk.js'
import dial from '../examples/dial-catch.json' with { type: 'json' }
import weight from '../examples/counterweight.json' with { type: 'json' }
import scene from '../examples/glancing.json' with { type: 'json' }

const enabled = { skip: !process.env.TEST_LEAN }
const game = evaluate({ ...dial, physics: { ...dial.physics, backend: 'native' } })
async function observe(frame: typeof game, steps = 1) {
  const samples: JointSolve[] = []
  const world = await openPhysics(frame, { onJointSolve: (s) => samples.push(s) })
  try {
    if (frame === game) world.setMotorTarget('slide', 20)
    for (let i = 0; i < steps; i++) world.step()
    return { samples, state: world.jointState(), transforms: world.transforms() }
  } finally {
    world.free()
  }
}

test('joint evidence is deterministic and requires every dynamic endpoint', async () => {
  const { samples, state, transforms } = await observe(game)
  assert.equal(samples.length, 2)
  assert.deepEqual((await observe(game)).samples, samples)
  const world = await openPhysics(game)
  try {
    world.setMotorTarget('slide', 20)
    world.step()
    assert.deepEqual(world.jointState(), state)
    assert.deepEqual(world.transforms(), transforms)
  } finally {
    world.free()
  }
  const missing = structuredClone(samples)
  missing[0].bodies.pop()
  await assert.rejects(jointSource(missing), /dynamic endpoint/)
  await assert.rejects(openPhysics(evaluate(dial), { onJointSolve: () => {} }), /native joints/)
})
test(
  'joint effort and momentum reject independent corruption in a shared mechanism',
  enabled,
  async () => {
    const { samples } = await observe(game)
    assert.equal((await verifyJointSolves(samples)).status, 'verified')
    for (const change of ['spin', 'drive', 'arm']) {
      const mutated = structuredClone(samples)
      const s = mutated[1]
      const hinge = s.joints.find((j) => j.type === 'hinge')!
      if (change === 'drive') hinge.drive += 1
      else if (change === 'arm') hinge.armB[0] += 2
      else s.bodies[0].after.spin[2] += 1
      const result = await verifyJointSolves(mutated)
      assert.equal(result.status, 'rejected', JSON.stringify(result))
      if (result.status === 'rejected') {
        assert.equal(result.failedCheck, change === 'drive' ? 'joint' : 'jointBody')
        assert.equal(result.failedSample, 1)
      }
    }
  },
)
test('joint balance reconstructs compound inertia for fixed and ball mounts', enabled, async () => {
  const observations: JointSolve[] = []
  for (const type of ['ball', 'fixed']) {
    const physics = structuredClone(weight.physics)
    if (type === 'fixed')
      Object.assign(physics.bodies.beam.compound, { ball: { shape: 'sphere', densityScale: 0.375 } })
    const frame = evaluate({
      ...weight,
      physics: {
        ...physics,
        joints: { mount: { a: 'beam', b: 'hook', type, anchorA: [2, 0, 0] } },
      },
    })
    const { samples } = await observe(frame)
    const parts = samples[0].bodies[0].assembly!.parts
    assert.equal(parts.length, 3)
    assert.equal(
      parts.find((p) => p.name === 'ball')!.densityScale,
      type === 'fixed' ? 0.375 : undefined,
    )
    observations.push(...samples)
  }
  const result = await verifyJointSolves(observations)
  assert.equal(result.status, 'verified', JSON.stringify(result))
})
test('external stop impulses balance a loaded slider and cannot be dropped', enabled, async () => {
  const box = { shape: 'box', dimensions: [2, 2, 2], material: 'blue' }
  const frame = evaluate({
    ...scene,
    parts: {
      base: { ...box, position: [-4, 0, 0] },
      link: { ...box, position: [0, 0, 0] },
      wall: { ...box, position: [2, 0, 0] },
    },
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      bodies: {
        base: { shape: 'box', type: 'fixed' },
        wall: { shape: 'box', type: 'fixed' },
        link: { shape: 'box', type: 'dynamic' },
      },
      joints: {
        drive: {
          type: 'slider',
          a: 'base',
          b: 'link',
          axis: [1, 0, 0],
          motor: { velocity: 2, damping: 200, maxEffort: 100 },
        },
      },
    },
  })
  const { samples } = await observe(frame)
  const body = samples[0].bodies[0]
  assert.ok(body.contactLinear[0] < -0.1)
  const result = await verifyJointSolves(samples)
  assert.equal(result.status, 'verified', JSON.stringify(result))
  body.contactLinear.fill(0)
  assert.equal((await verifyJointSolves(samples)).status, 'rejected')
})

test('a disabled support excludes only its own mount and disconnected endpoint', async (t) => {
  const samples: JointSolve[] = []
  const frame = evaluate({
    ...dial,
    parts: { ...dial.parts, extra: { ...dial.parts.rider, position: [200, 0, 0] } },
    physics: {
      ...dial.physics,
      backend: 'native',
      bodies: { ...dial.physics.bodies, extra: dial.physics.bodies.rider },
      joints: { ...dial.physics.joints, extraMount: { a: 'hub', b: 'extra', type: 'fixed' } },
    },
  })
  const world = await openPhysics(frame, { onJointSolve: (s) => samples.push(s) })
  t.after(() => world.free())
  world.enable('hub', false)
  world.step()
  assert.ok(samples.length > 0)
  assert.deepEqual(
    samples[0].joints.map((j) => j.name),
    ['slide'],
  )
  assert.ok(!samples[0].bodies.some((b) => b.name === 'extra'))
  await jointSource(samples)
})

test(
  'opposing drive and travel limit impulses on two free bodies survive reconstruction',
  enabled,
  async () => {
    const frame = evaluate({
      ...scene,
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        bodies: {
          left: { type: 'dynamic', shape: 'sphere', mass: 2 },
          right: { type: 'dynamic', shape: 'sphere', mass: 1 },
        },
        joints: {
          rail: {
            type: 'slider',
            a: 'left',
            b: 'right',
            axis: [1, 0, 0],
            limits: [-1, 0],
            motor: { velocity: 10, damping: 50, maxEffort: 100 },
          },
        },
      },
    })
    const { samples } = await observe(frame)
    const row = samples[0].joints[0]
    assert.ok(row.drive > 0 && row.limit < 0)
    assert.equal(samples[0].bodies.length, 2)
    const result = await verifyJointSolves(samples)
    assert.equal(result.status, 'verified', JSON.stringify(result))
    row.limit = 0
    assert.equal((await verifyJointSolves(samples)).status, 'rejected')
  },
)

function rail(upper: number, velocity: number, maxEffort = 10000) {
  return evaluate({
    ...scene,
    physics: {
      backend: 'native',
      dt: 1 / 120,
      gravity: [0, 0, 0],
      bodies: {
        left: { type: 'fixed', shape: 'sphere' },
        right: { type: 'dynamic', shape: 'sphere', mass: 2 },
      },
      joints: {
        rail: {
          type: 'slider',
          a: 'left',
          b: 'right',
          axis: [1, 0, 0],
          limits: [-1, upper],
          motor: { velocity, damping: 50, maxEffort },
        },
      },
    },
  })
}

test('native drive and stop use the same constrained speed including predictive braking', async () => {
  for (const [upper, speed] of [
    [0, 0],
    [0.001, 0.12],
  ]) {
    const result = await observe(rail(upper, 10))
    const row = result.samples[0].joints[0]
    assert.ok(Math.abs(result.state.rail.speedMmS! - speed) < 1e-12)
    // 2 kg constrained to pure translation. The stop leaves exactly enough
    // speed to reach the boundary during the next interval.
    assert.ok(Math.abs(row.drive - (2 * 50 * (10 - speed)) / 120) < 1e-11)
    assert.ok(Math.abs(row.limit - (2 * speed - row.drive)) < 1e-11)
  }
  const reverse = await observe(rail(0, -10))
  assert.ok(reverse.state.rail.speedMmS! < 0)
  assert.equal(reverse.samples[0].joints[0].limit, 0)
})

test(
  'control checks catch balanced substitutions, wrong boundaries and stale commands',
  enabled,
  async () => {
    const { samples } = await observe(rail(0, 10))
    const row = samples[0].joints[0]
    const predictive = await observe(rail(0.001, 10))
    const limited = await observe(rail(0, 10, 1))
    const result = await verifyJointSolves([...samples, ...predictive.samples, ...limited.samples])
    assert.equal(result.status, 'verified', JSON.stringify(result))
    for (const corruption of ['cancel', 'boundary', 'target']) {
      const changed = structuredClone(samples)
      const r = changed[0].joints[0]
      if (corruption === 'cancel') {
        r.drive /= 2
        r.limit /= 2
        assert.equal(r.drive + r.limit, row.drive + row.limit)
      } else if (corruption === 'boundary') r.control!.limits![1] = 0.1
      else r.control!.target = -10
      const rejected = await verifyJointSolves(changed)
      assert.equal(rejected.status, 'rejected', JSON.stringify(rejected))
      if (rejected.status === 'rejected') assert.equal(rejected.failedCheck, 'jointControl')
    }
    delete row.control
    await assert.rejects(jointSource(samples), /joint control/)
  },
)

test(
  'live position targets are captured and verified against the actual coupled motion',
  enabled,
  async () => {
    const { samples } = await observe(game)
    const slide = samples[0].joints.find((j) => j.name === 'slide')!
    assert.equal(slide.control!.target, 20)
    slide.control!.target = 0
    const rejected = await verifyJointSolves(samples)
    assert.equal(rejected.status, 'rejected', JSON.stringify(rejected))
    if (rejected.status === 'rejected') assert.equal(rejected.failedCheck, 'jointControl')
  },
)

test('long hinge arms retain the parallel axis response when translation cancels spin', async () => {
  for (const length of [10, 1000, 10000]) {
    const frame = evaluate({
      ...scene,
      parts: {
        left: { ...scene.parts.left, position: [0, 0, 0] },
        right: { ...scene.parts.right, shape: 'box', dimensions: [1, 2, 3], position: [length, 0, 0] },
      },
      physics: {
        backend: 'native',
        dt: 1 / 120,
        gravity: [0, 0, 0],
        bodies: {
          left: { type: 'fixed', shape: 'sphere' },
          right: { type: 'dynamic', shape: 'box', mass: 1 },
        },
        joints: {
          pivot: {
            type: 'hinge',
            axis: [0, 0, 1],
            a: 'left',
            b: 'right',
            motor: { velocity: 1, damping: 120, maxEffort: 120 },
          },
        },
      },
    })
    const { samples, state } = await observe(frame)
    const response = samples[0].joints[0].control!.inverseMass
    assert.ok(Math.abs(response * (length ** 2 + 5 / 12) - 1) < 1e-12, String(response))
    assert.equal(samples[0].joints[0].drive, 1)
    assert.ok(Math.abs(state.pivot.speedRadS! * (length ** 2 + 5 / 12) - 1) < 1e-12)
  }
})

test('inactive axial drives still require the correct two-body inertia', enabled, async () => {
  const samples: JointSolve[] = []
  for (const type of ['hinge', 'slider']) {
    for (const dynamic of [false, true]) {
      for (const reverse of [false, true]) {
        const frame = evaluate({
          ...weight,
          physics: {
            backend: 'native',
            gravity: [0, 0, 0],
            bodies: {
              beam: weight.physics.bodies.beam,
              hook: dynamic
                ? { shape: 'sphere', type: 'dynamic', mass: 0.3 }
                : weight.physics.bodies.hook,
            },
            joints: {
              mount: {
                type,
                axis: [1, 2, 3],
                anchorA: [2, -0.4, 1],
                a: reverse ? 'hook' : 'beam',
                b: reverse ? 'beam' : 'hook',
              },
            },
          },
        })
        const observation = (await observe(frame)).samples[0]
        assert.equal(observation.joints[0].drive, 0)
        assert.equal(observation.joints[0].limit, 0)
        samples.push(observation)
      }
    }
  }
  const result = await verifyJointSolves(samples)
  assert.equal(result.status, 'verified', JSON.stringify(result))
  // Neither the motor law nor actual body momentum constrains the response at rest.
  for (const i of [2, 7]) {
    const changed = structuredClone(samples[i])
    changed.joints[0].control!.inverseMass *= 1.001
    const rejected = await verifyJointSolves([changed])
    assert.equal(rejected.status, 'rejected', JSON.stringify(rejected))
    if (rejected.status === 'rejected') assert.equal(rejected.failedCheck, 'jointInertia')
  }
})

test('mount evidence binds shared poses and cannot silently downgrade', async () => {
  const { samples } = await observe(game)
  const row = samples[0].joints[0]
  const mounts = row.mounts!
  mounts[row.dynamicA ? 0 : 1].orientation[0] += 0.01
  await assert.rejects(jointSource(samples), /Inconsistent joint pose/)
  delete row.mounts
  await assert.rejects(jointSource(samples), /joint mounts/)
  for (const sample of samples)
    for (const joint of sample.joints) {
      delete joint.mounts
      delete joint.setup
    }
  assert.doesNotMatch(await jointSource(samples, 2), /Joint.mounted/)
})

test('Lean rejects substituted travel, twist and mount offsets at rest', enabled, async () => {
  for (const type of ['hinge', 'slider']) {
    const frame = evaluate({
      ...scene,
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        bodies: {
          left: { type: 'fixed', shape: 'sphere' },
          right: { type: 'dynamic', shape: 'sphere', mass: 1 },
        },
        joints: { bearing: { type, a: 'left', b: 'right', axis: [1, 0, 0] } },
      },
    })
    const { samples } = await observe(frame)
    const row = samples[0].joints[0]
    assert.equal(row.drive, 0)
    assert.equal((await verifyJointSolves(samples)).status, 'verified')
    if (type === 'hinge') {
      const cases = [-Math.PI, -2.4, 1.3, Math.PI].map((angle) => {
        const sample = structuredClone(samples[0])
        const joint = sample.joints[0]
        joint.control!.coordinate = angle
        joint.mounts![0].orientation = [Math.sin(angle / 2), 0, 0, -Math.cos(angle / 2)]
        return sample
      })
      const wrapped = await verifyJointSolves(cases)
      assert.equal(wrapped.status, 'verified', JSON.stringify(wrapped))
      cases[0].joints[0].mounts![0].orientation = [0, 1, 0, 0]
      const singular = await verifyJointSolves([cases[0]])
      assert.equal(singular.status, 'rejected')
      if (singular.status === 'rejected') assert.equal(singular.failedCheck, 'jointGeometry')
    }
    // Translate both local anchors together. The arms and coordinates
    // remain consistent with each other and the idle momentum balance.
    const shifted = structuredClone(samples)
    const reaction = shifted[0].joints[0]
    for (const arm of [reaction.armA, reaction.armB, ...reaction.mounts!.map((m) => m.offset)])
      arm[0] += 0.01
    const rejected = await verifyJointSolves(shifted)
    assert.equal(rejected.status, 'rejected', JSON.stringify(rejected))
    if (rejected.status === 'rejected') assert.equal(rejected.failedCheck, 'jointSetup')
    for (const change of ['coordinate', 'offset']) {
      const copy = structuredClone(samples)
      const joint = copy[0].joints[0]
      if (change === 'coordinate') joint.control!.coordinate += 0.01
      else joint.mounts![1].offset[0] += 0.01
      const result = await verifyJointSolves(copy)
      assert.equal(result.status, 'rejected', JSON.stringify(result))
      if (result.status === 'rejected') assert.equal(result.failedCheck, 'jointGeometry')
    }
  }
})

test('axial mounts preserve near-antiparallel directions and their sign', async () => {
  const records: JointSolve[] = []
  for (const axis of [
    [-1, 0, 0],
    [-1, 1e-7, 0],
    [-1, 1e-9, -1e-8],
    [-2, -1e-5, 2e-7],
  ]) {
    const frame = evaluate({
      ...scene,
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        bodies: {
          left: { type: 'fixed', shape: 'sphere' },
          right: { type: 'dynamic', shape: 'sphere', mass: 1 },
        },
        joints: { bearing: { type: 'hinge', a: 'left', b: 'right', axis } },
      },
    })
    const { samples } = await observe(frame)
    const direction = samples[0].joints[0].axis
    assert.ok(Math.hypot(...axis.map((x, i) => x / Math.hypot(...axis) - direction[i])) < 1e-14)
    records.push(samples[0])
  }
  if (!process.env.TEST_LEAN) return
  const result = await verifyJointSolves(records)
  assert.equal(result.status, 'verified', JSON.stringify(result))
  records[0].joints[0].setup!.axis = [1, 0, 0]
  const reversed = await verifyJointSolves([records[0]])
  assert.equal(reversed.status, 'rejected')
  if (reversed.status === 'rejected') assert.equal(reversed.failedCheck, 'jointSetup')
})

test('compound hinge retains small transverse offsets on long arms', async () => {
  const part = (x: number, y: number) => ({ ...scene.parts.right, position: [x, y, 0] })
  const tip = (x: number, y: number) => ({ ...part(x, y), parent: 'core' })
  const frame = evaluate({
    ...scene,
    parts: {
      core: part(0, 0),
      base: part(0, 0),
      a: tip(10000, 0.01),
      b: tip(10000, -0.01),
      c: tip(-10000, 0.01),
      d: tip(-10000, -0.01),
    },
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      bodies: {
        core: {
          type: 'dynamic',
          shape: 'sphere',
          mass: 5,
          compound: { a: 'sphere', b: 'sphere', c: 'sphere', d: 'sphere' },
        },
        base: { type: 'fixed', shape: 'sphere' },
      },
      joints: { bearing: { a: 'base', b: 'core', type: 'hinge', axis: [1, 0, 0] } },
    },
  })
  const { samples } = await observe(frame)
  const body = samples[0].bodies[0]
  const assembly = body.assembly!
  // Five 1 kg unit spheres. Only the four tips contribute an offset.
  const moment = (5 * 2) / 5 + 4 * 0.01 ** 2
  assert.ok(Math.abs(assembly.inertiaKgMm2[0] - moment) < 1e-14)
  assert.ok(Math.abs(samples[0].joints[0].control!.inverseMass * moment - 1) < 1e-14)
  if (process.env.TEST_LEAN) {
    const result = await verifyJointSolves(samples)
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
  // Preserve the world-space anchor while shifting the reported local
  // center. Geometry alone cannot distinguish these two placements.
  const placement = samples[0].joints[0].setup!.placements[1]
  placement.center[0] = 1
  placement.origin[0] = -1
  await assert.rejects(jointSource(samples), /compound joint center/)
  placement.center[0] = placement.origin[0] = 0
  assembly.parts.find((p) => p.name === 'a')!.name = 'base'
  await assert.rejects(jointSource(samples), /collider ownership/)
})

function restrictedMount(type: string, first: string, second: string) {
  const body = (axis: string) =>
    axis === 'fixed'
      ? { shape: 'sphere', type: 'fixed' }
      : {
          shape: 'sphere',
          type: 'dynamic',
          velocity: [3, -2, 1],
          ...(axis === 'free' ? {} : { rotationAxis: axis }),
        }
  const axial = type === 'slider' || type === 'hinge'
  return evaluate({
    ...scene,
    physics: {
      backend: 'native',
      gravity: [0, 0, 0],
      bodies: { left: body(first), right: body(second) },
      joints: {
        mount: {
          type,
          a: 'left',
          b: 'right',
          anchorA: [0.5, 0.2, 1],
          ...(axial
            ? {
                axis: type === 'hinge' ? [0, 0, 1] : [1, 0, 0],
                motor: { velocity: 1, damping: 20, maxEffort: 100 },
              }
            : {}),
        },
      },
    },
  })
}

test('redundant angular locks preserve the independent joint motions', async () => {
  for (const [kind, a, b] of [
    ['slider', 'locked', 'locked'],
    ['slider', 'fixed', 'z'],
    ['fixed', 'z', 'z'],
    ['hinge', 'fixed', 'z'],
  ] as const) {
    const frame = restrictedMount(kind, a, b)
    const { samples, transforms } = await observe(frame, 120)
    const world = await openPhysics(frame)
    try {
      for (let i = 0; i < 120; i++) world.step()
      assert.deepEqual(world.transforms(), transforms)
      for (const body of samples.at(-1)!.bodies) {
        assert.equal(body.after.spin[0], 0)
        assert.equal(body.after.spin[1], 0)
      }
      if (kind === 'slider')
        assert.ok(Math.abs(samples[0].joints[0].control!.inverseMass - (a === 'fixed' ? 1 : 2)) < 1e-10)
      if (kind === 'hinge') {
        // One kg sphere of radius 1, offset from the world Z hinge.
        const moment = 0.4 + 0.35 ** 2 + 2.199 ** 2
        assert.ok(Math.abs(samples[0].joints[0].control!.inverseMass * moment - 1) < 1e-10)
        assert.ok(Math.abs(world.motion('right').spinRadS[2]) > 0.1)
      }
    } finally {
      world.free()
    }
  }
  await assert.rejects(observe(restrictedMount('hinge', 'locked', 'x')), /Hinge axis blocked/)
})

test('joint proofs cover all mount types and both orders of constrained bodies', enabled, async () => {
  const results: JointSolve[] = []
  for (const [kind, a, b] of [
    ['slider', 'z', 'x'],
    ['slider', 'z', 'z'],
    ['slider', 'locked', 'locked'],
    ['hinge', 'z', 'x'],
    ['hinge', 'free', 'x'],
    ['hinge', 'free', 'locked'],
    ['hinge', 'z', 'free'],
    ['hinge', 'z', 'fixed'],
    ['hinge', 'z', 'z'],
    ['fixed', 'locked', 'locked'],
    ['ball', 'fixed', 'z'],
  ]) {
    const { samples } = await observe(restrictedMount(kind, a, b), 180)
    results.push(samples.at(-1)!)
  }
  const verdict = await verifyJointSolves(results)
  assert.equal(verdict.status, 'verified', JSON.stringify(verdict))
})

test('joint certificates bind constrained inertia and world reaction separately', async () => {
  const { samples } = await observe(restrictedMount('hinge', 'z', 'z'))
  const sample = samples[0]
  assert.ok(Math.hypot(...sample.bodies[0].reactionKgMm2S!) > 1e-6)
  await assert.rejects(jointSource(samples, 4), /rotation reaction/)
  const broken = structuredClone(sample)
  delete broken.bodies[0].reactionKgMm2S
  await assert.rejects(jointSource([broken]), /rotation reaction/)
  if (!process.env.TEST_LEAN) return
  for (const field of ['inertia', 'moment', 'forbidden']) {
    const bad = structuredClone(sample)
    const body = bad.bodies[0]
    if (field === 'inertia') bad.joints[0].control!.inverseMass *= 1.001
    else if (field === 'moment') body.reactionKgMm2S![0] += 1
    else {
      // Preserve the full angular balance while injecting an inadmissible reaction.
      body.reactionKgMm2S![2] += 1
      body.contactAngular[2] -= 1
    }
    const verdict = await verifyJointSolves([bad])
    assert.ok(verdict.status === 'rejected', JSON.stringify(verdict))
    assert.equal(verdict.failedCheck, field === 'inertia' ? 'jointInertia' : 'jointBody')
  }
})

test('rotating mounts refresh joint geometry when a sliding motor changes direction', async (t) => {
  const plain = await openPhysics(game)
  const evidence = await openPhysics(game, { onJointSolve: () => {} })
  t.after(() => {
    plain.free()
    evidence.free()
  })
  for (let tick = 1; tick <= 120; tick++) {
    for (const w of [plain, evidence]) {
      if (tick === 25) w.setMotorTarget('slide', 17)
      if (tick === 75) w.setMotorTarget('slide', 0)
      w.step()
    }
    assert.deepEqual(plain.jointState(), evidence.jointState())
    assert.deepEqual(plain.transforms(), evidence.transforms())
    if (tick === 74) assert.ok(plain.jointState().slide.travelMm! > 14)
  }
  assert.ok(plain.jointState().sweep.angleRad! > 0.5)
  assert.ok(plain.jointState().slide.travelMm! < 3)
})
