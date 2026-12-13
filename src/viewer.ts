import './viewer.css'
import type { Shot, Summary } from './gallery.js'
import type { Frame } from './types.js'
const el = (id: string) => document.getElementById(id)!
const photo = el('photo') as HTMLImageElement
const download = el('download') as HTMLAnchorElement
const aside = document.querySelector('aside')!
let state: Summary, view: ReturnType<typeof import('./viewport.js').viewport> | undefined
let chosen: Shot | undefined,
  lastShot: Shot | undefined,
  token = 0
const url = (s: Shot) => '/shots/' + s.id + '.png'
const controls = ['orbit', 'inspect', 'still'].map((id) => el(id) as HTMLButtonElement)
controls.forEach((btn) => (btn.disabled = true))
const scene = () => chosen?.scene ?? state.scene
function showJSON() {
  document.querySelector('pre')!.textContent = JSON.stringify(scene(), null, 2)
}
async function select(shot?: Shot) {
  const key = ++token
  chosen = shot
  if (shot) lastShot = shot
  showJSON()
  el('error').textContent = ''
  for (const [id, active] of [
    ['orbit', !shot],
    ['still', !!shot],
  ] as const)
    el(id).setAttribute('aria-pressed', String(active))
  for (const button of el('strip').children)
    button.setAttribute('aria-pressed', String(button.id === shot?.id))
  el('canvas').hidden = !!shot
  el('reset').hidden = !!shot
  photo.hidden = download.hidden = !shot
  el('caption').textContent = shot?.label ?? 'Interactive preview'
  el('meta').textContent = shot
    ? 'Cycles   /   ' + shot.width + ' × ' + shot.height + '   /   ' + shot.samples + ' samples'
    : 'Drag to orbit   /   Scroll to zoom'
  if (shot) {
    photo.src = download.href = url(shot)
    download.download = shot.label + '.png'
    return
  }
  if (view) return
  try {
    const [{ viewport }, response] = await Promise.all([import('./viewport.js'), fetch('/api/frame')])
    const frame: Frame & { revision: number } = await response.json()
    if (key !== token || frame.revision !== state.revision) return
    view = viewport(el('canvas'), frame)
  } catch (e) {
    el('error').textContent = 'Could not load 3D view. Check WebGL 2 support. ' + String(e)
  }
}
async function refresh() {
  try {
    const response = await fetch('/api/state')
    const next: Summary = await response.json()
    el('status').textContent = 'Live'
    const changed = state?.revision !== next.revision
    if (changed || state.shots.length !== next.shots.length) {
      state = next
      el('title').textContent = state.scene.name
      el('rev').textContent = 'REV ' + String(state.revision).padStart(3, '0')
      controls.forEach((btn) => (btn.disabled = btn.id === 'still' && !state.shots.length))
      el('strip').replaceChildren(
        ...state.shots.map((s) => {
          const btn = document.createElement('button'),
            img = new Image()
          btn.id = s.id
          img.src = url(s)
          img.alt = ''
          btn.append(img, document.createTextNode(s.label))
          btn.onclick = () => select(s)
          btn.setAttribute('aria-pressed', String(chosen?.id === s.id))
          return btn
        }),
      )
      if (changed) {
        lastShot = undefined
        view?.dispose()
        view = undefined
        void select(state.shots[0])
      }
    }
  } catch {
    el('status').textContent = 'Reconnecting'
  } finally {
    setTimeout(refresh, 1800)
  }
}
el('orbit').onclick = () => select()
el('still').onclick = () => select(lastShot ?? state.shots.at(-1))
el('reset').onclick = () => view?.reset()
el('inspect').onclick = () => {
  aside.hidden = !aside.hidden
  el('inspect').setAttribute('aria-expanded', String(!aside.hidden))
}
el('save').onclick = () => {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(scene(), null, 2)], { type: 'application/json' }),
  )
  a.download = scene().name + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
void refresh()
