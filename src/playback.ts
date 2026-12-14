import { previewDuration, type Clip, type Pose } from './clip.js'
import type { Scene } from './types.js'
import type { viewport } from './viewport.js'

export function playback(
  view: ReturnType<typeof viewport>,
  scene: Scene,
  revision: number,
  inspect: (pose?: Pose, time?: number) => void,
) {
  const bar = document.getElementById('timeline')!
  if (!scene.animation && !scene.physics) return
  const play = document.getElementById('play') as HTMLButtonElement
  const scrub = document.getElementById('scrub') as HTMLInputElement
  const stop = document.getElementById('stop') as HTMLButtonElement
  const save = document.getElementById('saveMotion') as HTMLButtonElement
  const clock = document.getElementById('clock')!
  const error = document.getElementById('error')!
  const duration = previewDuration(scene)
  const controller = new AbortController()
  const { signal } = controller
  const base = '/api/motion/' + revision
  let pending: Promise<Clip> | undefined,
    clip: Clip | undefined,
    raf = 0,
    time = 0,
    last = -1,
    sequence = 0
  bar.hidden = false
  scrub.max = String(duration)
  save.disabled = false
  const update = (t: number) => {
    time = t
    scrub.value = String(t)
    clock.textContent = t.toFixed(2) + ' / ' + duration.toFixed(2) + ' s'
  }
  function pause() {
    sequence++
    cancelAnimationFrame(raf)
    raf = 0
    play.textContent = 'Play'
  }
  function reset() {
    pause()
    if (clip && last >= 0) {
      view.pose(clip.names)
      inspect()
    }
    last = -1
    update(0)
  }
  reset()
  function show(t: number) {
    if (!clip) return
    const i = clip.times.findLastIndex((x) => x <= t)
    if (i !== last) {
      view.pose(clip.names, clip.poses[i])
      inspect(clip.poses[i], clip.times[i])
      last = i
    }
    update(t)
  }
  async function request(ext: string) {
    const res = await fetch(base + ext, { signal })
    if (!res.ok)
      throw Error(res.status === 422 ? await res.text() : 'Cannot load motion for this revision.')
    return res
  }
  async function seek(t: number, run: boolean) {
    pause()
    const key = sequence
    error.textContent = ''
    if (run) play.textContent = 'Pause'
    if (!clip) clock.textContent = 'Sampling…'
    try {
      pending ??= request('.json').then((r) => r.json())
      const result = await pending
      if (key !== sequence) return
      clip = result
      show(t)
      if (!run) return
      const start = performance.now()
      const tick = (now: number) => {
        const elapsed = t + Math.max(0, now - start) / 1000
        if (elapsed >= duration && (!scene.animation?.loop || scene.animation.duration !== duration)) {
          show(duration)
          pause()
          return
        }
        show(elapsed % duration)
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    } catch (e) {
      pending = undefined
      if (key === sequence) {
        reset()
        error.textContent = String(e)
      }
    }
  }
  play.onclick = () => {
    if (play.textContent === 'Pause') {
      pause()
      update(time)
    } else void seek(time >= duration ? 0 : time, true)
  }
  scrub.oninput = () => void seek(scrub.valueAsNumber, false)
  stop.onclick = reset
  save.onclick = async () => {
    save.disabled = true
    error.textContent = ''
    try {
      const blob = await (await request('.glb')).blob()
      if (signal.aborted) return
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = scene.name + ' motion.glb'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    } catch (e) {
      if (!signal.aborted) error.textContent = String(e)
    } finally {
      if (!signal.aborted) save.disabled = false
    }
  }
  return () => {
    controller.abort()
    reset()
    bar.hidden = true
    play.onclick = stop.onclick = save.onclick = scrub.oninput = null
  }
}
