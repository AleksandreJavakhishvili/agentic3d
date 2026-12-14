import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import rolling from '../examples/rolling.json' with { type: 'json' }
import marbles from '../examples/marble-run.json' with { type: 'json' }
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

const {
  values: { compare },
} = parseArgs({ options: { compare: { type: 'string' } } })
const baseline = compare
  ? readFileSync(compare, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  : undefined
for (const scene of [rolling, marbles]) {
  const ticks = 120
  const frame = evaluate({ ...scene, physics: { ...scene.physics, backend: 'native' } })
  const observe = Object.entries(scene.physics.bodies)
    .filter(([, body]) => body.type === 'dynamic')
    .map(([name]) => name)
  const { frames, profile } = await simulate(frame, ticks, 1, { profile: true, observe })
  const audit = profile!.diagnostics!.impacts!
  assert.ok(audit.checked > 0)
  assert.equal(audit.violations, 0, JSON.stringify(audit))
  assert.deepEqual((await simulate(frame, ticks, 1, { observe })).frames, frames)
  const sha256 = createHash('sha256').update(JSON.stringify(frames)).digest('hex')
  const prior = baseline?.find((row) => row.name === scene.name)
  if (baseline) {
    assert.ok(prior, 'Missing baseline for ' + scene.name)
    assert.equal(sha256, prior.sha256, scene.name + ' replay changed')
    assert.deepEqual(audit, prior.audit, scene.name + ' contact audit changed')
  }
  const times: number[] = []
  for (let i = 0; i < 10; i++) {
    const world = await openPhysics(frame)
    try {
      const start = performance.now()
      for (let tick = 0; tick < ticks; tick++) world.step()
      if (i >= 3) times.push(performance.now() - start)
    } finally {
      world.free()
    }
  }
  const medianMs = times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)]
  console.log(
    JSON.stringify({
      name: scene.name,
      sha256,
      medianMs,
      audit,
      ...(prior && { speedup: prior.medianMs / medianMs }),
    }),
  )
}
