import './isolated.js'
import { readFile } from 'node:fs/promises'
import { jointPacket } from '../src/physics/joint-packet.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, refinePhysics } from '../src/sdk.js'
import trip from '../examples/return-trip.json' with { type: 'json' }
import recording from '../examples/replays/return-trip.json' with { type: 'json' }
import dial from '../examples/dial-catch.json' with { type: 'json' }
import { verifyOfflineWin } from './offline-win.js'

function slider(motorStepLimit?: number, overrides: object = {}) {
  return evaluate({
    ...trip,
    physics: { ...trip.physics, dt: 1 / 30, substeps: 1, motorStepLimit, ...overrides },
  })
}

test('native velocity motor converges to unloaded exponential response at the same game rate', async (t) => {
  const peaks = []
  for (const limit of [undefined, 0.2, 0.1, 0.05]) {
    const w = await openPhysics(slider(limit))
    t.after(() => w.free())
    let peak = 0
    for (let i = 1; i <= 7; i++) {
      w.step()
      const seconds = i / 30
      // v' = 60(32 - v), x(0) = v(0) = 0.
      const expected = 32 * (seconds + Math.expm1(-60 * seconds) / 60)
      peak = Math.max(peak, Math.abs(w.jointState().shuttle.travelMm! - expected))
    }
    peaks.push(peak)
    if (limit) assert.equal(w.diagnostics()!.substeps, (7 * 2) / limit)
    else assert.equal(w.diagnostics()!.motorExtraSteps, undefined)
  }
  assert.ok(peaks[0] > 0.8 && peaks[1] < 0.11 && peaks[2] < 0.054 && peaks[3] < 0.027)
  const watch = {
    joint: 'shuttle',
    metric: 'travelMm',
    at: 6,
    direction: 'rising',
    sampling: 'solver',
  } as const
  const result = await refinePhysics(slider(0.1), 10, [watch])
  const timing = result.jointResults![0].firstTiming!
  assert.equal(timing.windows.length, 4)
  assert.equal(timing.minSpreadSeconds, 0)
  assert.ok(Math.abs(timing.maxSpreadSeconds - 0.0025) < 1e-12)
})

test('position hinge uses stiffness even with low damping and pauses refinement while disabled', async (t) => {
  const { hub, hand } = dial.physics.bodies
  const frame = evaluate({
    ...dial,
    game: undefined,
    parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
    physics: {
      backend: 'native',
      dt: 1 / 30,
      gravity: [0, 0, 0],
      motorStepLimit: 0.025,
      bodies: { hub, hand: { ...hand, ccd: false } },
      joints: {
        shaft: {
          type: 'hinge',
          axis: [0, 0, 1],
          a: 'hub',
          b: 'hand',
          motor: { position: 0, settleSpeed: 0.01, stiffness: 3600, damping: 0.001, maxEffort: 1e9 },
        },
      },
    },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  w.enable('hand', false)
  w.step()
  assert.equal(w.diagnostics()!.substeps, 1)
  w.enable('hand', true)
  w.step()
  assert.equal(w.diagnostics()!.motorRelaxedIntervals, 1)
  assert.equal(w.diagnostics()!.substeps, 2)
  w.setMotorTarget('shaft', 1)
  w.step()
  assert.equal(w.diagnostics()!.motorExtraSteps, 79)
  assert.equal(w.diagnostics()!.substeps, 82)
  const angle = w.jointState().shaft.angleRad!
  assert.ok(Math.abs(angle - (1 - Math.cos(2))) < 0.04, String(angle))
})

test('refinement preserves motor effort budget over the original tick', async (t) => {
  const joint = trip.physics.joints.shuttle
  const frame = slider(0.1, {
    joints: { shuttle: { ...joint, motor: { ...joint.motor, maxEffort: 30 } } },
  })
  const w = await openPhysics(frame)
  t.after(() => w.free())
  w.step()
  assert.ok(Math.abs(w.jointState().shuttle.speedMmS! - 1) < 1e-9)
  w.setMotorTarget('shuttle', -32)
  w.step()
  assert.ok(Math.abs(w.jointState().shuttle.speedMmS!) < 1e-9)
})

test('motor sampling validates backend, motor presence and solver budget', async (t) => {
  assert.throws(() => slider(0.1, { backend: 'rapier' }), /requires native/)
  assert.throws(() => slider(0.1, { joints: undefined }), /requires a motorized joint/)
  assert.throws(() => slider(0))
  const w = await openPhysics(slider(0.001))
  t.after(() => w.free())
  assert.throws(() => w.step(), /512 subdivisions/)
})

test('joint evidence replays every extra motor solve in authored time', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: slider(0.5, { substeps: 2 }).scene,
    label: 'Motor evidence',
  })
  const { jointCertificate: proof } = await studio.call('simulate', {
    revision,
    steps: 1,
    jointCertificate: { tick: 1 },
  })
  assert.ok(proof)
  const { packetId, sha256 } = proof
  const result = await studio.call('verify_joints', { packetId, sha256, check: !!process.env.TEST_LEAN })
  assert.equal(result.sceneReplayed, true)
  assert.equal(result.solves, 4)
  assert.equal(result.intervalChecks, 4)
  assert.equal(result.tickSeconds, 1 / 30)
  const packet = JSON.parse(await readFile(proof.observations, 'utf8'))
  const removed = structuredClone(packet)
  removed.clock.pop()
  removed.samples.pop()
  await assert.rejects(jointPacket(JSON.stringify(removed)), /Incomplete joint subdivision timing/)
  const repeated = structuredClone(packet)
  repeated.clock[1] = repeated.clock[0]
  await assert.rejects(jointPacket(JSON.stringify(repeated)), /Invalid joint subdivision timing/)
  const short = structuredClone(packet)
  short.samples[0].seconds /= 2
  await assert.rejects(jointPacket(JSON.stringify(short)), /duration mismatch/)
  const legacy = {
    ...packet,
    version: 7,
    drift: undefined,
    tickSeconds: undefined,
    clock: packet.clock.map(({ tick, substep }: { tick: number; substep: number }) => ({
      tick,
      substep,
    })),
  }
  const old = await jointPacket(JSON.stringify(legacy))
  assert.equal((await old.report(false)).intervalChecks, undefined)
  assert.ok(!old.source.includes('theorem jointClock'))
  await assert.rejects(jointPacket(JSON.stringify({ ...legacy, version: 11 })), /interval timing/)
  assert.equal(result.status, process.env.TEST_LEAN ? 'verified' : 'unchecked')
})

