import { panelShadows } from '../panel-shadows.js'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { stageSampler, stageTrack } from '../animation.js'
import { panels, updatePanel, viewportExposure } from '../optics.js'
import { createRecorder, recording, inputTicks, type Recording } from './inputs.js'
import { downloadJSON, totalTicks, maxTicks } from '../recording.js'
import * as T from 'three'
import type { Frame } from '../types.js'
import { buildMeshes } from './meshes.js'
import { createSession } from './session.js'

declare const __AGENTIC3D_STUDIO_LIGHTS__: boolean

const el = (id: string) => document.getElementById(id)!
const button = (id: string) => el(id) as HTMLButtonElement

function viewport(frame: Frame) {
  const stage = document.querySelector('main')!
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true })
  renderer.shadowMap.enabled = !__AGENTIC3D_STUDIO_LIGHTS__
  renderer.shadowMap.type = T.PCFShadowMap
  stage.prepend(renderer.domElement)
  const world = new T.Scene()
  const meshes = buildMeshes(world, frame)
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
  new ResizeObserver(() => {
    const w = Math.max(1, stage.clientWidth),
      h = Math.max(1, stage.clientHeight)
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.setSize(w, h, false)
    project()
    render()
  }).observe(stage)

  return ({
    transforms,
    hidden,
    ticks,
  }: {
    transforms: Record<string, number[]>
    hidden: string[]
    ticks: number
  }) => {
    if (lastTick === -1 || (tracked && lastTick !== ticks)) {
      lastTick = ticks
      const shot = sampleStage(ticks * dt)
      viewSpan = shot.camera.span
      camera.position.fromArray(shot.camera.eye)
      center.fromArray(shot.camera.target)
      camera.lookAt(center)
      camera.far = camera.position.distanceTo(center) + viewSpan * 8
      project()
      if (__AGENTIC3D_STUDIO_LIGHTS__) {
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
      mesh.matrix.fromArray(transforms[id] ?? frame.model.objects[id].matrix)
      mesh.matrixWorldNeedsUpdate = true
    }
    render()
  }
}

function controls() {
  const keys = new Set<string>()
  const stick = el('stick'),
    thumb = el('thumb'),
    action = button('action')
  const axis = new T.Vector2()
  let steer: number | undefined, press: number | undefined
  let queued = false
  const active = () => document.body.dataset.status === 'playing'
  function center() {
    steer = undefined
    axis.set(0, 0)
    thumb.style.transform = ''
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== steer) return
    const rect = stick.getBoundingClientRect()
    const radius = rect.width * 0.29
    axis
      .set(e.clientX - rect.left - rect.width / 2, rect.top + rect.height / 2 - e.clientY)
      .divideScalar(radius)
      .clampLength(0, 1)
    thumb.style.transform = `translate(${axis.x * radius}px,${-axis.y * radius}px)`
  }
  stick.onpointerdown = (e) => {
    if (!active() || steer !== undefined) return
    stick.setPointerCapture(e.pointerId)
    steer = e.pointerId
    move(e)
  }
  stick.onpointermove = move
  stick.onlostpointercapture = (e) => {
    if (e.pointerId === steer) center()
  }
  action.onpointerdown = (e) => {
    if (!active() || press !== undefined) return
    action.setPointerCapture(e.pointerId)
    press = e.pointerId
    queued = true
    action.classList.add('held')
  }
  action.onlostpointercapture = (e) => {
    if (e.pointerId === press) {
      press = undefined
      action.classList.remove('held')
    }
  }
  action.onclick = (e) => {
    if (e.detail === 0 && active()) queued = true
  }
  const bindings = [
    'KeyW',
    'KeyA',
    'KeyS',
    'KeyD',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Space',
  ]
  window.addEventListener('keydown', (e) => {
    if (!active() || e.metaKey || e.ctrlKey || e.altKey || !bindings.includes(e.code)) return
    e.preventDefault()
    keys.add(e.code)
    if (e.code === 'Space' && !e.repeat) queued = true
  })
  window.addEventListener('keyup', (e) => keys.delete(e.code))
  const down = (a: string, b: string) => Number(keys.has(a) || keys.has(b))
  return {
    clear() {
      center()
      keys.clear()
      press = undefined
      queued = false
      action.classList.remove('held')
    },
    sample() {
      const action = queued || press !== undefined || keys.has('Space')
      queued = false
      return {
        x: axis.x || down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft'),
        y: axis.y || down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown'),
        action,
      }
    },
  }
}

