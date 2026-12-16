// From a1: export AGENTIC3D_HOME=$(mktemp -d) && node --import tsx scripts/generate.mts
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { Vector3, Euler, Quaternion } from 'three'
import { evaluate, glb, auditGlbMotion } from '../../../../src/sdk.js'

const file = (name: string) => new URL('../' + name, import.meta.url)
const scene = JSON.parse(readFileSync(file('start.json'), 'utf8'))
const tracks = Object.fromEntries(scene.animation.tracks.map(t => [t.target, t.keys]))
const sides = ['left', 'right']
const up = new Vector3(0, 0, 1)
const length = 60
const fps = 24
const midpoint = (a: Vector3, b: Vector3) => a.clone().lerp(b, 0.5)

for (let i = 0; i <= 2 * fps; i++) {
  const set = (name: string, field: string, v: Vector3) => {
    tracks['parts.' + name + '.' + field][i].value = v.toArray()
  }
  // Preserve the original sway cadence. Ease the knee excursion to zero
  // at full extension so the knees don't snap through the neutral pose.
  const s = Math.sin(Math.PI * (i % fps) / fps)
  const [shift, drop] = i < fps ? [-36, 54] : [24, 30]
  const x = s === 0 ? 0 : shift * s ** 3, y = 12 * s ** 4
  const peakRadiusSq = length ** 2 - (shift ** 2 + 12 ** 2 + (120 - drop) ** 2) / 4
  const radius = Math.sqrt(peakRadiusSq) * s ** 2
  const height = Math.sqrt(4 * (length ** 2 - radius ** 2) - x*x - y*y)
  const body = new Vector3(x, y, 80 + height)
  set('body', 'position', body)

  for (const side of sides) {
    const hip = body.clone().add(new Vector3(...scene.parts[side+'Hip'].position))
    const ankle = new Vector3(...scene.parts[side+'Ankle'].position)
    // Equal-length links meet on a circle perpendicular to the hip-ankle line.
    const axis = hip.clone().sub(ankle).normalize()
    const forward = new Vector3(0,-1,0).projectOnPlane(axis).normalize()
    const knee = midpoint(hip, ankle).addScaledVector(forward, radius)
    set(side+'Knee', 'position', knee)
    function link(name: string, bottom: Vector3, top: Vector3) {
      const direction = top.clone().sub(bottom)
      assert(Math.abs(direction.length() - length) < 1e-8)
      const q = new Quaternion().setFromUnitVectors(up, direction.normalize())
      const {x,y,z} = new Euler().setFromQuaternion(q, 'XYZ')
      set(side+name, 'position', midpoint(bottom, top))
      set(side+name, 'rotation', new Vector3(x,y,z).multiplyScalar(180/Math.PI))
    }
    link('Thigh', knee, hip)
    link('Shin', ankle, knee)
  }
}

writeFileSync(file('result.json'), JSON.stringify(scene,null,2)+'\n')
const frame = await evaluate(scene)
const bytes = await glb(frame, {motion:{fps}, shot:false})
writeFileSync(file('result.glb'), bytes)
const audit = await auditGlbMotion(readFileSync(file('result.glb')), {
  chains: sides.map(side => ['Hip','Thigh','Knee','Shin','Ankle'].map(p => side+p)),
  planted: sides.flatMap(side => ['Boot','Sole','Ankle'].map(p => side+p)),
  loop: Object.keys(scene.parts), substeps:10, toleranceMm:0.5
})
console.log(audit.duration, audit.sampleCount, audit.passed)
for (const kind of ['link','planted','loop']) {
  const group = audit.results.filter(r => r.kind === kind)
  console.log(kind, Math.max(...group.map(r => r.maxErrorMm)))
  if (kind === 'link') console.table(group)
}
assert(audit.passed && audit.duration === 2 && audit.sampleCount === 481)

// Inspect baked samples in the robot's Z-up millimeter coordinate system.
const { NodeIO } = await import('@gltf-transform/core')
const root = (await new NodeIO().readBinary(bytes)).getRoot()
assert.equal(root.listAnimations().length, 1)
const samples = new Map()
for (const channel of root.listAnimations()[0].listChannels()) {
  const sampler = channel.getSampler()!
  const times = sampler.getInput()!.getArray()!
  assert.equal(times.length, 49)
  times.forEach((t,i) => assert.equal(t, Math.fround(i/fps)))
  samples.set(channel.getTargetNode()!.getName() + '.' + channel.getTargetPath(), sampler.getOutput()!)
}
const targets = [[0,0,200],[-36,12,146],[0,0,200],[24,12,170],[0,0,200]]
targets.forEach((p,i) => assert.deepEqual(samples.get('body pivot.translation').getElement(i*12, []), p))
const original = JSON.parse(readFileSync(file('start.json'),'utf8'))
assert.deepEqual(scene.parts, original.parts)
const head = original.animation.tracks.find(t => t.target === 'parts.head.rotation')
head.keys.forEach(({value},i) => {
  const q = samples.get('head pivot.rotation').getElement(i,[])
  assert(Math.abs(360 / Math.PI * Math.atan2(q[2],q[3]) - value[2]) < 1e-5)
})
console.log('Verified body targets, original head yaw and 49 samples per channel.')