test(
  'offline game uses the refined native motor clock',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, adaptiveSlider(0.01, { dt: 1 / 120, substeps: 2 }, true), recording)
  },
)

function adaptiveSlider(settleSpeed = 0.01, overrides: object = {}, predictTravel = false) {
  const joint = trip.physics.joints.shuttle
  return slider(0.1, {
    joints: { shuttle: { ...joint, motor: { ...joint.motor, settleSpeed, predictTravel } } },
    ...overrides,
  })
}

test('settled velocity motor reduces work and resumes full resolution on a new command or impulse', async (t) => {
  const adaptive = await openPhysics(adaptiveSlider())
  const fixed = await openPhysics(slider(0.1))
  t.after(() => {
    adaptive.free()
    fixed.free()
  })
  let peak = 0
  for (let tick = 1; tick <= 60; tick++) {
    fixed.step()
    adaptive.step()
    peak = Math.max(
      peak,
      Math.abs(fixed.jointState().shuttle.travelMm! - adaptive.jointState().shuttle.travelMm!),
    )
  }
  assert.ok(peak < 0.00004)
  assert.equal(fixed.diagnostics()!.substeps, 1200)
  assert.equal(adaptive.diagnostics()!.substeps, 210)
  assert.equal(adaptive.diagnostics()!.motorRelaxedIntervals, 55)
  adaptive.impulse('car', [-4, 0, 0])
  adaptive.step()
  assert.equal(adaptive.diagnostics()!.substeps, 230)
  for (let i = 0; i < 5; i++) adaptive.step()
  const before = adaptive.diagnostics()!
  assert.ok(before.motorRelaxedIntervals! > 55)
  adaptive.setMotorTarget('shuttle', -32)
  adaptive.step()
  assert.equal(adaptive.diagnostics()!.substeps - before.substeps, 20)
  assert.ok(adaptive.jointState().shuttle.speedMmS! < 0)
})

test('settling keeps refinement for loaded motors without prediction and near a travel stop', async (t) => {
  const loaded = await openPhysics(adaptiveSlider(0.01, { gravity: [0.01, 0, 0] }))
  const free = await openPhysics(adaptiveSlider())
  t.after(() => {
    loaded.free()
    free.free()
  })
  for (let i = 0; i < 75; i++) {
    loaded.step()
    free.step()
  }
  assert.equal(loaded.diagnostics()!.motorRelaxedIntervals, 0)
  assert.ok(free.jointState().shuttle.travelMm! > 79)
  const before = free.diagnostics()!.substeps
  free.step()
  assert.equal(free.diagnostics()!.substeps - before, 20)
  assert.ok(free.jointState().shuttle.travelMm! <= 80 + 1e-9)
})

