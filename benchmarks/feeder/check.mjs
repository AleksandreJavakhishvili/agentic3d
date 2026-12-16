import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { rigidPlayback } from '../rigid-playback.mjs'

const read = (name) => readFileSync(new URL(name, import.meta.url))
const { parts } = JSON.parse(read('source.json'))
export async function checkFeeder(bytes, first, second) {
  const source = await rigidPlayback(read('original.glb'), parts, 24)
  const { meshes, pose } = await rigidPlayback(bytes, parts, 72)
  const stats = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    samples: 1441,
    minHeightMm: Infinity,
  }
  function peak(key, value) {
    stats[key] = Math.max(stats[key] ?? 0, value)
  }
  function gap(link, a, b) {
    const [p, q] = meshes[link].tips()
    const distance = (x, y) => Math.max(x.distanceTo(a), y.distanceTo(b))
    peak('gapMm', Math.min(distance(p, q), distance(q, p)))
  }
  const fixed = Object.keys(parts).filter(
    (k) => !/^(carriage|bearing|pointer|slider|beam|rod|hinge)/.test(k),
  )
  const origin = source.meshes.carriage.center()
  const rest = Object.fromEntries(Object.entries(meshes).map(([k, m]) => [k, m.vertices()]))
  for (let i = 0; i < stats.samples; i++) {
    const t = i / 720
    pose(t)
    const pivot = meshes.pivot.center(),
      slider = meshes.slider.center(),
      hinge = meshes.hinge.center()
    gap('beam', pivot, hinge)
    gap('rod', hinge, slider)
    stats.minHeightMm = Math.min(stats.minHeightMm, hinge.z - pivot.z)
    peak('levelErrorMm', Math.abs(slider.z - pivot.z))
    for (const k of fixed) peak('driftMm', meshes[k].drift())
    const delta = meshes.carriage.center().sub(origin)
    peak(t <= 1 ? 'firstMm' : 'secondMm', delta.length())
    const carriage = meshes.carriage.vertices()
    for (const [j, v] of carriage.entries())
      peak('orientationMm', v.sub(delta).distanceTo(rest.carriage[j]))
    if (i % 30) continue
    source.pose(t)
    const travel = t <= 1 ? first : second
    const shift = source.meshes.carriage
      .center()
      .sub(origin)
      .multiplyScalar(travel / 110 - 1)
    for (const [k, m] of Object.entries(meshes)) {
      if (travel !== 110 && t !== 0 && t !== 1 && t !== 2 && !['carriage', 'pointer'].includes(k))
        continue
      const expected = source.meshes[k].vertices()
      const actual = m.vertices()
      assert.equal(actual.length, expected.length)
      for (const [j, v] of actual.entries()) {
        peak('keyErrorMm', v.distanceTo(expected[j].add(shift)))
        if (t === 2) peak('loopMm', v.distanceTo(rest[k][j]))
      }
    }
  }
  assert(Math.abs(stats.firstMm - first) < 0.01 && Math.abs(stats.secondMm - second) < 0.01)
  assert(stats.gapMm <= 0.5 && stats.minHeightMm >= 30)
  for (const key of ['levelErrorMm', 'driftMm', 'orientationMm', 'keyErrorMm', 'loopMm'])
    assert(stats[key] < 0.01, key)
  return stats
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = process.argv[2] ?? 'trial'
  console.log(JSON.stringify(await checkFeeder(read(run + '/result.glb'), 77, 110), null, 2))
}
