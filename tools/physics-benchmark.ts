import { payloadChain } from '../examples/payload-chain.js'
import { cpus } from 'node:os'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import trip from '../examples/return-trip.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

type Backend = 'native' | 'rapier'
const dt = 1 / 120
const gravity = -9810
const speed = 250
const steps = 240
const warmups = 3
const { marble, tray } = example.parts
const start = marble.position[2]
const contact = tray.position[2] + tray.dimensions[2] / 2 + marble.dimensions[2] / 2
const impact = (start - contact) / speed

function fixture(backend: Backend, test: 'fall' | 'bounce' | 'rest' | 'example') {
  const scene = structuredClone(example)
  const { bodies } = scene.physics
  const bounce = test === 'bounce'
  if (test !== 'example') {
    bodies.marble.velocity = [0, 0, bounce ? -speed : 0]
    bodies.marble.restitution = bodies.tray.restitution = bounce ? 1 : 0
    if (test === 'rest') scene.parts.marble.position[2] = contact
  }
  return evaluate({
    ...scene,
    physics: {
      backend,
      dt,
      gravity: [0, 0, bounce ? 0 : gravity],
      bodies:
        test === 'example'
          ? bodies
          : {
              marble: bodies.marble,
              ...(test === 'fall' ? {} : { tray: bodies.tray }),
            },
    },
  })
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2
}

async function replayAndTime(
  frame: ReturnType<typeof evaluate>,
  first: Awaited<ReturnType<typeof simulate>>,
  repeats: number,
) {
  const steps = first.frames.length - 1
  const second = await simulate(frame, steps, 1)
  const identical = isDeepStrictEqual(first, second)
  if (!identical) process.exitCode = 1

  for (let i = 0; i < warmups; i++) await simulate(frame, steps, steps)
  const samplesMs = []
  for (let i = 0; i < repeats; i++) {
    const before = performance.now()
    await simulate(frame, steps, steps)
    samplesMs.push(performance.now() - before)
  }
  const medianMs = median(samplesMs)
  return {
    replay: { steps, stride: 1, identical },
    timing: {
      steps,
      stride: steps,
      warmups,
      samplesMs,
      medianMs,
      medianUsPerStep: (medianMs * 1000) / steps,
    },
  }
}

async function rollingCylinder(backend: Backend, solver: string, repeats: number) {
  const inclineDegrees = 10
  const angle = (inclineDegrees * Math.PI) / 180
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  const radius = 100
  const friction = 0.8
  // The ramp's top passes through the origin. Downhill is (cos, 0, -sin).
  const frame = evaluate({
    ...example,
    parts: {
      ramp: {
        shape: 'box',
        material: 'slate',
        dimensions: [10000, 1000, 100],
        position: [-50 * sin, 0, -50 * cos],
        rotation: [0, inclineDegrees, 0],
      },
      roller: {
        shape: 'cylinder',
        material: 'brass',
        dimensions: [2 * radius, 2 * radius, 300],
        position: [radius * sin, 0, radius * cos],
        rotation: [-90, 0, 0], // Local Z becomes world Y, across the ramp.
      },
    },
    physics: {
      backend,
      dt,
      gravity: [0, 0, gravity],
      bodies: {
        ramp: { type: 'fixed', shape: 'box', friction },
        roller: {
          type: 'dynamic',
          shape: 'cylinder',
          friction,
          velocity: [0, 0, 0],
          angularVelocity: [0, 0, 0],
        },
      },
    },
  })
  const first = await simulate(frame, steps, 1)
  if (first.backend !== solver || first.dt !== dt || first.frames.length !== steps + 1)
    throw Error('Unexpected cylinder solver, timestep or sample count')

  // I = m r² / 2, so rolling without slip requires static friction >= tan(angle) / 3.
  const idealAcceleration = (2 / 3) * -gravity * sin
  const initial = first.frames[0].transforms.roller
  let distance = 0
  let maxAbsErrorMm = 0
  let maxAbsSlipMm = 0
  let rotation = 0
  let previous = 0
  for (const [i, { step, transforms }] of first.frames.entries()) {
    const m = transforms.roller
    if (step !== i || m.length !== 16 || !m.every(Number.isFinite))
      throw Error(`Invalid cylinder sample ${i}`)
    distance = (m[12] - initial[12]) * cos - (m[14] - initial[14]) * sin
    const ideal = 0.5 * idealAcceleration * (step * dt) ** 2
    maxAbsErrorMm = Math.max(maxAbsErrorMm, Math.abs(distance - ideal))
    // Unwrap the local X direction about world Y over multiple revolutions.
    const current = Math.atan2(-m[2], m[0])
    const delta = current - previous
    rotation += Math.atan2(Math.sin(delta), Math.cos(delta))
    previous = current
    maxAbsSlipMm = Math.max(maxAbsSlipMm, Math.abs(distance - radius * rotation))
  }
  const duration = steps * dt
  const acceleration = (2 * distance) / duration ** 2
  return {
    inclineDegrees,
    radiusMm: radius,
    friction,
    minimumStaticFriction: Math.tan(angle) / 3,
    idealAccelerationMmPerSec2: idealAcceleration,
    accelerationFromRestMmPerSec2: acceleration,
    accelerationErrorPercent: 100 * (acceleration / idealAcceleration - 1),
    idealDistanceMm: 0.5 * idealAcceleration * duration ** 2,
    distanceMm: distance,
    maxAbsErrorMm,
    maxAbsSlipMm,
    ...(await replayAndTime(frame, first, repeats)),
  }
}

