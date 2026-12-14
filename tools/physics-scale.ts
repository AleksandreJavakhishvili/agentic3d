import { cpus } from 'node:os'
import { createHash } from 'node:crypto'
import example from '../examples/physics.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { openPhysics } from '../src/physics.js'

const steps = 120
const repeats = 7
function fixture(count: number, backend: 'native' | 'rapier', kind: 'sparse' | 'lanes' | 'resting') {
  const parts: Record<string, unknown> = {},
    bodies: Record<string, unknown> = {}
  const floor = kind === 'resting'
  if (floor) {
    parts.floor = { ...example.parts.tray, dimensions: [600, 600, 6] }
    bodies.floor = { type: 'fixed', shape: 'box' }
  }
  for (let i = 0; i < count - Number(floor); i++) {
    const id = 'b' + i
    const pair = kind === 'lanes'
    const x = pair ? (Math.floor(i / 2) % 16) * 32 + (i % 2) * 12 : (i % 24) * 16
    const y = Math.floor(i / (pair ? 32 : 24)) * 16
    parts[id] = { ...example.parts.marble, dimensions: [4, 4, 4], position: [x - 180, y - 160, 2] }
    bodies[id] = {
      type: 'dynamic',
      shape: 'sphere',
      restitution: pair ? 1 : 0,
      velocity: pair ? [i % 2 ? -6 : 6, 0, 0] : [floor ? 0 : 4, 0, 0],
    }
  }
  return evaluate({
    ...example,
    parts,
    physics: { backend, gravity: [0, 0, floor ? -9810 : 0], bodies },
  })
}
async function measure(
  count: number,
  backend: 'native' | 'rapier',
  kind: 'sparse' | 'lanes' | 'resting',
) {
  const frame = fixture(count, backend, kind)
  const times: number[] = []
  const hashes = new Set<string>()
  for (let trial = -2; trial < repeats; trial++) {
    const world = await openPhysics(frame)
    try {
      const start = performance.now()
      for (let step = 0; step < steps; step++) world.step()
      const ms = performance.now() - start
      if (trial >= 0) times.push(ms)
      hashes.add(createHash('sha256').update(JSON.stringify(world.transforms())).digest('hex'))
    } finally {
      world.free()
    }
  }
  if (hashes.size !== 1) throw Error('Non-repeatable ' + backend + ' ' + kind + ' ' + count)
  return {
    backend,
    kind,
    count,
    medianUsPerStep: (times.sort((a, b) => a - b)[Math.floor(repeats / 2)] * 1000) / steps,
    hash: [...hashes][0],
  }
}
const results = []
for (const backend of ['native', 'rapier'] as const)
  for (const kind of ['sparse', 'lanes', 'resting'] as const)
    for (const n of [16, 64, 256, 512]) results.push(await measure(n, backend, kind))
console.log(
  JSON.stringify({ node: process.version, cpu: cpus()[0]?.model, steps, repeats, results }, null, 2),
)
