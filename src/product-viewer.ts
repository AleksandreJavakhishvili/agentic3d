import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { studioMap } from './studio-map.js'

const output = document.querySelector('output')!
async function start() {
  const source = document.getElementById('model')!
  const bytes = Uint8Array.from(atob(source.textContent!), (c) => c.charCodeAt(0))
  source.remove()
  document.querySelector('a')!.href = URL.createObjectURL(
    new Blob([bytes], { type: 'model/gltf-binary' }),
  )
  const scene = new T.Scene()
  const asset = await new GLTFLoader().parseAsync(bytes.buffer, '')
  scene.add(asset.scene)
  const canvas = document.querySelector('canvas')!
  const renderer = new T.WebGLRenderer({ canvas, antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.setClearColor(0xf1f1ef)
  scene.environment = studioMap()
  // The shared panorama is authored in Z-up coordinates, glTF is Y-up.
  scene.environmentRotation.x = -Math.PI / 2
  const bounds = new T.Box3().setFromObject(scene, true)
  const { center, radius } = bounds.getBoundingSphere(new T.Sphere())
  if (!(radius > 0)) throw Error('No visible geometry')
  const camera = new T.PerspectiveCamera(35, 1, radius / 100, radius * 100)
  const orbit = new OrbitControls(camera, canvas)
  orbit.minDistance = radius * 0.1
  orbit.maxDistance = radius * 40
  const draw = () => renderer.render(scene, camera)
  const reset = () => {
    const halfAngle = T.MathUtils.degToRad(camera.fov / 2)
    const angle = Math.atan(Math.tan(halfAngle) * Math.min(1, camera.aspect))
    orbit.target.copy(center)
    camera.position
      .set(0.75, 0.29, 1)
      .setLength((radius * 1.04) / Math.sin(angle))
      .add(center)
    orbit.update()
    draw()
  }
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    draw()
  }
  resize()
  reset()
  new ResizeObserver(resize).observe(canvas)
  orbit.addEventListener('change', draw)
  const light = document.querySelector('input')!
  light.oninput = () => {
    scene.environmentRotation.y = T.MathUtils.degToRad(light.valueAsNumber)
    draw()
  }
  document.getElementById('reset')!.onclick = () => {
    light.value = '0'
    scene.environmentRotation.y = 0
    reset()
  }
  const wire = document.getElementById('wire')!
  wire.onclick = () => {
    const active = wire.getAttribute('aria-pressed') !== 'true'
    wire.setAttribute('aria-pressed', String(active))
    scene.traverse((m) => {
      if (m instanceof T.Mesh)
        for (const material of Array.isArray(m.material) ? m.material : [m.material])
          material.wireframe = active
    })
    draw()
  }
  if (asset.animations.length) {
    const mixer = new T.AnimationMixer(asset.scene)
    const action = mixer.clipAction(asset.animations[0]).play()
    const play = document.createElement('button')
    document.querySelector('header')!.insertBefore(play, wire)
    const toggle = (paused: boolean) => {
      action.paused = paused
      play.textContent = paused ? 'Play turntable' : 'Pause turntable'
      let last = performance.now()
      renderer.setAnimationLoop(
        paused
          ? null
          : (now) => {
              mixer.update(Math.max(0, now - last) / 1000)
              last = now
              draw()
            },
      )
    }
    play.onclick = () => toggle(!action.paused)
    toggle(matchMedia('(prefers-reduced-motion: reduce)').matches)
  }
  const dims = bounds
    .getSize(new T.Vector3())
    .toArray()
    .map((v) => (v * 1000).toFixed(2))
  output.textContent =
    dims.join(' × ') + ' mm · ' + renderer.info.render.triangles.toLocaleString('en-US') + ' triangles'
}
start().catch((error) => {
  output.textContent = 'Preview failed. ' + error.message
})
