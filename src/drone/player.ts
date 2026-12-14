import { createSession, hz, type SimulatorConfig } from './session.js'
import { createView } from './view.js'

import type { Scenario } from './scenario.js'
declare const __CONFIG__: SimulatorConfig
declare const __WASM__: string
declare const __INPUTS__: Scenario['inputs']

const limit = 72000
const config = __CONFIG__
const bytes = Uint8Array.from(atob(__WASM__), (ch) => ch.charCodeAt(0))
const session = createSession(bytes, config)
const element = (id: string) => document.getElementById(id)!
const button = (id: string) => element(id) as HTMLButtonElement
const render = createView(element('view') as HTMLCanvasElement, config.boxes)
const enhanced = config.physics?.model === 'enhanced' && session.state.length >= 38
element('electrical').hidden = element('groundRow').hidden = !enhanced
text('adapter', render.adapter)
text('model', enhanced ? 'Enhanced' : 'Classic')
text('windLabel', enhanced ? 'Wind' : 'Set wind')
let trail = false
const keys = new Set<string>()
let fpv = false
let paused = false
let mode: 'live' | 'recording' | 'replay' | 'finished' = 'live'
let inputs: Scenario['inputs'] = __INPUTS__
let recorded = inputs.reduce((sum, input) => sum + input.ticks, 0)
let segment = 0
let elapsed = 0
let previous = 0
let pending = 0
let message = ''
let connected = false

function text(id: string, value: string) {
  const node = element(id)
  if (node.textContent !== value) node.textContent = value
}

function updateControls() {
  button('pause').querySelector('span')!.textContent = paused ? 'Resume' : 'Pause'
  button('record').querySelector('span')!.textContent = mode === 'recording' ? 'Stop' : 'Record'
  button('record').setAttribute('aria-pressed', String(mode === 'recording'))
  button('replay').querySelector('span')!.textContent = mode === 'replay' ? 'Exit replay' : 'Replay'
  button('replay').disabled = !recorded || mode === 'recording'
  button('download').disabled = !recorded
  button('fpv').setAttribute('aria-pressed', String(fpv))
  const status = paused ? 'paused' : mode
  element('status').dataset.mode = status
  text('status', status === 'recording' ? 'Rec' : status)
  text('notice', message)
  element('notice').hidden = !message
}

function restart(next: 'live' | 'recording' | 'replay') {
  session.reset()
  render.clearTrail()
  keys.clear()
  mode = next
  if (next === 'recording') {
    inputs = []
    recorded = 0
  }
  segment = elapsed = pending = 0
  previous = performance.now()
  paused = false
  message = ''
  updateControls()
  telemetry()
}

function togglePause() {
  if (mode === 'finished') {
    mode = 'live'
    message = ''
  }
  paused = !paused
  keys.clear()
  previous = performance.now()
  updateControls()
}

button('pause').onclick = togglePause
button('reset').onclick = () => restart('live')
button('fpv').onclick = () => {
  fpv = !fpv
  updateControls()
}
button('trail').onclick = () => {
  trail = !trail
  button('trail').setAttribute('aria-pressed', String(trail))
  if (!trail) render.clearTrail()
}
button('record').onclick = () => {
  if (mode === 'recording') {
    mode = 'live'
    message = ''
    updateControls()
  } else restart('recording')
}
button('replay').onclick = () => restart(mode === 'replay' ? 'live' : 'replay')
button('download').onclick = () => {
  const link = document.createElement('a')
  link.download = 'flight.json'
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify({ config, inputs })], { type: 'application/json' }),
  )
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}

function panel(open?: string) {
  for (const id of ['help', 'telemetry']) {
    const trigger = button(id)
    const pane = element(trigger.getAttribute('aria-controls')!)
    pane.hidden = id !== open || !pane.hidden
    trigger.setAttribute('aria-expanded', String(!pane.hidden))
  }
  telemetry()
}
for (const id of ['help', 'telemetry']) button(id).onclick = () => panel(id)
document
  .querySelectorAll('aside button')
  .forEach((node) => node.addEventListener('click', () => panel()))

const actions: Record<string, string> = {
  KeyL: 'trail',
  KeyF: 'fpv',
  Space: 'pause',
  KeyR: 'reset',
  KeyC: 'record',
  KeyP: 'replay',
  KeyT: 'telemetry',
  Slash: 'help',
  KeyH: 'help',
}
const flightKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const code = event.code
  if (code === 'Escape') return panel()
  if (!flightKeys.includes(code) && !actions[code]) return
  event.preventDefault()
  if (event.repeat) return
  if (actions[code]) button(actions[code]).click()
  else if (!paused) keys.add(code)
})
window.addEventListener('keyup', (event) => keys.delete(event.code))
function suspend() {
  keys.clear()
  if (!paused) togglePause()
}
window.addEventListener('blur', suspend)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) suspend()
})

