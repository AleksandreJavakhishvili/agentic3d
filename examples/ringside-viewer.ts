import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Model, Scene } from '../src/types.js'

async function start() {
  const bytes = Uint8Array.from(atob(document.querySelector('#data')!.textContent!), (c) =>
    c.charCodeAt(0),
  )
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const { model, materials }: { model: Model; materials: Scene['materials'] } = await new Response(
    stream,
  ).json()
  const canvas = document.querySelector('canvas')!
  const renderer = new T.WebGLRenderer({ canvas, antialias: true })
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.06
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(22, 1, 10, 2200)
  camera.up.set(0, 0, 1)
  scene.background = new T.Color(0x050611)
  const center = new T.Vector3(0, 0, 140)
  const batches = new Map<string, T.BufferGeometry[]>()
  for (const { mesh, matrix, material } of Object.values(model.objects)) {
    const { positions, indices, normals } = model.meshes[mesh]
    const geo = new T.BufferGeometry()
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geo.setIndex(indices)
    if (normals) geo.setAttribute('normal', new T.Float32BufferAttribute(normals, 3))
    else geo.computeVertexNormals()
    geo.applyMatrix4(new T.Matrix4().fromArray(matrix))
    if (!batches.has(material)) batches.set(material, [])
    batches.get(material)!.push(geo)
  }
  for (const [id, geos] of batches) {
    const { color, roughness } = materials[id]
    const mat = new T.MeshStandardMaterial({ color, roughness: Math.max(0.24, roughness) })
    const part = new T.Mesh(mergeGeometries(geos), mat)
    part.castShadow = part.receiveShadow = true
    scene.add(part)
  }
  const hemi = new T.HemisphereLight(0xe2eaff, 0x985270, 0.68)
  hemi.position.set(0, 0, 1)
  scene.add(hemi)
  function spot(
    x: number,
    y: number,
    z: number,
    target: number,
    color: number,
    power: number,
    angle: number,
    shadow = false,
  ) {
    const light = new T.SpotLight(color, power, 0, angle, 0.75, 2)
    light.position.set(x, y, z)
    light.target.position.set(target, 0, 152)
    light.castShadow = shadow
    light.shadow.mapSize.set(1536, 1536)
    light.shadow.camera.near = 40
    light.shadow.camera.far = 640
    light.shadow.bias = -0.00015
    light.shadow.normalBias = 0.24
    light.shadow.radius = 2
    scene.add(light, light.target)
  }
  spot(0, -155, 362, 0, 0xffe3c3, 360000, 0.86, true)
  spot(0, 140, 304, 0, 0xffefd6, 400000, 1.05)
  for (const s of [-1, 1]) {
    spot(s * 204, 80, 218, s * 102, s < 0 ? 0xff1422 : 0x146aff, 330000, 0.95)
    spot(s * 215, -120, 100, s * 100, s < 0 ? 0xff222a : 0x246aff, 55000, 0.91)
  }
  // A distant curved bank of seating, floodlights and light scattered in the rafters.
  let seed = 82
  function random() {
    seed = (seed * 16807) % 2147483647
    return seed / 2147483647
  }
  const backdrop = document.createElement('canvas')
  backdrop.width = 3072
  backdrop.height = 1536
  const ctx = backdrop.getContext('2d')!
  ctx.fillStyle = '#040510'
  ctx.fillRect(0, 0, 3072, 1536)
  function glow(x: number, y: number, r: number, c: string) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, c)
    g.addColorStop(1, 'transparent')
    ctx.fillStyle = g
    ctx.fillRect(x - r, y - r, r * 2, r * 2)
  }
  ctx.globalCompositeOperation = 'lighter'
  glow(1536, 755, 515, '#363045')
  for (const side of [-1, 1]) {
    const tint = side < 0 ? '#94101f' : '#063aa2'
    glow(1536 + side * 420, 748, 540, tint)
    for (let row = 0; row < 12; row++)
      for (let j = 0; j < 100; j++) {
        const dx = random() * 1100
        const y = 812 + row * 27 - dx * dx * 0.00023 + random() * 16
        ctx.globalAlpha = random() ** 5 * 0.42
        glow(1536 + side * dx, y, 3 + random() * 12, random() < 0.12 ? '#ffd4ac' : tint)
      }
    ctx.globalAlpha = 1
    for (const dx of [128, 415, 720]) {
      const x = 1536 + dx * side,
        y = 535 - dx * 0.095
      glow(x, y, 225, tint)
      glow(x, y, 85, '#916f80')
      for (let i = -3; i <= 3; i++)
        for (let j = 0; j < 2; j++) {
          const px = x + i * 17,
            py = y + j * 15 - side * i * 3
          glow(px, py, 24, side < 0 ? '#ffa692' : '#91baff')
          glow(px, py, 11, '#ffffff')
        }
    }
  }
  const texture = new T.CanvasTexture(backdrop)
  texture.colorSpace = T.SRGBColorSpace
  const stands = new T.Mesh(
    new T.PlaneGeometry(2560, 1280),
    new T.MeshBasicMaterial({ map: texture, toneMapped: false }),
  )
  stands.rotation.x = Math.PI / 2
  stands.position.set(0, 690, 140)
  scene.add(stands)
  for (const z of [50, 89, 128]) {
    const rope = new T.Mesh(
      new T.CylinderGeometry(2, 2, 1300, 16),
      new T.MeshStandardMaterial({
        color: z === 128 ? 0x935053 : 0x73718a,
        emissive: 0x201728,
        roughness: 0.54,
      }),
    )
    rope.rotation.z = Math.PI / 2
    rope.position.set(0, 154, z)
    scene.add(rope)
    for (const x of [-218, 218]) {
      const wrap = new T.Mesh(
        new T.CylinderGeometry(2.22, 2.22, 24, 16),
        new T.MeshStandardMaterial({ color: 0x191827 }),
      )
      wrap.rotation.z = Math.PI / 2
      wrap.position.set(x, 154, z)
      scene.add(wrap)
    }
  }
  const dustGeo = new T.BufferGeometry()
  dustGeo.setAttribute(
    'position',
    new T.Float32BufferAttribute(
      Array.from({ length: 650 }, () => [
        (random() - 0.5) * 820,
        random() * 610 - 210,
        random() * 410 - 50,
      ]).flat(),
      3,
    ),
  )
  const dust = new T.Points(
    dustGeo,
    new T.PointsMaterial({
      size: 1.65,
      color: 0xffdec1,
      opacity: 0.39,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
    }),
  )
  scene.add(dust)
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let playing = !reduced.matches,
    x = 0,
    y = 0,
    tx = 0,
    ty = 0,
    time = 0,
    last = 0,
    frame = 0
  function request() {
    if (!frame) frame = requestAnimationFrame(draw)
  }
  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.8, 2000 / w))
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.fov = T.MathUtils.radToDeg(2 * Math.atan(Math.max(190, 354 / camera.aspect) / 1000))
    camera.updateProjectionMatrix()
    request()
  }
  function draw(now: number) {
    frame = 0
    const dt = Math.min(0.055, (now - last) / 1000)
    last = now
    if (playing) time += dt
    const k = reduced.matches ? 1 : 1 - Math.exp(-dt * 7)
    x += (tx - x) * k
    y += (ty - y) * k
    const az = 0.31 * x + 0.024 * Math.sin(time * 0.58),
      el = 0.13 * y + 0.012 * Math.sin(time * 0.78)
    const radius = 500 * Math.cos(el)
    camera.position.set(radius * Math.sin(az), -radius * Math.cos(az), 140 + 500 * Math.sin(el))
    camera.lookAt(center)
    dust.position.set(10 * Math.sin(time * 0.23), 0, 13 * Math.sin(time * 0.32))
    dust.rotation.z = time * 0.012
    renderer.render(scene, camera)
    if (playing || Math.abs(x - tx) + Math.abs(y - ty) > 0.0001) request()
  }
  const button = document.querySelector<HTMLButtonElement>('#motion')!
  function motion(value: boolean) {
    playing = value
    button.title = (playing ? 'Pause' : 'Play') + ' ambient motion (Space)'
    button.setAttribute('aria-label', button.title)
    button
      .querySelector('path')!
      .setAttribute('d', playing ? 'M5 4h5v16H5zM14 4h5v16h-5z' : 'M6 3v18l15-9z')
    request()
  }
  function aim(a: number, b: number) {
    tx = T.MathUtils.clamp(a, -1, 1)
    ty = T.MathUtils.clamp(b, -1, 1)
    request()
  }
  function reset() {
    time = 0
    aim(0, 0)
  }
  button.onclick = () => motion(!playing)
  document.querySelector<HTMLButtonElement>('#reset')!.onclick = reset
  reduced.onchange = () => motion(!reduced.matches)
  function point(e: PointerEvent) {
    if (reduced.matches && !e.buttons) return
    const rect = canvas.getBoundingClientRect()
    aim((2 * e.clientX) / rect.width - 1, 1 - (2 * (e.clientY - rect.top)) / rect.height)
  }
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId)
    point(e)
  }
  canvas.onpointermove = point
  canvas.onpointerleave = (e) => {
    if (e.pointerType === 'mouse' && !reduced.matches) aim(0, 0)
  }
  window.onkeydown = (e) => {
    switch (e.key) {
      case 'ArrowLeft':
        aim(tx - 0.22, ty)
        break
      case 'ArrowRight':
        aim(tx + 0.22, ty)
        break
      case 'ArrowUp':
        aim(tx, ty + 0.22)
        break
      case 'ArrowDown':
        aim(tx, ty - 0.22)
        break
      case 'Home':
      case 'Escape':
        reset()
        break
      case ' ':
        if (e.target instanceof HTMLButtonElement) return
        if (!e.repeat) motion(!playing)
        break
      default:
        return
    }
    e.preventDefault()
  }
  window.onresize = resize
  resize()
  motion(playing)
}
start().catch((error) => {
  console.error(error)
  document.querySelector('span')!.textContent = 'Unable to start. Use a browser with WebGL 2 enabled.'
})
