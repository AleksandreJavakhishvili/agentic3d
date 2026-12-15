import * as T from 'three'
import type { Frame } from '../types.js'
import { flight, type Course } from './flight.js'
import { buildMeshes } from './meshes.js'
import { coast } from './sky.js'
import { hz } from './simulation.js'

const el = (id: string) => document.getElementById(id)!
const { frame, level }: { frame: Frame; level: Course } = JSON.parse(el('data').textContent!)
document.title = document.querySelector('h1')!.textContent = frame.scene.name
const renderer = new T.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75))
document.body.append(renderer.domElement)
const world = new T.Scene()
const camera = new T.PerspectiveCamera(54, 1, 0.08, 550)
camera.up.set(0, 0, 1)
function resize() {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.fov = T.MathUtils.radToDeg(2 * Math.atan(Math.max(0.5, 0.48 / camera.aspect)))
  camera.updateProjectionMatrix()
}
resize()
addEventListener('resize', resize)
const sky = coast(world)
const { meshes: objects, selectDetail, setupInstances } = buildMeshes(world, frame)
const aircraft = new T.Group()
aircraft.position.fromArray(level.spawn)
world.add(aircraft)
function belongs(id: string): boolean {
  if (id === level.player) return true
  const parent = frame.scene.parts?.[id]?.parent
  return !!parent && belongs(parent)
}
for (const [name, mesh] of objects) if (belongs(name)) aircraft.attach(mesh)
setupInstances(level.gates.map((g) => g.id))
const trails = [-1, 1].map((side) => {
  const positions = new T.BufferAttribute(new Float32Array(3 * 21), 3).setUsage(T.DynamicDrawUsage)
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', positions)
  const line = new T.Line(
    geo,
    new T.LineBasicMaterial({ color: 0xfff3ca, transparent: true, opacity: 0.48 }),
  )
  line.frustumCulled = false
  world.add(line)
  const tip = new T.Vector3()
  const box = new T.Box3().setFromObject(aircraft)
  const width = box.getSize(new T.Vector3()).x / 2
  return (reset: boolean) => {
    tip
      .set(side * width, 0, 0.1)
      .applyQuaternion(aircraft.quaternion)
      .add(aircraft.position)
    const count = positions.count
    if (reset) for (let i = 0; i < count; i++) positions.setXYZ(i, tip.x, tip.y, tip.z)
    else positions.array.copyWithin(3, 0, 3 * (count - 1))
    positions.setXYZ(0, tip.x, tip.y, tip.z)
    positions.needsUpdate = true
    line.visible = !reset
  }
})
const rings = level.gates.map((g) => {
  const mesh = objects.get(g.id)!
  mesh.material.emissive.set(0xff8121)
  const hoop = new T.Mesh(
    new T.TorusGeometry(g.radius * 0.96, 0.044, 6, 64),
    new T.MeshBasicMaterial({ color: 0xfff7bd }),
  )
  hoop.rotation.x = Math.PI / 2
  hoop.position.set(g.x, g.y - 0.18, g.z)
  world.add(hoop)
  return { mesh, hoop }
})
let run = flight(level)
let phase: 'intro' | 'flying' | 'paused' | 'end' = 'intro'
const keys = new Set<string>()
const stick = new T.Vector2()
let pointer: number | undefined,
  px = 0,
  py = 0
const bestKey = 'flight.v1.' + frame.scene.name
let best = 0
try {
  best = Number(localStorage.getItem(bestKey)) || 0
} catch {}
const bestText = () => (el('best').textContent = 'Best  ' + String(best).padStart(5, '0'))
bestText()
const controls = matchMedia('(pointer:coarse)').matches ? 'Drag to steer' : 'WASD / Arrows · Steer'
el('keys').textContent = controls
el('mission').textContent =
  'Fly through ' + level.goal + ' of ' + rings.length + ' rings. Chain hits for a higher score.'