test('settling needs an explicit speed tolerance and the native step limit', () => {
  assert.throws(() => adaptiveSlider(0))
  assert.throws(
    () => adaptiveSlider(0.01, { motorStepLimit: undefined }),
    /settleSpeed requires motorStepLimit/,
  )
  assert.throws(() => adaptiveSlider(0.01, { backend: 'rapier' }), /requires native/)
})

test('relaxed and full intervals reproduce across joint certificate replay', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const frame = adaptiveSlider(0.01, { substeps: 2, dt: 1 / 120 }, true)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: frame.scene,
    label: 'Settling',
  })
  const { jointCertificate: proof } = await studio.call('simulate', {
    revision,
    steps: 18,
    jointCertificate: { tick: 17, throughTick: 18 },
  })
  assert.ok(proof)
  const { packetId, sha256 } = proof
  const verified = await studio.call('verify_joints', {
    packetId,
    sha256,
    check: !!process.env.TEST_LEAN,
  })
  assert.equal(verified.sceneReplayed, true)
  assert.equal(verified.solves, 8)
  assert.equal(verified.status, process.env.TEST_LEAN ? 'verified' : 'unchecked')
})

test('reusing a joint pose preserves fresh motor and stop impulses after holds, reversals and resets', async (t) => {
  const frame = adaptiveSlider()
  const plain = await openPhysics(frame)
  const observed = await openPhysics(frame, { onJointSolve: () => {}, energy: true })
  const worlds = [plain, observed]
  t.after(() => worlds.forEach((w) => w.free()))
  for (let tick = 1; tick <= 108; tick++) {
    for (const w of worlds) {
      if (tick === 84) w.setMotorTarget('shuttle', -32)
      if (tick === 91) w.reset('car')
      if (tick === 98) w.setMotorTarget('shuttle', 32)
      if (tick === 104) w.impulse('car', [-6, 0, 0])
      w.step()
    }
    assert.deepEqual(plain.jointState(), observed.jointState())
    assert.deepEqual(plain.transforms(), observed.transforms())
    if (tick === 83) assert.ok(plain.jointState().shuttle.travelMm! > 79.99)
    if (tick === 90) assert.ok(plain.jointState().shuttle.travelMm! < 76)
    if (tick === 97) assert.equal(plain.jointState().shuttle.travelMm, 0)
  }
  assert.ok(plain.jointState().shuttle.travelMm! > 8)
})

test('predicted drift reduces travel lag without changing the motor impulse or work', async (t) => {
  const predicted = await openPhysics(adaptiveSlider(0.01, {}, true), { energy: true })
  const ordinary = await openPhysics(adaptiveSlider(), { energy: true })
  t.after(() => {
    predicted.free()
    ordinary.free()
  })
  let peak = 0
  for (let i = 1; i <= 60; i++) {
    predicted.step()
    ordinary.step()
    const x = 32 * (i / 30 + Math.expm1(-2 * i) / 60)
    peak = Math.max(peak, Math.abs(predicted.jointState().shuttle.travelMm! - x))
    assert.equal(predicted.jointState().shuttle.speedMmS, ordinary.jointState().shuttle.speedMmS)
    assert.equal(predicted.energy()!.motorWorkJ, ordinary.energy()!.motorWorkJ)
  }
  assert.ok(peak < 0.0071)
  assert.equal(predicted.diagnostics()!.substeps, ordinary.diagnostics()!.substeps)
})

