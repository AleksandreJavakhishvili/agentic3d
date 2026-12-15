import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { sweep, trajectoryCase } from '../verification/trajectories.js'
import { tuneBallistic } from '../src/physics/tune-ballistic.js'

test('indexed trajectories exercise all families and preserve shard identity', async () => {
  const result = await sweep(42, 0, 24, false)
  assert.deepEqual(result.failures, [])
  assert.equal(Object.keys(result.groups).length, 12)
  for (const group of Object.values(result.groups)) {
    assert.equal(group.runs, 4)
    assert.ok(group.medianMm <= group.p95Mm && group.p95Mm <= group.maxMm)
    assert.ok(group.worstRatio <= 1)
  }
  const index = result.groups['rebound/native/1'].worstIndex!
  const shard = await sweep(42, index, 1, false)
  assert.equal(shard.groups['rebound/native/1'].maxMm, result.groups['rebound/native/1'].maxMm)
  assert.notDeepEqual(trajectoryCase(43, index).scene, trajectoryCase(42, index).scene)
})

test('a sweep mismatch reproduces from the extracted portable scene and agent request', async () => {
  const report = await sweep(42, 0, 1, true)
  assert.equal(Object.keys(report.groups).length, 4)
  const { scene, request } = JSON.parse(JSON.stringify(trajectoryCase(42, 0, true)))
  const { trials } = await tuneBallistic(scene, request)
  assert.equal(report.failures.length, trials.filter((t) => !t.passed).length)
  for (const failure of report.failures) {
    const trial = trials.find((t) => failure.key === 'flight/' + t.backend + '/' + t.substeps)!
    assert.ok(trial.checks[0].firstMismatch)
    assert.deepEqual(failure.first, trial.checks[0].firstMismatch)
  }
})

test('reciprocal pair watches cover collisions, high-speed crossings and misses', async () => {
  const report = await sweep(42, 0, 32, false, true)
  assert.deepEqual(report.failures, [])
  assert.equal(Object.keys(report.groups).length, 8)
  for (let i = 0; i < 4; i++) {
    const { scene, request } = trajectoryCase(42, i, false, true)
    const result = await tuneBallistic(scene, request)
    const [a, b] = result.trials[0].checks
    assert.deepEqual([a.body, b.body], ['left', 'right'])
    assert.equal(a.pair!.impactSeconds, b.pair!.impactSeconds)
    if (i === 2) assert.equal(a.pair!.impactSeconds, null)
    else {
      assert.ok(a.pair!.impactSeconds! > 0)
      assert.ok(a.pair!.impactSeconds! < request.steps * scene.physics!.dt)
    }
  }
})

test('pair watch can reject velocity alone, and rejects invalid reference states', async () => {
  const { scene, request } = trajectoryCase(42, 1, false, true)
  const [watch] = request.watches
  watch.pair!.restitution = 0
  watch.toleranceMm = 1e6
  const { trials, selected } = await tuneBallistic(scene, request)
  assert.equal(selected, null)
  const [a, b] = trials[0].checks
  assert.ok(a.firstMismatch!.velocity!.errorMmS > 1)
  assert.ok(a.peak.errorMm < watch.toleranceMm)
  assert.ok(b.passed)
  watch.pair!.other = watch.body
  await assert.rejects(tuneBallistic(scene, request), /distinct/)
  watch.pair!.other = 'right'
  watch.pair!.contactDistanceMm = 1e6
  await assert.rejects(tuneBallistic(scene, request), /initial sphere separation/)
})