let audio: AudioContext | undefined, engine: OscillatorNode | undefined
let sound = false
el('sound').onclick = () => {
  if (!audio) {
    audio = new AudioContext()
    engine = audio.createOscillator()
    engine.type = 'triangle'
    const gain = audio.createGain()
    gain.gain.value = 0.035
    engine.connect(gain).connect(audio.destination)
    engine.start()
  }
  sound = !sound
  if (sound) void audio.resume()
  else void audio.suspend()
  el('sound').textContent = sound ? 'Sound on' : 'Sound off'
}
function tone(note: number) {
  if (!audio || !sound) return
  const n = audio.currentTime,
    osc = audio.createOscillator(),
    gain = audio.createGain()
  osc.frequency.value = note
  gain.gain.setValueAtTime(0.15, n)
  gain.gain.exponentialRampToValueAtTime(0.0001, n + 0.4)
  osc.connect(gain).connect(audio.destination)
  osc.start(n)
  osc.stop(n + 0.41)
}
let feedback = 0
function mode(next: typeof phase) {
  phase = next
  keys.clear()
  pointer = undefined
  stick.set(0, 0)
  const active = phase === 'flying'
  document.querySelector('main')!.hidden = active
  el('launch').hidden = active
  el('hud').hidden = el('pause').hidden = !active
  el('keys').textContent =
    active && !matchMedia('(pointer:coarse)').matches ? 'WASD / Arrows · P Pause · R Retry' : controls
  if (phase === 'paused') {
    el('go').textContent = 'Resume ▶'
    el('kicker').textContent = 'Flight paused'
    el('mission').textContent = run.state.hits + ' rings · ' + run.state.score + ' points'
  }
  if (phase === 'end') {
    const { score, hits, bestStreak, won } = run.state
    best = Math.max(score, best)
    try {
      localStorage.setItem(bestKey, String(best))
    } catch {}
    bestText()
    el('go').textContent = 'Fly again ↻'
    el('kicker').textContent =
      hits === rings.length
        ? 'Perfect flight'
        : won
          ? 'Flight complete'
          : 'Try again · Goal ' + level.goal
    el('mission').textContent =
      hits + ' / ' + rings.length + ' rings  ·  ' + score + ' pts  ·  Best streak ' + bestStreak
    tone(won ? 880 : 196)
  }
  document.body.dataset.phase = phase
}
function begin() {
  if (phase !== 'paused') {
    run = flight(level)
    feedback = 0
  }
  mode('flying')
}
el('go').onclick = begin
el('pause').onclick = () => mode('paused')
window.onkeydown = (e) => {
  if (e.repeat) return
  if (e.code === 'Space' || e.code === 'Enter') {
    e.preventDefault()
    if (phase !== 'flying') begin()
  } else if (e.code === 'KeyP' || e.code === 'Escape') {
    if (phase === 'flying') mode('paused')
    else if (phase === 'paused') begin()
  } else if (e.code === 'KeyR') {
    run = flight(level)
    feedback = 0
    mode('flying')
  } else keys.add(e.code)
}
window.onkeyup = (e) => keys.delete(e.code)
window.onblur = () => {
  if (phase === 'flying') mode('paused')
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && phase === 'flying') mode('paused')
})
window.onpointerdown = (e) => {
  if (phase !== 'flying' || pointer !== undefined || (e.target as HTMLElement).closest('button')) return
  pointer = e.pointerId
  px = e.clientX
  py = e.clientY
}
window.onpointermove = (e) => {
  if (pointer !== e.pointerId) return
  const scale = Math.min(innerWidth, innerHeight) * 0.14
  stick.set(
    T.MathUtils.clamp((e.clientX - px) / scale, -1, 1),
    T.MathUtils.clamp((py - e.clientY) / scale, -1, 1),
  )
}
window.onpointerup = window.onpointercancel = (e: PointerEvent) => {
  if (e.pointerId === pointer) {
    pointer = undefined
    stick.set(0, 0)
  }
}
const held = (a: string, b: string) => Number(keys.has(a) || keys.has(b))
function tick() {
  const s = run.state
  const before = s.passed
  run.step(
    stick.x || held('ArrowRight', 'KeyD') - held('ArrowLeft', 'KeyA'),
    stick.y || held('ArrowUp', 'KeyW') - held('ArrowDown', 'KeyS'),
  )
  if (feedback > 0) feedback--
  if (s.passed !== before) {
    feedback = 54
    el('notice').textContent = s.last ? '+' + s.last + '  •  ' + s.streak + ' streak' : 'Miss'
    tone(s.last ? 392 * 2 ** (Math.min(s.streak, 8) / 12) : 134)
  }
  if (s.finished) mode('end')
}
const marker = new T.Vector3()
function project(id: string, p: T.Vector3) {
  p.project(camera)
  const tag = el(id)
  tag.style.left = T.MathUtils.clamp(50 + p.x * 50, 5, 95) + '%'
  tag.style.top = T.MathUtils.clamp(50 - p.y * 50, 15, 92) + '%'
}
let last = performance.now(),
  pending = 0