for (const predictTravel of [true, 'exponential'] as const)
  test(`predicted hinge motion respects a capped constant torque from rest (${predictTravel})`, async (t) => {
    const { hub, hand } = dial.physics.bodies
    const [width, height] = dial.parts.hand.dimensions
    const inertia = (hand.mass * (width ** 2 + height ** 2)) / 12
    const frame = evaluate({
      ...dial,
      game: undefined,
      parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
      physics: {
        backend: 'native',
        dt: 1 / 30,
        gravity: [0, 0, 0],
        bodies: { hub, hand: { ...hand, ccd: false } },
        joints: {
          shaft: {
            type: 'hinge',
            axis: [0, 0, 1],
            a: 'hub',
            b: 'hand',
            motor: { velocity: 20, damping: 60, predictTravel, maxEffort: inertia * 6 },
          },
        },
      },
    })
    const w = await openPhysics(frame, { energy: true })
    t.after(() => w.free())
    for (let i = 1; i <= 10; i++) {
      w.step()
      const { angleRad, speedRadS } = w.jointState().shaft
      assert.ok(Math.abs(angleRad! - 3 * (i / 30) ** 2) < 1e-10)
      assert.ok(Math.abs(speedRadS! - (6 * i) / 30) < 1e-10)
      assert.ok(Math.abs(w.energy()!.motorWorkJ - (inertia * speedRadS! ** 2) / 2e6) < 1e-12)
    }
  })

for (const predictTravel of [true, 'exponential'] as const)
  for (const contactTiming of [undefined, 'entry'])
    test(
      'motor prediction from rest holds against a thin obstacle with ' +
        (contactTiming ?? 'default') +
        ' CCD (' +
        predictTravel +
        ')',
      async (t) => {
        const { car } = trip.parts
        const { shuttle } = trip.physics.joints
        const frame = evaluate({
          ...trip,
          game: undefined,
          parts: {
            ...trip.parts,
            car: { ...car, dimensions: [0.2, 2, 2] },
            wall: { ...car, position: [-39.45, 0, 3.5], dimensions: [0.1, 4, 4] },
          },
          physics: {
            ...trip.physics,
            dt: 1 / 30,
            substeps: 1,
            contactTiming,
            bodies: { ...trip.physics.bodies, wall: { type: 'fixed', shape: 'box' } },
            joints: { shuttle: { ...shuttle, motor: { ...shuttle.motor, predictTravel } } },
          },
        })
        const w = await openPhysics(frame)
        t.after(() => w.free())
        for (let i = 0; i < 4; i++) {
          w.step()
          assert.deepEqual(w.contacts(), [['car', 'wall']])
          assert.ok(Math.abs(w.jointState().shuttle.travelMm! - 0.4) < 1e-9)
          assert.ok(Math.abs(w.jointState().shuttle.speedMmS!) < 1e-9)
        }
      },
    )

test('oblique predicted travel shares the drive across unequal dynamic masses', async (t) => {
  const frame = evaluate({
    ...trip,
    game: undefined,
    parts: { ...trip.parts, rail: { ...trip.parts.rail, position: trip.parts.car.position } },
    physics: {
      ...trip.physics,
      dt: 1 / 60,
      substeps: 1,
      motorStepLimit: 0.1,
      bodies: {
        rail: { type: 'dynamic', shape: 'box', mass: 3 },
        car: { type: 'dynamic', shape: 'box', mass: 2 },
      },
      joints: {
        shuttle: {
          type: 'slider',
          a: 'rail',
          b: 'car',
          axis: [0.6, 0.8, 0],
          motor: { damping: 50, velocity: 25, maxEffort: 10000, predictTravel: true },
        },
      },
    },
  })
  const world = await openPhysics(frame)
  t.after(() => world.free())
  for (let tick = 1; tick <= 60; tick++) {
    world.step()
    const a = world.motion('rail').velocityMmS,
      b = world.motion('car').velocityMmS
    assert.ok(Math.hypot(...a.map((v, k) => 3 * v + 2 * b[k])) < 1e-10)
    const seconds = tick / 60
    const reference = 25 * (seconds + Math.expm1(-50 * seconds) / 50)
    assert.ok(Math.abs(world.jointState().shuttle.travelMm! - reference) < 0.0081)
  }
})

function loadedSlider(
  forceN: number,
  ticks: number,
  settleSpeed?: number,
  maxEffort = trip.physics.joints.shuttle.motor.maxEffort,
) {
  const { shuttle } = trip.physics.joints
  return slider(0.1, {
    forces: [{ target: 'car', start: 1, end: ticks, newtons: [forceN, 0, 0] }],
    joints: {
      shuttle: {
        ...shuttle,
        limits: [-100, 100],
        motor: { ...shuttle.motor, predictTravel: true, settleSpeed, maxEffort },
      },
    },
  })
}

