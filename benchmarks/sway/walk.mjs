// Four alternating steps with separate landing anchors. Dimensions in mm.
import { readFileSync, writeFileSync } from 'node:fs'
import { animateChains, evaluate, glb } from '../../src/sdk.js'
import { AnimationMixer, Box3, LoopOnce } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
const scene = JSON.parse(readFileSync(new URL('agentic3d/result.json', import.meta.url)))
const sides = ['left', 'right']
const tracks = [],
  chains = [],
  contacts = []
const track = (target, keys) =>
  tracks.push({
    target: 'parts.' + target,
    interpolation: 'smootherstep',
    keys: keys.map(([time, ...value]) => ({ time, value })),
  })
const parent = (name, id) => {
  const part = scene.parts[name]
  part.position = part.position.map((v, i) => v - scene.parts[id].position[i])
  part.parent = id
}
const stride = 40
const body = [[0, 0, 0, 184]]
for (let k = 0; k < 4; k++) {
  body.push(
    [k / 2 + 0.25, k % 2 ? -18 : 18, -stride * (k + 0.5), 189],
    [(k + 1) / 2, 0, -stride * (k + 1), 181],
  )
}
track('body.position', body)
track(
  'head.rotation',
  body.map(([t, x]) => [t, 0, -x / 9, x / 4]),
)
for (const [i, side] of sides.entries()) {
  const sole = side + 'Sole'
  parent(side + 'Boot', sole)
  parent(side + 'Ankle', sole)
  parent(side + 'Hand', side + 'Arm')
  const [x, y, z] = scene.parts[sole].position
  const keys = [[0, x, y, z]]
  let last = 0,
    from = y
  for (let k = i; k < 4; k += 2) {
    const start = k / 2 + 1 / 12,
      end = (k + 1) / 2 - 1 / 12
    const to = y - stride * (k >= 2 ? 4 : k + 1.5)
    contacts.push({ object: sole, start: last, end: start, ground: true })
    keys.push([start, x, from, z], [k / 2 + 0.25, x, (from + to) / 2, z + 16], [end, x, to, z])
    last = end
    from = to
  }
  contacts.push({ object: sole, start: last, end: 2, ground: true })
  keys.push([2, x, from, z])
  track(sole + '.position', keys)
  track(
    side + 'Arm.rotation',
    Array.from({ length: 5 }, (_, k) => [k / 2, k === 0 || k === 4 ? 0 : 24 * (-1) ** (k + i), 0, 0]),
  )
  chains.push({
    parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((n) => side + n),
    bend: [0, -1, 0],
  })
}
const fit = await animateChains(scene, {
  animation: { duration: 2, loop: false, tracks },
  chains,
  contacts,
  waypoints: sides.map((side, i) => ({
    object: side + 'Sole',
    time: 2,
    centerMm: [i ? 44 : -44, -170, 5],
  })),
  fps: 48,
})
if (!fit.audit.passed) throw Error(JSON.stringify(fit.audit.results))
const bytes = await glb(evaluate({ ...scene, ...fit.changes }), {
  shot: false,
  motion: { fps: fit.fps },
})
// Independent vertex-level playback checks including swing height and travel.
const { scene: root, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
const mixer = new AnimationMixer(root)
const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
action.clampWhenFinished = true
action.play()
const soles = sides.map((s) => root.getObjectByName(s + 'Sole'))
const peaks = [0, 0]
for (let j = 0; j <= 480; j++) {
  const t = j / 240
  mixer.setTime(t)
  root.updateMatrixWorld(true)
  for (const [i, mesh] of soles.entries()) {
    const box = new Box3().setFromObject(mesh, true)
    const bottom = 1000 * box.min.y
    peaks[i] = Math.max(peaks[i], bottom)
    const held = contacts.some((c) => c.object === mesh.name && t >= c.start && t <= c.end)
    if (bottom < -0.001 || (held && Math.abs(bottom) > 0.001)) throw Error('Floor error at ' + t)
    if (j === 480 && Math.abs((box.min.z + box.max.z) * 500 - 170) > 0.001) throw Error('Missed landing')
  }
}
if (peaks.some((v) => Math.abs(v - 16) > 0.001)) throw Error('Missed lift')
writeFileSync(new URL('walk.glb', import.meta.url), bytes)
console.log({ peaks, results: fit.audit.results })
