import { cpus } from 'node:os'
import { isDeepStrictEqual, parseArgs } from 'node:util'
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
    results[backend] = { error: error instanceof Error ? error.message : String(error) }
    process.exitCode = 1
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
