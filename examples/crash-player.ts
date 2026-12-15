import { hoodView } from './hood-view.js'
import { TessellateModifier } from 'three/addons/modifiers/TessellateModifier.js'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import * as T from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import R from '@dimforge/rapier3d-compat'
import { buildMeshes } from '../src/game/meshes.js'
import { range, dt, type Axle } from './crash-sim.js'
import { yard } from './crash-yard.js'
import type { Frame } from '../src/types.js'

const el = (id: string) => document.getElementById(id)!
async function start() {
  await R.init()
  const { frame, wheels, owner }: { frame: Frame; wheels: Axle[]; owner: Record<string, number> } =
    JSON.parse(el('data').textContent!)
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(48, 1, 0.05, 500)
  camera.up.set(0, 0, 1)
  const renderer = new T.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.04
  document.body.append(renderer.domElement)
  function resize() {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  }
  resize()
  window.addEventListener('resize', resize)
  scene.background = new T.Color(0x98d4ff)
  scene.fog = new T.FogExp2(0xc7d8e1, 0.009)
  const pm = new T.PMREMGenerator(renderer),
    room = new RoomEnvironment()
  scene.environment = pm.fromScene(room).texture
  scene.environmentIntensity = 0.65
  room.dispose()
  pm.dispose()
  const sun = new T.DirectionalLight(0xfff1d8, 3.3)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 0.1, far: 90 })
  sun.shadow.normalBias = 0.015
  scene.add(sun, sun.target, new T.HemisphereLight(0xe2edff, 0xa39a91, 1.2))
  yard(scene)
  const car = new T.Group()
  scene.add(car)
  const hubs = wheels.map(() => new T.Group())
  car.add(...hubs)
  const buckets = new Map<string, T.BufferGeometry[]>()
  const materials = new Map<string, T.MeshStandardMaterial>()
  for (const [id, mesh] of buildMeshes(new T.Scene(), frame).meshes) {
    // The deformable panel replaces the source assembly's rigid hood insert.
    if (id === 'part3') continue
    const name = frame.model.objects[id].material
    mesh.updateMatrix()
    const key = owner[id] + '/' + name
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(mesh.geometry.clone().applyMatrix4(mesh.matrix))
    materials.set(key, mesh.material)
  }
  const shells: T.BufferGeometry[] = []
  const refine = new TessellateModifier(0.145, 10)
  const normals = new Map<T.BufferGeometry, Float32Array>()
  for (const [key, list] of buckets) {
    let geo = mergeGeometries(list)
    if (key.startsWith('-1/')) {
      geo.computeBoundingBox()
      if (geo.boundingBox!.max.y > 0.6) geo = mergeVertices(refine.modify(geo))
      normals.set(geo, new Float32Array(geo.attributes.normal.array))
    }
    const mesh = new T.Mesh(geo, materials.get(key)!)
    mesh.castShadow = mesh.receiveShadow = true
    const group = hubs[Number(key.split('/')[0])]
    if (!group) shells.push(geo)
    ;(group ?? car).add(mesh)
  }
  const panel = hoodView(car, materials.get('-1/auto_copper')!)
  let paused = false
  const rest = Float32Array.from(shells.flatMap((g) => Array.from(g.attributes.position.array)))
  function deform(data: ArrayLike<number>) {
    let offset = 0
    for (const geo of shells) {
      const attr = geo.attributes.position
      for (let i = 0; i < attr.array.length; i++) attr.array[i] = data[offset++]
      attr.needsUpdate = true
      if (data === rest) {
        geo.attributes.normal.array.set(normals.get(geo)!)
        geo.attributes.normal.needsUpdate = true
      } else geo.computeVertexNormals()
      geo.computeBoundingSphere()
    }
  }
  let lane = 1,
    sim = range(wheels, lane, rest)
  const targets = sim.targets.map(({ kind, size }, i) => {
    const g = new T.BoxGeometry(...size)
    const mat = new T.MeshStandardMaterial({
      color: kind === 'brick' ? (i % 2 ? 0xff6615 : 0xffebce) : kind === 'post' ? 0xffb51a : 0x414e5e,
    })
    const mesh = new T.Mesh(g, mat)
    mesh.castShadow = mesh.receiveShadow = true
    mesh.add(
      new T.LineSegments(
        new T.EdgesGeometry(g),
        new T.LineBasicMaterial({ color: 0x30271f, transparent: true, opacity: 0.42 }),
      ),
    )
    if (kind !== 'brick') {
      for (let j = -1; j <= 1; j++) {
        const stripe = new T.Mesh(
          new T.BoxGeometry(size[0] + 0.01, 0.016, 0.13),
          new T.MeshBasicMaterial({ color: kind === 'wall' ? 0xff8e19 : 0x22272e }),
        )
        stripe.position.set(0, -size[1] / 2, j * 0.44)
        mesh.add(stripe)
      }
    }
    scene.add(mesh)
    return mesh
  })
  // Preserve a line of sight to the chassis, including when reversing
  // into a barrier. Only the view changes, never the collision geometry.
  const blockers = targets.flatMap((mesh, i) => {
    if (sim.targets[i].kind === 'brick') return []
    const bounds = new T.Box3().setFromObject(mesh)
    const materials: T.Material[] = []
    mesh.traverse((child) => {
      if (child instanceof T.Mesh || child instanceof T.LineSegments) materials.push(child.material)
    })
    return [{ mesh, bounds, materials }]
  })
  const sight = new T.Ray()
  const intersection = new T.Vector3()
  const keys = new Set<string>()
  let recording: number[] = [],
    play = false,
    tick = 0,
    peak = 0,
    work = 0,
    depth = 0,
    hit = -1,
    slow = false,
    view = 0,
    angle = 0,
    elevation = 0,
    drag = false
  const slowButton = el('slow')
  function reset(next: number, replay = false) {
    if (replay && recording.length === 0) return
    sim.world.free()
    lane = next
    sim = range(wheels, lane, rest)
    play = replay
    paused = false
    if (!play) recording = []
    tick = peak = work = depth = angle = elevation = 0
    hit = -1
    el('region').textContent = 'CRUSH CM'
    document.body.dataset.tick = '0'
    deform(rest)
    keys.clear()
    document
      .querySelectorAll<HTMLElement>('[data-lane]')
      .forEach((b) => b.classList.toggle('active', Number(b.dataset.lane) === lane))
  }
  const actions: Record<string, () => void> = {
    p: () => {
      paused = !paused
    },
    b: () => {
      panel.wire.visible = !panel.wire.visible
      el('structure').classList.toggle('active', panel.wire.visible)
      el('legend').hidden = !panel.wire.visible
      angle = elevation = 0
    },
    r: () => reset(lane),
    v: () => reset(lane, true),
    t: () => {
      slow = !slow
      slowButton.classList.toggle('active', slow)
    },
    c: () => {
      view = (view + 1) % 3
      angle = elevation = 0
    },
  }
  el('structure').onclick = actions.b
  for (const [i, id] of ['reset', 'watch', 'slow', 'view'].entries()) el(id).onclick = actions['rvtc'[i]]
  document.querySelectorAll<HTMLElement>('[data-lane]').forEach((b) => {
    b.onclick = actions[String(Number(b.dataset.lane) + 1)] = () => reset(Number(b.dataset.lane))
  })
  document.querySelectorAll<HTMLElement>('[data-key]').forEach((b) => {
    b.onpointerdown = (e) => {
      b.setPointerCapture(e.pointerId)
      keys.add(b.dataset.key!)
    }
    b.onlostpointercapture = () => keys.delete(b.dataset.key!)
  })
  window.onkeydown = (e) => {
    if (e.key === ' ') e.preventDefault()
    const key = e.key.toLowerCase()
    if (!e.repeat) actions[key]?.()
    keys.add(key)
  }
  window.onkeyup = (e) => keys.delete(e.key.toLowerCase())
  window.onblur = () => keys.clear()
  const canvas = renderer.domElement
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId)
    drag = true
  }
  canvas.onlostpointercapture = () => (drag = false)
  canvas.onpointermove = (e) => {
    if (drag) {
      angle -= e.movementX * 0.009
      elevation = T.MathUtils.clamp(elevation + e.movementY * 0.01, -0.15, 1)
    }
  }
  const key = (k: string) => Number(keys.has(k))
  function advance() {
    if (paused || (play && tick >= recording.length)) return
    const input = play
      ? recording[tick]
      : key('w') + 2 * key('s') + 4 * key('a') + 8 * key('d') + 16 * key(' ')
    if (!play && !tick && !input) return
    if (!play) recording.push(input)
    const result = sim.step(
      (input & 1) - ((input >> 1) & 1),
      ((input >> 2) & 1) - ((input >> 3) & 1),
      !!(input & 16),
    )
    if (result.damage && result.strongest && result.damage.work > 0) {
      if (hit < 0) hit = tick
      peak = Math.max(peak, result.speed)
      depth = sim.depths[result.strongest]
      el('region').textContent = result.strongest.toUpperCase() + ' CM'
      work += result.damage.work
      deform(result.damage.positions)
    }
    tick++
  }
  function draw() {
    el('failed').textContent = String(panel.update(sim.panel))
    car.position.copy(sim.car.translation())
    car.quaternion.copy(sim.car.rotation())
    hubs.forEach((hub, i) => {
      const { x, y } = wheels[i]
      hub.position.set(
        x,
        y + 0.28 * (y > 0 ? -sim.depths.front : sim.depths.rear),
        tick ? -(sim.motor.wheelSuspensionLength(i) ?? 0.275) : -0.275,
      )
      hub.rotation.set(-(sim.motor.wheelRotation(i) ?? 0), 0, sim.motor.wheelSteering(i) ?? 0, 'ZXY')
    })
    sim.targets.forEach(({ collider }, i) => {
      targets[i].position.copy(collider.translation())
      targets[i].quaternion.copy(collider.rotation())
    })
    const age = hit < 0 ? -1 : tick - hit
    const auto = age < 0 ? 0 : T.MathUtils.smoothstep(age, 0, 70)
    const azimuth = angle + [0.46 + auto * 1.55, 2.4, 0][view]
    const dist = (view === 2 ? 10 : 6.8 - auto * 1.3) / Math.min(1, camera.aspect)
    const pitch = (view === 2 ? 1.12 : 0.33) + elevation
    const offset = new T.Vector3(
      Math.sin(azimuth) * Math.cos(pitch),
      -Math.cos(azimuth) * Math.cos(pitch),
      Math.sin(pitch),
    ).multiplyScalar(dist)
    camera.position.copy(car.position).add(offset)
    camera.lookAt(car.position.clone().add(new T.Vector3(0, view === 0 ? 1.1 - auto * 0.6 : 0, 0.18)))
    if (panel.wire.visible) {
      const focus = new T.Vector3(0, 1.36 - sim.depths.front * 0.45, 0.13)
        .applyQuaternion(car.quaternion)
        .add(car.position)
      const bearing = angle + 0.54
      const tilt = 0.84 + elevation * 0.55
      offset
        .set(Math.sin(bearing) * Math.cos(tilt), -Math.cos(bearing) * Math.cos(tilt), Math.sin(tilt))
        .applyQuaternion(car.quaternion)
        .multiplyScalar(3.1 / Math.min(1, camera.aspect))
      camera.position.copy(focus).add(offset)
      camera.lookAt(focus)
    }
    sight.origin.copy(car.position)
    sight.direction.subVectors(camera.position, car.position).normalize()
    for (const { mesh, bounds, materials } of blockers) {
      // Static obstacles have no rotation. Keep the original local bounds.
      const localRay = sight.clone()
      localRay.origin.sub(mesh.position)
      const obstructs =
        localRay.intersectBox(bounds, intersection) !== null &&
        intersection.distanceTo(localRay.origin) < camera.position.distanceTo(car.position)
      for (const material of materials) {
        if (material.transparent === obstructs) continue
        material.transparent = obstructs
        material.opacity = obstructs ? 0.13 : 1
        material.depthWrite = !obstructs
        material.needsUpdate = true
      }
    }
    sun.position.copy(car.position).add(new T.Vector3(-14, -16, 24))
    sun.target.position.copy(car.position)
    el('speed').textContent = String(Math.round(new T.Vector3().copy(sim.car.linvel()).length() * 3.6))
    el('crush').textContent = String(Math.round(depth * 100))
    el('hit').textContent = hit < 0 ? '—' : String(Math.round(peak * 3.6))
    el('work').textContent = String(Math.round(work / 1000))
    el('mode').textContent = paused
      ? 'PAUSED'
      : play
        ? tick === recording.length
          ? 'REPLAY END'
          : 'REPLAY'
        : !tick
          ? 'READY'
          : age >= 0
            ? 'IMPACT'
            : 'LIVE'
    el('hint').hidden = tick > 0 || panel.wire.visible
    document.body.dataset.tick = String(tick)
    renderer.render(scene, camera)
  }
  reset(lane)
  let last = performance.now(),
    clock = 0
  renderer.setAnimationLoop((now) => {
    clock += Math.min(0.12, (now - last) / 1000) * (slow ? 0.2 : hit >= 0 && tick - hit < 45 ? 0.34 : 1)
    last = now
    while (clock >= dt) {
      advance()
      clock -= dt
    }
    draw()
  })
}
start().catch((e) => {
  el('mode').textContent = String(e)
  console.error(e)
})