function sound() {
  let audio: AudioContext | undefined
  const toggle = button('sound')
  toggle.hidden = !window.AudioContext
  toggle.onclick = async () => {
    audio ??= new AudioContext()
    const enable = toggle.getAttribute('aria-pressed') !== 'true'
    if (enable) await audio.resume()
    else await audio.suspend()
    toggle.setAttribute('aria-pressed', String(enable))
  }
  return (...notes: number[]) => {
    if (!audio || audio.state !== 'running') return
    let start = audio.currentTime
    for (const note of notes) {
      const osc = audio.createOscillator(),
        gain = audio.createGain()
      osc.frequency.value = note
      gain.gain.setValueAtTime(0, start)
      gain.gain.linearRampToValueAtTime(0.08, start + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28)
      osc.connect(gain).connect(audio.destination)
      osc.start(start)
      osc.stop(start + 0.3)
      start += 0.095
    }
  }
}

async function main() {
  const {
    frame,
    revision,
    replay: demo,
  }: { frame: Frame; revision: number; replay?: Recording } = JSON.parse(el('data').textContent!)
  const { game, name } = frame.scene
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const { instructions, goal, player } = game
  document.title = document.querySelector('h1')!.textContent = name
  el('actionHint').hidden = el('action').hidden = !game.rules.some((rule) => rule.on.type === 'action')
  el('instructions').textContent = instructions
  el('goal').textContent = '/ ' + goal
  const draw = viewport(frame),
    input = controls(),
    play = sound()
  const pause = button('pause'),
    restart = button('restart'),
    proceed = button('continue')
  const watch = button('watch'),
    save = button('save'),
    takeover = button('takeover')
  const file = el('file') as HTMLInputElement
  let recorder = createRecorder()
  function playbackFor(source?: Recording) {
    if (source) return { source, steps: inputTicks(source.inputs), left: totalTicks(source.inputs) }
  }
  let playback = playbackFor(demo)
  let loadId = 0
  const notice = el('notice')
  let run = await createSession(frame)
  let phase: 'loading' | 'playing' | 'paused' | 'won' | 'lost' = 'loading'
  let last = 0,
    pending = 0,
    ticks = 0,
    score = 0,
    timer = 0

  function change(next: typeof phase) {
    loadId++
    document.body.dataset.status = phase = next
    el('mode').textContent = playback ? 'Replay' : 'Sandbox'
    input.clear()
    last = performance.now()
    const paused = phase === 'paused'
    const playing = phase === 'playing'
    pause.disabled = !playing && !paused
    pause.setAttribute('aria-label', paused ? 'Resume' : 'Pause')
    pause.title = paused ? 'Resume (P)' : 'Pause (P)'
    pause.querySelector('path')!.setAttribute('d', paused ? 'M8 6v12l9-6Z' : 'M8 5v14m8-14v14')
    restart.disabled = phase === 'loading'
    el('overlay').hidden = playing || restart.disabled
    document.querySelector('footer')!.inert = !playing || !!playback
    if (el('overlay').hidden) return
    button('demo').hidden = !demo || playback?.source === demo
    watch.hidden = !ticks
    watch.textContent = playback ? 'From start' : 'Watch'
    takeover.hidden = !paused || !playback
    save.disabled = watch.disabled = !recorder.ticks && !playback
    el('recording').textContent =
      ticks > maxTicks
        ? 'First ' + maxTicks + ' ticks only · recording limit reached'
        : 'Revision ' +
          revision +
          ' · ' +
          ticks +
          (playback ? ' / ' + (ticks + playback.left) : '') +
          ' ticks'
    el('summary').textContent = `Score  ${score} / ${goal}`
    el('result').textContent = paused ? 'Paused' : phase === 'won' ? 'You won!' : 'Round lost'
    el('hint').textContent = playback
      ? 'Resume the replay or take control from this tick.'
      : instructions
    proceed.textContent = paused ? 'Resume' : 'Play again'
    proceed.focus()
  }

  function refresh(initial = false) {
    const state = run.snapshot()
    draw(state)
    const delta = state.score - score
    const reset = state.events.some(
      (e) => (!('tick' in e) || Number(e.tick) > ticks) && e.type === 'reset' && e.entity === player,
    )
    ticks = state.ticks
    score = state.score
    if (initial || delta) {
      el('score').textContent = String(score)
      el('fill').style.width = T.MathUtils.clamp((score / goal) * 100, 0, 100) + '%'
    }
    if (state.status !== 'playing') {
      if (state.status === 'won') play(523, 659, 784, 1047)
      else play(330, 247, 165)
      change(state.status)
    } else if (!initial && (delta || reset)) {
      notice.textContent = delta > 0 ? '+' + delta : delta ? String(delta) : 'Back to start'
      play(delta > 0 ? 784 : 220)
      clearTimeout(timer)
      timer = window.setTimeout(() => (notice.textContent = ''), 850)
    }
  }

  function start() {
    clearTimeout(timer)
    pending = ticks = 0
    notice.textContent = ''
    change('playing')
    refresh(true)
  }
  async function restartGame(source?: Recording) {
    if (phase === 'loading') return
    clearTimeout(timer)
    change('loading')
    notice.textContent = 'Restarting…'
    run.free()
    recorder = createRecorder()
    playback = playbackFor(source)
    run = await createSession(frame)
    start()
  }
  function toggle() {
    if (phase === 'playing') change('paused')
    else if (phase === 'paused') change('playing')
  }
  pause.onclick = toggle
  restart.onclick = () => void restartGame().catch(fail)
  const currentRecording = () => playback?.source ?? recorder.snapshot()
  save.onclick = () => {
    const data = currentRecording()
    downloadJSON('sandbox-r' + revision + '-t' + totalTicks(data.inputs) + '.json', data)
  }
  watch.onclick = () => void restartGame(currentRecording()).catch(fail)
  takeover.onclick = () => {
    playback = undefined
    change('playing')
  }
  button('demo').onclick = () => void restartGame(demo).catch(fail)
  button('open').onclick = () => file.click()
  file.onchange = async () => {
    const selected = file.files?.[0]
    if (!selected) return
    file.value = ''
    const id = ++loadId
    try {
      if (selected.size > 8 * 1024 * 1024) throw Error('File too large')
      const data = recording.parse(JSON.parse(await selected.text()))
      if (!data.inputs.length) throw Error('Empty recording')
      if (id === loadId) void restartGame(data).catch(fail)
    } catch {
      if (id === loadId) el('recording').textContent = 'Choose a valid input recording up to 8 MB.'
    }
  }
  proceed.onclick = () => (phase === 'paused' ? toggle() : restart.click())
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
    if (e.code === 'KeyR') restart.click()
    if (e.code === 'KeyP' || e.code === 'Escape') toggle()
  })
  const suspend = () => {
    if (phase === 'playing') change('paused')
  }
  window.addEventListener('blur', suspend)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspend()
  })
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted && phase !== 'loading') run.free()
  })

  function animate(now: number) {
    if (phase === 'playing') {
      pending += T.MathUtils.clamp((now - last) / 1000, 0, 0.1)
      last = now
      if (pending >= run.dt) {
        while (pending >= run.dt && !run.finished) {
          const axes = playback ? playback.steps.next().value : input.sample()
          if (!axes) throw Error('Replay controls exhausted')
          run.step(axes)
          recorder.append(axes)
          pending -= run.dt
          if (playback && --playback.left === 0) break
        }
        const ended = playback?.left === 0
        if (ended || run.finished) playback = undefined
        refresh()
        if (ended && !run.finished) {
          pending = 0
          change('paused')
          el('result').textContent = 'Replay complete'
        }
      }
    }
    requestAnimationFrame(animate)
  }
  start()
  if (demo) {
    change('paused')
    el('result').textContent = 'Recorded run'
    el('hint').textContent =
      'Watch the recorded inputs or play from the start. Pause at any point to take control.'
    proceed.textContent = 'Watch replay'
  }
  requestAnimationFrame(animate)
}

function fail(error: unknown) {
  console.error(error)
  document.body.dataset.status = 'error'
  el('notice').textContent = 'Unable to start game'
}
void main().catch(fail)
