import { strict as assert } from 'node:assert'
import { impactChain } from '../examples/impact-chain.js'
import { openPhysics } from '../src/physics.js'

const count = Number(process.argv[2])
if (!Number.isInteger(count) || count < 2 || count > 512)
  throw Error('Supply a sphere count from 2 to 512')
const bent = process.argv[3] === '--bend'
if (process.argv[3] && !bent) throw Error('Expected --bend')
if (bent && count < 3) throw Error('A bent chain requires at least three spheres')
const { frame, keys } = bent ? impactChain(count, 0.5, 0, 1) : impactChain(count)
const times: number[] = []
let worst = 0,
  peakFrictionEntries = 0,
  peakFactorEntries = 0
for (let i = 0; i < 10; i++) {
  const world = await openPhysics(frame, { auditImpacts: i === 0 })
  try {
    world.step()
    world.step()
    const start = performance.now()
    world.step()
    if (i >= 3) times.push(performance.now() - start)
    const stats = world.diagnostics()!
    if (i === 0) {
      assert.ok(stats.impacts!.checked > 0)
      assert.equal(stats.impacts!.violations, 0)
    }
    assert.equal(stats.velocityLimitHits, 0)
    peakFrictionEntries = Math.max(peakFrictionEntries, stats.peakFrictionEntries)
    peakFactorEntries = Math.max(peakFactorEntries, stats.peakFactorEntries)
    if (bent) {
      const velocities = keys.map((key) => world.motion(key).velocityMmS)
      assert.ok(velocities[count - 1][0] > 0)
      // The first gap opens at the incident speed. The rest share a
      // projected speed along the direction of the second segment.
      worst = Math.max(worst, Math.abs(velocities[1][0] - velocities[0][0] - 120))
      for (let j = 2; j < count; j++) {
        const a = velocities[j - 1],
          b = velocities[j]
        worst = Math.max(worst, Math.abs(0.96 * (b[0] - a[0]) + 0.28 * (b[1] - a[1])))
      }
    } else
      for (const [index, key] of keys.entries()) {
        const expected = 240 / count - (index ? 0 : 120)
        worst = Math.max(worst, Math.abs(world.motion(key).velocityMmS[0] - expected))
      }
  } finally {
    world.free()
  }
}
assert.ok(worst < 1e-7)
console.log(
  JSON.stringify({
    count,
    ...(bent ? { peakFrictionEntries } : { peakFactorEntries }),
    peakProcessKiB: process.resourceUsage().maxRSS,
    medianImpactMs: times.sort((a, b) => a - b)[3],
    worstMmS: worst,
  }),
)
