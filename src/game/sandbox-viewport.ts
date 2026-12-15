import { updatePositions } from '../geometry-update.js'
import { panelShadows } from '../panel-shadows.js'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { stageSampler, stageTrack } from '../animation.js'
import { panels, updatePanel, viewportExposure } from '../optics.js'
import * as T from 'three'
import type { Frame } from '../types.js'
import { buildMeshes } from './meshes.js'
declare const __AGENTIC3D_STUDIO_LIGHTS__: boolean
export function sandboxViewport(frame: Frame) {
  const stage = document.querySelector('main')!
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
  renderer.shadowMap.enabled = !__AGENTIC3D_STUDIO_LIGHTS__
  renderer.shadowMap.type = T.PCFShadowMap
  stage.prepend(renderer.domElement)
  const world = new T.Scene()
  const { meshes, source, selectDetail, setupInstances } = buildMeshes(world, frame)
  for (const mesh of meshes.values()) mesh.matrixAutoUpdate = false

  const { eye, target, span } = frame.scene.camera
  const center = new T.Vector3(...target)
  const camera = new T.OrthographicCamera()
  camera.position.fromArray(eye)
  camera.up.set(0, 0, 1)
  camera.lookAt(center)
  camera.near = 0
  camera.far = camera.position.distanceTo(center) + span * 8

  const sampleStage = stageSampler(frame.scene)
  const dt = frame.scene.physics!.dt
  const tracked = frame.scene.animation?.tracks.some((t) => stageTrack(t.target))
  let keyLight: T.DirectionalLight | undefined
  let lastTick = -1
  const lights: T.RectAreaLight[] = []
  if (__AGENTIC3D_STUDIO_LIGHTS__) {
    RectAreaLightUniformsLib.init()
    renderer.toneMapping = T.ACESFilmicToneMapping
    for (const light of panels(frame.scene)) {
      const panel = new T.RectAreaLight()
      updatePanel(panel, light)
      lights.push(panel)
      world.add(panel)
    }
  } else {
    const sky = new T.HemisphereLight(0xfff8ef, 0xaabbef, 1.55)
    sky.position.set(0, 0, 1)
    const rim = new T.DirectionalLight(0xb0dfff, 1.2)
    rim.position.set(1, 1, 0.6)
    const key = new T.DirectionalLight(0xffedd5, 2.45)
    keyLight = key
    key.position.copy(center).addScaledVector(new T.Vector3(-1, -0.75, 2), span)
    key.target.position.copy(center)
    key.castShadow = true
    key.shadow.mapSize.set(1536, 1536)
    key.shadow.camera = new T.OrthographicCamera(-span, span, span, -span, 0.01 * span, 5 * span)
    key.shadow.normalBias = span * 0.0006
    key.shadow.bias = -0.00015
    world.add(sky, rim, key, key.target)
  }
  const shadows = __AGENTIC3D_STUDIO_LIGHTS__
    ? panelShadows(renderer, world, frame.scene, meshes.values())
    : undefined
  const syncInstances = setupInstances()
  const render = () => renderer.render(world, camera)
  let viewSpan = span
  function project() {
    const w = Math.max(1, stage.clientWidth),
      h = Math.max(1, stage.clientHeight)
    const aspect = w / h
    const half = (viewSpan / 2) * Math.max(1, 4 / 3 / aspect)
    camera.left = -half * aspect
    camera.right = half * aspect
    camera.top = half
    camera.bottom = -half
    camera.updateProjectionMatrix()
  }
  function resize() {
    const w = Math.max(1, stage.clientWidth),
      h = Math.max(1, stage.clientHeight)
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setSize(w, h, false)
    project()
    selectDetail(camera, renderer.domElement)
    render()
  }
  resize()
  new ResizeObserver(resize).observe(stage)

  const pose = ({
    positions,
    transforms,
    hidden,
    ticks,
    camera: followCamera,
  }: {
    camera?: Frame['scene']['camera']
    positions?: Record<string, number[]>
    transforms: Record<string, number[]>
    hidden: string[]
    ticks: number
  }) => {
    const updateStage = lastTick === -1 || (tracked && lastTick !== ticks)
    if (updateStage || followCamera) {
      lastTick = ticks
      const shot = updateStage ? sampleStage(ticks * dt) : undefined
      const view = followCamera ?? shot!.camera
      viewSpan = view.span
      camera.position.fromArray(view.eye)
      center.fromArray(view.target)
      if (keyLight && followCamera) {
        keyLight.position.sub(keyLight.target.position).add(center)
        keyLight.target.position.copy(center)
      }
      camera.lookAt(center)
      camera.far = camera.position.distanceTo(center) + viewSpan * 8
      project()
      if (__AGENTIC3D_STUDIO_LIGHTS__ && shot) {
        renderer.toneMappingExposure = viewportExposure(shot.exposure)
        shadows?.update(shot)
        panels(shot).forEach((light, i) => {
          updatePanel(lights[i], light)
        })
      }
    }
    const invisible = new Set(hidden)
    for (const [id, mesh] of meshes) {
      mesh.visible = !invisible.has(id)
      if (positions?.[id]) updatePositions(source(id), positions[id])
      mesh.matrix.fromArray(transforms[id] ?? frame.model.objects[id].matrix)
      mesh.matrixWorldNeedsUpdate = true
    }
    selectDetail(camera, renderer.domElement)
    syncInstances?.()
  }
  function draw(state: Parameters<typeof pose>[0]) {
    pose(state)
    render()
  }
  return { pose, draw, camera, renderer, meshes }
}
