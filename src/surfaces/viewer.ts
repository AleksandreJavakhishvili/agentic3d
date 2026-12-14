import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createParticles } from './particles.js'
declare const __WASM__: string
declare const __SETTINGS__: { grid: number; wind: number; bump: number; particles: number; seed: number }
const cfg = __SETTINGS__
const bytes = Uint8Array.from(atob(__WASM__), (c) => c.charCodeAt(0))
const { memory, surface_v1: simulate } = new WebAssembly.Instance(new WebAssembly.Module(bytes))
  .exports as {
  memory: WebAssembly.Memory
  surface_v1: (kind: number, n: number, steps: number, stride: number, amp: number) => number
}
const get = (id: string) => document.getElementById(id)!
const canvas = get('surface') as HTMLCanvasElement
const tracers = get('particles') as HTMLCanvasElement
const slider = get('strength') as HTMLInputElement
const renderer = new T.WebGLRenderer({ canvas, antialias: true })
renderer.setClearColor(0x09152a)
const scene = new T.Scene()
const camera = new T.PerspectiveCamera(38, 1, 0.01, 100)
camera.up.set(0, 0, 1)
const orbit = new OrbitControls(camera, canvas)
const sun = new T.DirectionalLight(0xffefcd, 3)
sun.position.set(-2, -3, 5)
const fill = new T.DirectionalLight(0xfff4ee, 1.7)
fill.position.set(1, -2, -3)
scene.add(sun, fill, new T.HemisphereLight(0xb4deff, 0x526684, 2))
const n = cfg.grid
const geo = new T.PlaneGeometry(1, 1, n - 1, n - 1)
const material = new T.MeshStandardMaterial({ side: T.DoubleSide, vertexColors: true })
geo.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(n * n * 3), 3))
const cloth = new T.Mesh(geo, material)
const wire = new T.LineSegments(
  new T.BufferGeometry(),
  new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1 }),
)
wire.geometry.setAttribute('position', geo.attributes.position)
const indices: number[] = []
for (let i = 0; i < n * n; i++) {
  if (i % n < n - 1) indices.push(i, i + 1)
  if (i + n < n * n) indices.push(i, i + n)
}
wire.geometry.setIndex(indices)
wire.frustumCulled = cloth.frustumCulled = false
scene.add(cloth, wire)
const rail = new T.Mesh(
  new T.BoxGeometry(1.6, 0.035, 0.035),
  new T.MeshStandardMaterial({ color: 0xfcecc6 }),
)
rail.position.set(0.75, 0, 1)
scene.add(rail)
let mode = 'cloth',
  paused = false,
  elapsed = 0,
  last = 0,
  previous = -1,
  ptr = 0
let particles: ReturnType<typeof createParticles> | undefined
const steps = 360,
  stride = 3
function restart() {
  elapsed = 0
  previous = -1
  if (mode === 'air') {
    particles?.dispose()
    particles = createParticles(tracers, cfg.particles, cfg.seed)
    particles.step([cfg.wind, 1], 0)
  } else {
    ptr = simulate(Number(mode === 'water'), n, steps, stride, slider.valueAsNumber)
    if (!ptr) throw Error('Surface simulation failed')
  }
}
function update() {
  const water = mode === 'water'
  if (water) cfg.bump = slider.valueAsNumber
  else cfg.wind = slider.valueAsNumber
  document.querySelector('output')!.textContent = slider.value + (water ? ' m' : ' m/s')
}
function select(kind: string) {
  mode = kind
  const water = kind === 'water',
    air = kind === 'air'
  for (const id of ['cloth', 'water', 'air']) get(id).setAttribute('aria-pressed', String(kind === id))
  tracers.hidden = !air
  canvas.hidden = air
  rail.visible = kind === 'cloth'
  slider.min = water ? '0.01' : '-10'
  slider.max = water ? '0.5' : '10'
  slider.step = water ? '0.01' : '0.1'
  slider.value = String(water ? cfg.bump : cfg.wind)
  get('label').textContent = water ? 'Bump' : 'Wind'
  get('details').textContent = air
    ? 'WebGL 2 transform feedback · 64 × 40 m periodic field with synthetic shear. Particles move independently of the flight controller.'
    : water
      ? 'Rust / WASM · 12 m closed pond with a 1 m resting depth. Color shows water height. Drag to orbit.'
      : 'Rust / WASM · 1.5 × 1 m sheet with a pinned top edge. Drag to orbit and inspect the folds.'
  material.roughness = water ? 0.19 : 0.8
  orbit.target.set(water ? 0 : 0.75, water ? 0 : 0.2, water ? 1 : 0.58)
  camera.position.set(...((water ? [9, -15, 12] : [1.6, -1.95, -0.32]) as [number, number, number]))
  orbit.update()
  update()
  restart()
}
function resize(c: HTMLCanvasElement) {
  const ratio = Math.min(devicePixelRatio, 2)
  const w = Math.round(c.clientWidth * ratio),
    h = Math.round(c.clientHeight * ratio)
  if (!w || !h) return
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
    if (c === canvas) {
      renderer.setSize(w, h, false)
      camera.aspect = w / h
      camera.fov = 38 * Math.max(1, Math.min(2, h / w))
      camera.updateProjectionMatrix()
    }
  }
}
const color = new T.Color()
function frame(now: number) {
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 0
  last = now
  if (!paused) elapsed += dt
  if (mode === 'air') {
    resize(tracers)
    particles!.step([cfg.wind, 1], paused ? 0 : dt)
    get('data').textContent = cfg.particles.toLocaleString() + ' GPU tracers'
  } else {
    resize(canvas)
    const water = mode === 'water',
      hz = water ? 60 : 120
    const index = Math.floor((elapsed * hz) / stride) % (steps / stride + 1)
    if (index !== previous) {
      previous = index
      const positions = new Float64Array(memory.buffer, ptr + index * n * n * 24, n * n * 3)
      const { position, color: colors } = geo.attributes
      position.array.set(positions)
      for (let i = 0; i < n * n; i++) {
        if (water)
          color.setHSL(
            0.52,
            0.76,
            T.MathUtils.clamp(0.23 + (positions[i * 3 + 2] - 1) * 1.1, 0.09, 0.73),
          )
        else color.set(Math.floor((i / n) * 7) % 2 ? 0xf9bd65 : 0xec6747)
        colors.setXYZ(i, color.r, color.g, color.b)
      }
      position.needsUpdate = colors.needsUpdate = true
      geo.computeVertexNormals()
      get('data').textContent =
        n + ' × ' + n + ' · ' + hz + ' Hz · ' + ((index * stride) / hz).toFixed(2) + ' s'
    }
    renderer.render(scene, camera)
  }
  requestAnimationFrame(frame)
}
for (const id of ['cloth', 'water', 'air']) get(id).onclick = () => select(id)
get('pause').onclick = () => {
  paused = !paused
  get('pause').textContent = paused ? 'Resume' : 'Pause'
}
get('restart').onclick = restart
slider.oninput = update
slider.onchange = restart
select('cloth')
requestAnimationFrame(frame)