async function motorResponse(backend: Backend, repeats: number, forceN = 0) {
  const { shuttle } = trip.physics.joints
  const { velocity, damping } = shuttle.motor
  const terminal = velocity + (forceN * 1000) / (trip.physics.bodies.car.mass * damping)
  const dt = 1 / 30,
    ticks = 60
  async function run(
    motorStepLimit?: number,
    settleSpeed?: number,
    predictTravel?: boolean | 'exponential',
  ) {
    const frame = evaluate({
      ...trip,
      physics: {
        ...trip.physics,
        backend,
        dt,
        substeps: 1,
        motorStepLimit,
        ...(forceN && { forces: [{ target: 'car', start: 1, end: ticks, newtons: [forceN, 0, 0] }] }),
        joints: { shuttle: { ...shuttle, motor: { ...shuttle.motor, settleSpeed, predictTravel } } },
      },
    })
    const first = await simulate(frame, ticks, 1)
    if (first.frames.length !== ticks + 1 || first.dt !== dt) throw Error('Unexpected motor clock')
    let peakSpeedErrorMmS = 0
    const errors = first.frames.map(({ step, joints }, i) => {
      const travel = joints?.shuttle.travelMm,
        speed = joints?.shuttle.speedMmS
      if (
        step !== i ||
        travel === undefined ||
        !Number.isFinite(travel) ||
        speed === undefined ||
        !Number.isFinite(speed)
      )
        throw Error('Invalid motor sample ' + i)
      const t = step * dt
      const response = -Math.expm1(-damping * t)
      peakSpeedErrorMmS = Math.max(peakSpeedErrorMmS, Math.abs(speed - terminal * response))
      return Math.abs(travel - terminal * (t - response / damping))
    })
    const stats = (await simulate(frame, ticks, ticks, { profile: true })).profile!.diagnostics
    return {
      motorStepLimit,
      settleSpeed,
      predictTravel,
      peakSpeedErrorMmS,
      peakErrorMm: Math.max(...errors),
      intervals: stats?.substeps,
      relaxedIntervals: stats?.motorRelaxedIntervals,
      ...(await replayAndTime(frame, first, repeats)),
    }
  }
  return {
    fixture: 'examples/return-trip.json',
    dtSeconds: dt,
    velocityMmS: velocity,
    forceN,
    terminalMmS: terminal,
    damping,
    baseline: await run(),
    ...(backend === 'native' && {
      refined: await run(0.1),
      ...(!forceN && { adaptive: await run(0.1, 0.01), precise: await run(0.025, 0.01) }),
      ...(forceN && { predictedFixed: await run(0.1, undefined, true) }),
      predicted: await run(0.1, 0.01, true),
      exponential: await run(undefined, undefined, 'exponential'),
    }),
  }
}

async function chainResponse(count: number, repeats: number) {
  const { scene } = payloadChain(count)
  const frame = evaluate(scene)
  const ticks = 9
  const run = await simulate(frame, ticks, 1)
  const stats = (await simulate(frame, ticks, ticks, { profile: true })).profile!.diagnostics!
  const mass = 1 + 2 * count
  let reference = 0,
    peakSpeedErrorMmS = 0,
    peakSpeedSpreadMmS = 0,
    peakTravelSpreadMm = 0
  for (const { step, joints } of run.frames.slice(1)) {
    const terminal = step >= 3 && step <= 6 ? 22 : 32
    reference += (terminal - reference) * -Math.expm1((-60 * run.dt) / mass)
    const values = Object.values(joints ?? {})
    const speeds = values.map((v) => v.speedMmS!)
    const travel = values.map((v) => v.travelMm!)
    if (values.length !== count + 1 || ![...speeds, ...travel].every(Number.isFinite))
      throw Error('Missing payload readings')
    peakSpeedErrorMmS = Math.max(peakSpeedErrorMmS, ...speeds.map((v) => Math.abs(v - reference)))
    peakSpeedSpreadMmS = Math.max(peakSpeedSpreadMmS, Math.max(...speeds) - Math.min(...speeds))
    peakTravelSpreadMm = Math.max(peakTravelSpreadMm, Math.max(...travel) - Math.min(...travel))
  }
  return {
    payloads: count,
    peakSpeedErrorMmS,
    peakSpeedSpreadMmS,
    peakTravelSpreadMm,
    velocityPasses: stats.velocityPasses,
    velocityLimitHits: stats.velocityLimitHits,
    normalBlocks: stats.normalBlocks,
    peakFactorEntries: stats.peakFactorEntries,
    ...(await replayAndTime(frame, run, repeats)),
  }
}

