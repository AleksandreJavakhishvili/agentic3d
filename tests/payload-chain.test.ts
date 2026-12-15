import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { payloadChain } from '../examples/payload-chain.js'
import { evaluate, openPhysics, verifyJointSolves, type JointSolve } from '../src/sdk.js'

for (const [count, reverse] of [
  [4, false],
  [8, true],
  [32, false],
  [32, true],
] as const)
  test(
    'sustained carriage pushes ' + count + ' payloads and releases them (reverse order ' + reverse + ')',
    async (t) => {
      const { scene, names } = payloadChain(count, reverse)
      const samples: JointSolve[] = []
      const w = await openPhysics(evaluate(scene), { onJointSolve: (s) => samples.push(s) })
      t.after(() => w.free())
      const initial = names.map((n) => w.motion(n).centerMm[0])
      const z = 60 * w.dt
      const response = -Math.expm1(-z)
      const mass = 1 + count * 2
      let expected = 0
      for (let tick = 1; tick <= 9; tick++) {
        const load = tick >= 3 && tick <= 6 ? -600 : 0
        const change = ((32 + load / 60 - expected) * response) / (1 + ((mass - 1) * response) / z)
        expected += change
        w.step()
        const travel = names.map((n, i) => w.motion(n).centerMm[0] - initial[i])
        assert.ok(Math.max(...travel) - Math.min(...travel) < 1e-9, String(travel))
        for (const n of names)
          assert.ok(Math.abs(w.motion(n).velocityMmS[0] - expected) < 1e-9, n + ' tick ' + tick)
        const drive = samples.at(-1)!.joints.find((j) => j.name === 'shuttle')!
        assert.ok(Math.abs(drive.drive + load * w.dt - change * mass) < 1e-8)
      }
      const stats = w.diagnostics()!
      assert.ok(stats.normalBlocks! > 0)
      assert.ok(stats.velocityPasses! <= 9 * 32)
      assert.equal(stats.velocityLimitHits, 0)
      w.setMotorTarget('shuttle', -32)
      w.step()
      assert.ok(w.motion('car').velocityMmS[0] < 0)
      for (const n of names.slice(1)) assert.ok(Math.abs(w.motion(n).velocityMmS[0] - expected) < 1e-9)
      if (process.env.TEST_LEAN && count === 4) {
        const result = await verifyJointSolves([samples[2], samples[9]])
        assert.equal(result.status, 'verified', JSON.stringify(result))
      }
    },
  )
