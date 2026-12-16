// Supply a trusted checkout with its matching native addon built.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Quaternion, Vector3 } from 'three'
import { segmentArc } from '../../src/physics/segment-arc.ts'
import { summarize } from '../timing.mjs'

if (!process.argv[2]) throw Error('Pass a baseline studio checkout')
const previous = await import(pathToFileURL(resolve(process.argv[2], 'src/physics/segment-arc.ts')).href)
const z = new Vector3(0, 0, 1)
const turn = (angle) => new Quaternion().setFromAxisAngle(z, angle)
const beam = {
  origin: new Vector3(),
  motion: new Vector3(),
  direction: new Vector3(1, 0, 0),
  range: 100,
  turn: turn(Math.PI / 2),
}
const cases = []
for (const shape of ['sphere', 'box', 'cylinder']) {
  for (let i = 0; i < 48; i++) {
    const center = new Vector3(20 + i, 10 + i / 2, i % 4 === 0 ? 4 : 0)
    const target = {
      center,
      half: new Vector3(1, 1, 1),
      rotation: turn(0),
      inverse: turn(0),
      ball: shape === 'sphere' ? 1 : undefined,
      box: shape === 'box',
    }
    const next = { ...target, rotation: turn(-0.7), center: center.clone().add(new Vector3(-1, 1, 0)) }
    cases.push([beam, target, next])
  }
}
const hosts = { previous: previous.segmentArc, current: segmentArc }
let hits = 0,
  maxTimeDelta = 0,
  maxDistanceDelta = 0
for (const args of cases) {
  const a = hosts.previous(...args),
    b = hosts.current(...args)
  assert.equal(!!a, !!b)
  if (!a) continue
  hits++
  maxTimeDelta = Math.max(maxTimeDelta, Math.abs(a.time - b.time))
  maxDistanceDelta = Math.max(maxDistanceDelta, Math.abs(a.distance - b.distance))
}
assert.equal(hits, 108)
assert.ok(maxTimeDelta < 1e-9 && maxDistanceDelta < 1e-6)
const samples = { previous: [], current: [] }
for (let round = 0; round < 10; round++) {
  for (const name of round % 2 ? ['previous', 'current'] : ['current', 'previous']) {
    const start = performance.now()
    for (const args of cases) hosts[name](...args)
    if (round >= 3) samples[name].push(performance.now() - start)
  }
}
console.log(
  JSON.stringify({
    queries: cases.length,
    hits,
    maxTimeDelta,
    maxDistanceDelta,
    medianMs: summarize({ samples }).medianMs,
  }),
)