function controls() {
  let pad: Gamepad | null | undefined
  try {
    pad = navigator.getGamepads?.().find((p) => p?.connected && p.axes.length >= 4)
  } catch {
    /* Gamepad access can be restricted in embedded pages. */
  }
  connected = !!pad
  function axis(positive: string, negative: string, index: number, sign: number) {
    if (keys.has(positive) || keys.has(negative))
      return Number(keys.has(positive)) - Number(keys.has(negative))
    const v = (pad?.axes[index] ?? 0) * sign
    return Math.sign(v) * Math.min(1, Math.max(0, (Math.abs(v) - 0.12) / 0.88))
  }
  return [
    axis('KeyD', 'KeyA', 2, 1),
    axis('KeyW', 'KeyS', 3, -1),
    axis('ArrowUp', 'ArrowDown', 1, -1),
    axis('ArrowLeft', 'ArrowRight', 0, -1),
  ]
}

function tick(command: number[]) {
  if (mode === 'replay') {
    const input = inputs[segment]
    session.step([input.right, input.forward, input.climb, input.yaw])
    if (++elapsed >= input.ticks) {
      elapsed = 0
      if (++segment === inputs.length) {
        mode = 'finished'
        paused = true
        message = 'Replay complete · Resume to fly'
        updateControls()
      }
    }
    return
  }
  session.step(command)
  if (mode !== 'recording') return
  const [right, forward, climb, yaw] = command
  const last = inputs.at(-1)
  if (
    last &&
    last.right === right &&
    last.forward === forward &&
    last.climb === climb &&
    last.yaw === yaw
  )
    last.ticks++
  else inputs.push({ ticks: 1, right, forward, climb, yaw })
  recorded++
  if (recorded === limit) {
    mode = 'live'
    message = '10-minute limit reached · Recording saved in memory'
    updateControls()
  } else if (recorded === 1) updateControls()
}

function telemetry() {
  const s = session.state
  const seconds = Math.floor(s[18] / hz)
  const two = (n: number) => String(n).padStart(2, '0')
  text('clock', two(Math.floor(seconds / 60)) + ':' + two(seconds % 60))
  text('altitude', s[2].toFixed(1))
  text('speed', Math.hypot(s[3], s[4], s[5]).toFixed(1))
  text('climb', s[5].toFixed(1))
  // Compass bearing of the body's +Y axis, clockwise from world +Y.
  const bearing = Math.atan2(2 * (s[6] * s[7] - s[8] * s[9]), 1 - 2 * (s[6] ** 2 + s[8] ** 2))
  text('heading', String((Math.round((bearing * 180) / Math.PI) + 360) % 360).padStart(3, '0') + '°')
  const wind = enhanced ? s.subarray(34, 37) : config.wind
  const horizontal = Math.hypot(wind[0], wind[1])
  text('windSpeed', horizontal.toFixed(1))
  const arrow = element('windArrow')
  arrow.style.visibility = horizontal < 0.05 ? 'hidden' : 'visible'
  arrow.style.transform = 'rotate(' + (Math.atan2(wind[0], wind[1]) - bearing) + 'rad)'
  if (enhanced) {
    text('voltage', s[32].toFixed(2) + ' V')
    text('current', s[33].toFixed(2) + ' A')
  }
  const percent = config.batteryWh > 0 ? Math.max(0, Math.min(100, (100 * s[17]) / config.batteryWh)) : 0
  text('percent', Math.round(percent) + '%')
  element('charge').style.width = percent + '%'
  element('battery').classList.toggle('low', percent < 20)
  text('pad', connected ? 'Gamepad connected' : 'Press a gamepad button to connect.')
  if (element('sensors').hidden) return
  const vector = (start: number, count = 3) =>
    Array.from(s.subarray(start, start + count), (n) => n.toFixed(2)).join('  ')
  text('position', vector(0))
  text('velocity', vector(3))
  text('wind', enhanced ? vector(34) : config.wind.map((n) => n.toFixed(2)).join('  '))
  text('omega', vector(10))
  text('motors', vector(13, 4))
  // Shared scale in newtons, with headroom for higher thrust configurations.
  const scale = Math.max(8, Math.ceil(Math.max(s[13], s[14], s[15], s[16])))
  text('scale', scale + ' N')
  for (let i = 0; i < 4; i++) {
    element('bar' + i).style.transform = 'scaleX(' + s[13 + i] / scale + ')'
  }
  if (enhanced) text('ground', s[37].toFixed(3) + '×')
  text('energy', s[17].toFixed(2) + ' Wh')
  text('tick', String(s[18]))
  text('contact', s[19] ? 'Yes' : 'No')
  text('collisions', String(s[20]))
  text('accel', vector(21))
  text('gps', vector(24))
  text('gyro', vector(27))
  text('power', s[30].toFixed(1) + ' W')
  text('duration', String(recorded))
}

function frame(now: number) {
  const command = controls()
  if (!paused) {
    pending += (Math.min(250, Math.max(0, now - previous)) * hz) / 1000
    while (pending >= 1 && !paused) {
      pending--
      tick(command)
      if (trail) render.sampleTrail(session.state)
    }
    if (paused) pending = 0
  }
  previous = now
  telemetry()
  render.draw(session.state, fpv)
  requestAnimationFrame(frame)
}

updateControls()
telemetry()
render.draw(session.state, fpv)
previous = performance.now()
requestAnimationFrame(frame)