function draw(now: number) {
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.1))
  last = now
  if (phase === 'flying') {
    pending += dt * hz
    while (pending >= 1 && phase === 'flying') {
      tick()
      pending--
    }
  }
  const s = run.state,
    t = phase === 'intro' ? now * 0.001 : s.ticks / hz
  const intro = phase === 'intro'
  aircraft.position.set(s.x, s.y, s.z + (intro ? 0.22 * Math.sin(t) : 0))
  aircraft.rotation.set(
    s.vz * 0.032,
    intro ? -0.19 + Math.sin(t * 0.6) * 0.065 : s.vx * 0.049,
    intro ? -0.46 : -s.vx * 0.016,
    'ZXY',
  )
  if (intro || phase === 'flying') for (const update of trails) update(intro || s.ticks < 7)
  if (engine) engine.frequency.value = phase === 'flying' ? 80 + s.passed + Math.abs(s.vx) : 45
  const h = intro ? 14 : 12
  camera.position.set(s.x * 0.88, s.y - h, s.z * 0.86 + 4.6)
  camera.lookAt(s.x * 0.86, s.y + 12, camera.position.z - (intro ? 4.4 : 3.1))
  camera.updateMatrixWorld()
  sky(camera.position, t)
  for (const [i, { mesh, hoop }] of rings.entries()) {
    const active = i === s.passed
    mesh.visible = hoop.visible = !intro && i >= s.passed && i <= s.passed + 3
    mesh.material.emissiveIntensity = active ? 1.5 + 0.45 * Math.sin(t * 6) : 0.08
    hoop.visible = !intro && active
  }
  if (phase === 'flying') {
    const gate = level.gates[s.passed]
    el('hits').textContent =
      '◎ ' +
      s.hits +
      ' / ' +
      rings.length +
      '  ·  ' +
      (s.hits >= level.goal ? '✓' : level.goal + ' goal')
    el('points').textContent = String(s.score).padStart(5, '0') + ' PTS'
    el('bar').style.width =
      (100 * (s.y - level.spawn[1])) / (level.gates.at(-1)!.y - level.spawn[1] + level.speed * 0.6) + '%'
    el('notice').style.opacity = String(Math.min(1, feedback / 20))
    el('aim').hidden = el('target').hidden = !gate
    if (gate) {
      project('aim', marker.set(s.x, gate.y, s.z))
      project('target', marker.set(gate.x, gate.y, gate.z))
      el('target').textContent = '+'
      el('aim').style.borderColor =
        Math.hypot(s.x - gate.x, s.z - gate.z) < gate.radius ? '#abffbe' : '#ffffff'
    }
  }
  selectDetail(camera, renderer.domElement)
  renderer.render(world, camera)
  requestAnimationFrame(draw)
}
document.body.dataset.phase = phase
requestAnimationFrame(draw)
