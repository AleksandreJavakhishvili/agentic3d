import { strict as assert } from 'node:assert'
import { impactChain } from '../examples/impact-chain.js'
import { openPhysics } from '../src/physics.js'

const count = Number(process.argv[2])
if (!Number.isInteger(count) || count < 2 || count > 512)
  throw Error('Supply a sphere count from 2 to 512')
const { frame, keys } = impactChain(count)
const times: number[] = []
let worst = 0,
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
    peakFactorEntries = Math.max(peakFactorEntries, stats.peakFactorEntries)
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
    peakFactorEntries,
    peakProcessKiB: process.resourceUsage().maxRSS,
    medianImpactMs: times.sort((a, b) => a - b)[3],
    worstMmS: worst,
  }),
)