test('a balanced drive holds off both stops without spurious travel or motor work', async (t) => {
  let samples = 0
  const w = await openPhysics(loadedSlider(-1.92, 30), {
    onMotor: (s) => {
      samples++
      assert.ok(Math.abs(s.speedBefore) < 1e-10)
      assert.ok(Math.abs(s.speedBeforeSolve! + 3.2) < 1e-10)
      assert.ok(Math.abs(s.impulse - 3.2) < 1e-10)
    },
  })
  t.after(() => w.free())
  for (let i = 0; i < 30; i++) w.step()
  assert.equal(samples, 600)
  assert.ok(Math.abs(w.jointState().shuttle.travelMm!) < 1e-10)
  assert.ok(Math.abs(w.energy()!.motorWorkJ) < 1e-14)
  assert.ok(Math.abs(w.energy()!.residualJ) < 1e-14)
})

for (const forceN of [-1.2, 0.6])
  test(
    'predicted travel under ' + forceN + ' N follows velocity reversal and force cutoff',
    async (t) => {
      const w = await openPhysics(loadedSlider(forceN, 60))
      t.after(() => w.free())
      let x = 0,
        v = 0
      for (let i = 1; i <= 75; i++) {
        const target = i > 30 ? -32 : 32
        if (i === 31) w.setMotorTarget('shuttle', target)
        // v' = 60 (target - v) + force / mass in mm/s².
        const terminal = target + (i <= 60 ? (1000 * forceN) / 60 : 0)
        const dv = (terminal - v) * -Math.expm1(-60 * w.dt)
        x += terminal * w.dt - dv / 60
        v += dv
        w.step()
        const reading = w.jointState().shuttle
        assert.ok(Math.abs(reading.travelMm! - x) < 0.015)
        assert.ok(Math.abs(reading.speedMmS! - v) < 0.86)
      }
    },
  )

for (const constrained of [false, true])
  test(`an opposing torque holds a motorized hinge with no angular drift (axis constraint ${constrained})`, async (t) => {
    const { hub, hand } = dial.physics.bodies
    const [width, height] = dial.parts.hand.dimensions
    const inertia = (hand.mass * (width ** 2 + height ** 2)) / 12
    const frame = evaluate({
      ...dial,
      game: undefined,
      parts: { ...dial.parts, hand: { ...dial.parts.hand, position: dial.parts.hub.position } },
      physics: {
        backend: 'native',
        dt: 1 / 60,
        motorStepLimit: 0.025,
        gravity: [0, 0, 0],
        bodies: { hub, hand: constrained ? { ...hand, rotationAxis: 'z' } : hand },
        joints: {
          shaft: {
            type: 'hinge',
            axis: [0, 0, 1],
            a: 'hub',
            b: 'hand',
            motor: { velocity: 1, damping: 30, maxEffort: 1e6, predictTravel: true, settleSpeed: 0.001 },
          },
        },
      },
    })
    const w = await openPhysics(frame, { energy: true })
    t.after(() => w.free())
    for (const sign of [-1, 1])
      w.force({
        target: 'hand',
        space: 'local',
        newtons: [0, (-sign * 30 * inertia) / 2000, 0],
        at: { local: [sign, 0, 0] },
        ticks: 60,
      })
    for (let i = 0; i < 60; i++) w.step()
    assert.ok(Math.abs(w.jointState().shaft.angleRad!) < 1e-10)
    assert.ok(Math.abs(w.jointState().shaft.speedRadS!) < 1e-10)
    assert.ok(Math.abs(w.energy()!.motorWorkJ) < 1e-12)
    const held = w.diagnostics()!
    assert.equal(held.motorRelaxedIntervals, constrained ? 60 : 0)
    assert.ok(constrained ? held.substeps < 1200 : held.substeps >= 1200)
    w.step()
    assert.equal(w.diagnostics()!.substeps - held.substeps, 20)
    assert.ok(w.jointState().shaft.speedRadS! > 0.38)
  })

test('a stop reacts to the combined motor and load, then releases on cutoff', async (t) => {
  for (const forceN of [-1.92, -3]) {
    const w = await openPhysics(
      adaptiveSlider(
        0.01,
        { forces: [{ target: 'car', start: 1, end: 3, newtons: [forceN, 0, 0] }] },
        true,
      ),
      { energy: true },
    )
    t.after(() => w.free())
    for (let i = 0; i < 3; i++) {
      w.step()
      assert.ok(Math.abs(w.jointState().shuttle.travelMm!) < 1e-10)
      assert.ok(Math.abs(w.jointState().shuttle.speedMmS!) < 1e-10)
      assert.ok(Math.abs(w.energy()!.motorWorkJ) < 1e-14)
    }
    w.step()
    assert.ok(w.jointState().shuttle.travelMm! > 0.5)
  }
})

