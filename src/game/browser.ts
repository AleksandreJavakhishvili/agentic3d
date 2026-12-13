import * as T from 'three'
import type { Frame } from '../types.js'
import { hz, start, type Level } from './simulation.js'

const { frame, level }: { frame: Frame; level: Level } = JSON.parse(
  document.querySelector('#data')!.textContent!,
)
const { scene, model } = frame
const pickups = level.targets.map((t) => t.id)
document.title = document.querySelector('h1')!.textContent = scene.name
const score = document.querySelector('output')!
const win = document.querySelector<HTMLElement>('#win')!
const statusLine = document.querySelector<HTMLElement>('#progress')!
const instructions = []
if (level.switches.length) instructions.push('Touch switches to open gates')
if (level.checkpoints.length) instructions.push('Follow glowing pads')
if (level.hazards.length) instructions.push('Avoid hazards')
statusLine.textContent = instructions.join(' · ')
const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
document.body.append(renderer.domElement)
const world = new T.Scene()
const geometry = new Map<string, T.BufferGeometry>()
for (const [id, g] of Object.entries(model.meshes)) {
  const buffer = new T.BufferGeometry()
  buffer.setAttribute('position', new T.Float32BufferAttribute(g.positions, 3))
  buffer.setIndex(g.indices)
  if (g.normals) buffer.setAttribute('normal', new T.Float32BufferAttribute(g.normals, 3))
  else buffer.computeVertexNormals()
  geometry.set(id, buffer)
}
const meshes = new Map<string, T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>>()
for (const [id, obj] of Object.entries(model.objects)) {
  const material = scene.materials[obj.material]
  const mesh = new T.Mesh(
    geometry.get(obj.mesh),
    new T.MeshStandardMaterial({
      color: material.color,
      roughness: material.roughness,
      metalness: material.kind === 'metal' ? 0.35 : 0,
      emissive: pickups.includes(id) ? material.color : 0,
      emissiveIntensity: 0.45,
    }),
  )
  mesh.applyMatrix4(new T.Matrix4().fromArray(obj.matrix))
  mesh.castShadow = id !== level.floor
  mesh.receiveShadow = true
  meshes.set(id, mesh)
  world.add(mesh)
}
const player = meshes.get(level.player)!
const origin = player.position.clone()
const floor = new T.Box3().setFromObject(meshes.get(level.floor)!)
const center = floor.getCenter(new T.Vector3())
const size = floor.getSize(new T.Vector3())
const span = Math.max(size.x, size.y, size.z)
world.add(new T.HemisphereLight(0xfff6ed, 0xb1cfff, 1.65))
const sun = new T.DirectionalLight(0xffedd2, 2.3)
sun.target.position.copy(center)
sun.position.copy(center).addScaledVector(new T.Vector3(-0.55, 0.55, 1), span)
sun.castShadow = true
sun.shadow.mapSize.set(1024, 1024)
Object.assign(sun.shadow.camera, {
  left: -span,
  right: span,
  top: span,
  bottom: -span,
  near: span * 0.01,
  far: span * 4,
})
sun.shadow.camera.updateProjectionMatrix()
sun.shadow.normalBias = span * 0.001
world.add(sun, sun.target)
const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01 * span, span * 6)
camera.up.set(0, 0, 1)
camera.position.copy(center).addScaledVector(new T.Vector3(0, -1.4, 2), span)
camera.lookAt(center)
function resize() {
  renderer.setSize(innerWidth, innerHeight)
  const aspect = innerWidth / innerHeight
  const landscape = innerHeight <= 480 && aspect > 1
  const half =
    Math.max(
      size.x / aspect / (landscape ? 0.53 : 0.91),
      (size.y * 0.82 + size.z * 0.58) / (landscape ? 0.84 : 0.66),
    ) / 2
  camera.left = -half * aspect
  camera.right = half * aspect
  camera.top = half
  camera.bottom = -half
  camera.updateProjectionMatrix()
}
resize()
addEventListener('resize', resize)

let run = start(level)
const keys = new Set<string>()
const touches = new Map<number, HTMLButtonElement>()
function release() {
  keys.clear()
  for (const button of touches.values()) button.classList.remove('held')
  touches.clear()
}
function restart() {
  release()
  run = start(level)
}
document.querySelector('#reset')!.addEventListener('click', restart)
win.querySelector('button')!.onclick = restart
window.addEventListener('keydown', (e) => {
  if (e.repeat) return
  if (e.code === 'KeyR') restart()
  else keys.add(e.code)
})
window.addEventListener('keyup', (e) => keys.delete(e.code))
window.addEventListener('blur', release)
document.addEventListener('visibilitychange', release)
for (const button of document.querySelectorAll<HTMLButtonElement>('#pad button')) {
  button.onpointerdown = (e) => {
    button.setPointerCapture(e.pointerId)
    touches.set(e.pointerId, button)
    button.classList.add('held')
  }
  button.onlostpointercapture = (e) => {
    touches.delete(e.pointerId)
    button.classList.remove('held')
  }
}
function held(arrow: string, key: string) {
  return Number(
    keys.has(arrow) || keys.has(key) || [...touches.values()].some((b) => b.dataset.key === arrow),
  )
}
let last = performance.now(),
  pending = 0
function draw(now: number) {
  pending += (Math.min(100, now - last) * hz) / 1000
  last = now
  while (pending >= 1) {
    run.step(
      held('ArrowRight', 'KeyD') - held('ArrowLeft', 'KeyA'),
      held('ArrowUp', 'KeyW') - held('ArrowDown', 'KeyS'),
    )
    pending--
  }
  const { x, y, collected, won } = run.state
  player.position.set(origin.x + x - level.spawn.x, origin.y + y - level.spawn.y, origin.z)
  for (const [i, id] of pickups.entries()) {
    const mesh = meshes.get(id)!
    mesh.visible = !collected.has(id)
    mesh.position.z = model.objects[id].matrix[14] + span * 0.009 * Math.sin(now * 0.003 + i)
  }
  const { activated, opened, checkpoints, failures } = run.state
  for (const door of level.doors) meshes.get(door.id)!.visible = !opened.has(door.id)
  for (const pad of level.switches) {
    const material = meshes.get(pad.id)!.material
    material.emissive.copy(material.color)
    material.emissiveIntensity = activated.has(pad.id) ? 0 : 0.65
  }
  for (const [index, pad] of level.checkpoints.entries()) {
    const material = meshes.get(pad.id)!.material
    material.emissive.set(scene.materials[model.objects[pad.id].material].color)
    material.emissiveIntensity = index === checkpoints.length ? 1 + 0.6 * Math.sin(now * 0.005) : 0
    material.color.copy(material.emissive)
    if (index !== checkpoints.length)
      material.color.multiplyScalar(index < checkpoints.length ? 0.15 : 0.45)
  }
  const value =
    '◆ ' +
    collected.size +
    ' / ' +
    pickups.length +
    (level.switches.length ? '\nSwitches ' + activated.size + ' / ' + level.switches.length : '') +
    (level.checkpoints.length ? '\nPads ' + checkpoints.length + ' / ' + level.checkpoints.length : '') +
    (level.hazards.length ? '\nRetries ' + failures : '')
  if (score.value !== value) score.value = value
  win.hidden = !won
  renderer.render(world, camera)
  requestAnimationFrame(draw)
}
requestAnimationFrame(draw)