async function benchmark(backend: Backend, repeats: number) {
  const frame = fixture(backend, 'example')
  const first = await simulate(frame, steps, 1)
  const solver = first.backend
  if (solver.startsWith('rapier') !== (backend === 'rapier')) throw Error(`Unexpected solver: ${solver}`)

  async function heights(test: 'fall' | 'bounce' | 'rest', count: number) {
    const result = await simulate(fixture(backend, test), count, 1)
    if (result.backend !== solver || result.dt !== dt)
      throw Error(`Unexpected solver or timestep: ${result.backend} at ${result.dt}`)
    if (result.frames.length !== count + 1) throw Error('Missing samples')
    return result.frames.map(({ step, transforms }, i) => {
      const z = transforms.marble[14]
      if (step !== i || !Number.isFinite(z)) throw Error(`Invalid ${test} sample ${i}`)
      return z
    })
  }

  const fall = await heights('fall', 120)
  const fallErrors = fall.map((z, i) => z - (start + 0.5 * gravity * (i * dt) ** 2))
  const bounce = await heights('bounce', 60)
  const bounceErrors = bounce.map((z, i) => z - (contact + speed * Math.abs(i * dt - impact)))
  // Estimate velocity well after contact, away from the solver's impact step.
  const outgoing = (bounce[60] - bounce[40]) / (20 * dt)
  const rest = await heights('rest', 600)
  const drift = rest.map((z) => z - contact)

  return {
    solver,
    freeFall: {
      steps: fall.length - 1,
      exactFinalMm: start + 0.5 * gravity * ((fall.length - 1) * dt) ** 2,
      finalMm: fall.at(-1),
      errorAt100MsMm: fallErrors[12],
      last100MsMeanVelocityMmPerSec: (fall[120] - fall[108]) / (12 * dt),
      maxAbsErrorMm: Math.max(...fallErrors.map(Math.abs)),
    },
    elasticRebound: {
      steps: bounce.length - 1,
      exactImpactSeconds: impact,
      expectedOutgoingMmPerSec: speed,
      outgoingMmPerSec: outgoing,
      measuredRestitution: outgoing / speed,
      maxAbsErrorMm: Math.max(...bounceErrors.map(Math.abs)),
      maxSampledPenetrationMm: Math.max(0, contact - Math.min(...bounce)),
    },
    restingSphere: {
      steps: rest.length - 1,
      expectedMm: contact,
      finalDriftMm: drift.at(-1),
      maxAbsDriftMm: Math.max(...drift.map(Math.abs)),
    },
    ...(await replayAndTime(frame, first, repeats)),
    ...(backend === 'native' && { payloadChain: await chainResponse(32, repeats).catch(reportError) }),
    motorResponse: await motorResponse(backend, repeats).catch(reportError),
    loadedMotorResponse: await motorResponse(backend, repeats, -1.2).catch(reportError),
    rollingCylinder: await rollingCylinder(backend, solver, repeats).catch(reportError),
  }
}

function reportError(error: unknown) {
  process.exitCode = 1
  return { error: error instanceof Error ? error.message : String(error) }
}

const { values } = parseArgs({
  options: {
    backend: { type: 'string', default: 'both' },
    repeats: { type: 'string', default: '11' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log('npm run -s physics:bench -- [--backend both|native|rapier] [--repeats 11]')
  process.exit(0)
}
const repeats = Number(values.repeats)
if (!Number.isSafeInteger(repeats) || repeats < 1) throw Error('Expected positive integer --repeats')
const selected = values.backend
if (selected !== 'native' && selected !== 'rapier' && selected !== 'both')
  throw Error('Expected --backend native|rapier|both')
const backends: Backend[] = selected === 'both' ? ['native', 'rapier'] : [selected]
const results: Record<string, unknown> = {}
for (const backend of backends) {
  try {
    results[backend] = await benchmark(backend, repeats)
  } catch (error) {
    results[backend] = reportError(error)
  }
}
console.log(
  JSON.stringify(
    {
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpu: cpus()[0]?.model,
      },
      fixture: 'examples/physics.json',
      dtSeconds: dt,
      repeats,
      results,
    },
    null,
    2,
  ),
)