test('under load the motor settles at terminal speed and wakes on reversal and cutoff', async (t) => {
  const fixed = await openPhysics(loadedSlider(-1.2, 60))
  const adaptive = await openPhysics(loadedSlider(-1.2, 60, 0.01))
  t.after(() => {
    fixed.free()
    adaptive.free()
  })
  let peak = 0
  for (let tick = 1; tick <= 75; tick++) {
    const before = adaptive.diagnostics()!
    if (tick === 31) for (const w of [fixed, adaptive]) w.setMotorTarget('shuttle', -32)
    for (const w of [fixed, adaptive]) w.step()
    const { travelMm, speedMmS } = adaptive.jointState().shuttle
    peak = Math.max(peak, Math.abs(travelMm! - fixed.jointState().shuttle.travelMm!))
    if (tick === 30) assert.ok(Math.abs(speedMmS! - 12) < 1e-8)
    if (tick === 60) assert.ok(Math.abs(speedMmS! + 52) < 1e-8)
    if (tick === 31 || tick === 61) {
      assert.ok(before.motorRelaxedIntervals! > 0)
      assert.equal(adaptive.diagnostics()!.substeps - before.substeps, 20)
    }
  }
  assert.ok(peak < 0.0001, String(peak))
  assert.ok(adaptive.diagnostics()!.substeps < fixed.diagnostics()!.substeps / 2)
})

test('loaded settling reserves effort for the entire tolerance band', async (t) => {
  // Holding still needs 1920 kg mm/s², plus 60 × 0.01 to cover the band.
  for (const maxEffort of [1920, 1920.5, 1921]) {
    const world = await openPhysics(loadedSlider(-1.92, 3, 0.01, maxEffort))
    t.after(() => world.free())
    for (let i = 0; i < 3; i++) world.step()
    assert.equal(world.diagnostics()!.motorRelaxedIntervals, maxEffort === 1921 ? 3 : 0)
    assert.ok(Math.abs(world.jointState().shuttle.travelMm!) < 1e-10)
  }
})

function exponentialSlider(overrides: object = {}) {
  const { shuttle } = trip.physics.joints
  return slider(undefined, {
    joints: {
      shuttle: {
        ...shuttle,
        limits: [-100, 100],
        motor: { ...shuttle.motor, predictTravel: 'exponential' },
      },
    },
    ...overrides,
  })
}

test('exponential drive integrates reversals and load changes without motor refinement', async (t) => {
  for (const substeps of [1, 4]) {
    const w = await openPhysics(
      exponentialSlider({
        substeps,
        forces: [{ target: 'car', start: 1, end: 30, newtons: [-1.2, 0, 0] }],
      }),
    )
    t.after(() => w.free())
    let x = 0,
      v = 0
    for (let i = 1; i <= 60; i++) {
      if (i === 16) w.setMotorTarget('shuttle', -32)
      const terminal = (i < 16 ? 32 : -32) - (i <= 30 ? 20 : 0)
      const change = (terminal - v) * (1 - Math.exp(-2))
      x += terminal / 30 - change / 60
      v += change
      w.step()
      const { travelMm, speedMmS } = w.jointState().shuttle
      assert.ok(Math.abs(travelMm! - x) < 1e-10)
      assert.ok(Math.abs(speedMmS! - v) < 1e-10)
    }
  }
  assert.throws(() => exponentialSlider({ backend: 'rapier' }), /requires native/)
})

test('exponential motor certificates replay the recorded drive proposal', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: exponentialSlider().scene,
    label: 'Integrated drive',
  })
  const { jointCertificate: proof } = await studio.call('simulate', {
    revision,
    steps: 1,
    jointCertificate: { tick: 1 },
  })
  assert.ok(proof)
  const result = await studio.call('verify_joints', {
    packetId: proof.packetId,
    sha256: proof.sha256,
    check: !!process.env.TEST_LEAN,
  })
  assert.equal(result.version, 15)
  assert.equal(result.sceneReplayed, true)
  assert.equal(result.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(result))
})

test(
  'offline game completes Return Trip with exponential velocity drives',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    const { shuttle } = trip.physics.joints
    const frame = slider(undefined, {
      dt: 1 / 120,
      substeps: 2,
      joints: { shuttle: { ...shuttle, motor: { ...shuttle.motor, predictTravel: 'exponential' } } },
    })
    await verifyOfflineWin(t, frame, recording)
  },
)
