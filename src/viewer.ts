import { playback } from './playback.js'
import './viewer.css'
import { revisionView } from './revision-view.js'
import type { Shot, Summary } from './gallery.js'
import type { Frame } from './types.js'
let endPlayback: (() => void) | undefined
const el = (id: string) => document.getElementById(id)!
const photo = el('photo') as HTMLImageElement
const download = el('download') as HTMLAnchorElement
const aside = document.querySelector('aside')!
const historyView = revisionView(aside)
let state: Summary, view: ReturnType<typeof import('./viewport.js').viewport> | undefined
let chosen: Shot | undefined,
  lastShot: Shot | undefined,
  token = 0
const url = (s: Shot) => '/shots/' + s.id + '.png'
const controls = ['orbit', 'lights', 'inspect', 'still'].map((id) => el(id) as HTMLButtonElement)
controls.forEach((btn) => (btn.disabled = true))
const scene = () => chosen?.scene ?? state.scene
const lighting = el('lighting')
const compact = matchMedia('(max-width: 850px)')
const command = el('command') as HTMLTextAreaElement
let pair: [Shot, Shot] | undefined

function drawer(open?: HTMLElement) {
  for (const [id, panel] of [
    ['lights', lighting],
    ['inspect', aside],
  ] as const) {
    panel.hidden = panel !== open
    el(id).setAttribute('aria-expanded', String(!panel.hidden))
  }
  historyView()
}
function inspectLighting(
  { lights, exposure }: Pick<Frame['scene'], 'lights' | 'exposure'> = scene(),
  time?: number,
) {
  el('exposure').textContent = (exposure > 0 ? '+' : '') + exposure + ' EV'
  const panels = el('panels')
  panels.replaceChildren()
  for (const [name, light] of Object.entries(lights)) {
    const panel = document.createElement('div')
    const swatch = document.createElement('i')
    swatch.style.backgroundColor = light.color
    const title = document.createElement('b')
    title.textContent = name
    const color = document.createElement('small')
    color.textContent = light.color
    const specs = document.createElement('small')
    specs.textContent =
      +light.power.toFixed(2) +
      ' W · ' +
      light.size +
      (light.height ? ' × ' + light.height : '') +
      ' mm · (' +
      light.position.map((v) => +v.toFixed(2)).join(', ') +
      ')'
    panel.append(swatch, title, color, specs)
    panels.append(panel)
  }
  if (!panels.childElementCount) panels.textContent = 'No light panels'
  el('metrics').hidden = !chosen
  if (chosen) {
    const m = chosen.metrics
    el('luma').textContent = m.meanLuma.toFixed(1) + ' / 255'
    el('highlights').textContent = (100 * m.highlightFraction).toFixed(2) + '%'
    el('shadows').textContent = (100 * m.shadowFraction).toFixed(2) + '%'
  }
  const args = {
    revision: chosen?.revision ?? state.revision,
    label: 'Lighting test',
    ...(time === undefined ? {} : { time, freeze: true }),
    changes: { lights, exposure, environment: scene().environment },
  }
  command.value = "npm run -s x render '" + JSON.stringify(args) + "'"
  command.hidden = true
  el('feedback').textContent = ''
}
el('copy').onclick = async () => {
  const key = token
  try {
    await navigator.clipboard.writeText(command.value)
    if (key === token) el('feedback').textContent = 'Command copied'
  } catch {
    if (key !== token) return
    command.hidden = false
    command.select()
    el('feedback').textContent = 'Copy the selected command manually'
  }
}

function comparison() {
  el('compare').hidden = !chosen || state.shots.length < 2
  el('compare').setAttribute('aria-pressed', String(!!pair))
  el('compare').textContent = pair ? 'End A/B' : 'Compare'
  el('pair').hidden = !pair
  el('hint').hidden = !pair
  for (const [i, id] of ['a', 'b'].entries())
    el(id).setAttribute('aria-pressed', String(!!pair && chosen?.id === pair[i].id))
  for (const button of el('strip').children) {
    const active = button.id === chosen?.id
    button.setAttribute('aria-pressed', String(active))
    const slot = pair?.findIndex((s) => s.id === button.id)
    if (slot === 0 || slot === 1) button.setAttribute('data-slot', slot ? 'B' : 'A')
    else button.removeAttribute('data-slot')
    if (active) button.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }
}
function adjacent(offset: number) {
  const shots = state.shots
  const current = shots.findIndex((s) => s.id === chosen?.id)
  return shots[(current + offset + shots.length) % shots.length]
}
el('compare').onclick = () => {
  if (!chosen) return
  if (pair) {
    pair = undefined
    comparison()
  } else {
    const next = adjacent(1)
    pair = [chosen, next]
    void select(next)
  }
}
el('a').onclick = () => pair && select(pair[0])
el('b').onclick = () => pair && select(pair[1])
document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') {
    if (!aside.hidden) {
      el('inspect').click()
      el('inspect').focus()
    } else if (!lighting.hidden && compact.matches) drawer()
    else if (pair) el('compare').click()
    else drawer()
    return
  }
  if (!chosen || event.target === command || event.target instanceof HTMLSelectElement) return
  const key = event.key.toLowerCase()
  if (pair && (key === 'a' || key === 'b')) void select(pair[key === 'a' ? 0 : 1])
  if (key === 'arrowleft' || key === 'arrowright') {
    event.preventDefault()
    void select(adjacent(key === 'arrowright' ? 1 : -1))
  }
})

function showJSON() {
  document.querySelector('pre')!.textContent = JSON.stringify(scene(), null, 2)
}
async function select(shot?: Shot) {
  endPlayback?.()
  endPlayback = undefined
  const key = ++token
  chosen = shot
  const asset = el('saveGlb') as HTMLAnchorElement
  asset.href = '/api/model/' + state.revision + (shot ? '/' + shot.id : '') + '.glb'
  asset.download = (shot?.label ?? state.scene.name) + '.glb'
  if (shot) lastShot = shot
  if (!shot) pair = undefined
  else if (pair && shot.id !== pair[0].id) pair[1] = shot
  comparison()
  inspectLighting()
  showJSON()
  el('error').textContent = ''
  for (const [id, active] of [
    ['orbit', !shot],
    ['still', !!shot],
  ] as const)
    el(id).setAttribute('aria-pressed', String(active))
  el('canvas').hidden = !!shot
  el('fit').hidden = el('reset').hidden = !!shot
  photo.hidden = download.hidden = !shot
  el('caption').textContent = shot?.label ?? 'Interactive preview'
  el('meta').textContent = shot
    ? (shot.backend?.toUpperCase() ?? 'Reference') +
      '   /   ' +
      shot.width +
      ' × ' +
      shot.height +
      '   /   ' +
      shot.samples +
      ' samples'
    : 'Drag to orbit   /   Scroll to zoom'
  if (shot) {
    photo.src = download.href = url(shot)
    download.download = shot.label + '.png'
    return
  }
  if (view) {
    endPlayback = playback(view, state.scene, state.revision, inspectLighting)
    return
  }
  try {
    const [{ viewport }, response] = await Promise.all([import('./viewport.js'), fetch('/api/frame')])
    if (key !== token) return
    if (!response.ok)
      throw Error(
        `Scene request failed (HTTP ${response.status}). Check that the viewer supports this project version, then retry Live 3D.`,
      )
    const frame: Frame & { revision: number } = await response.json()
    if (key !== token || frame.revision !== state.revision) return
    view = viewport(el('canvas'), frame)
    endPlayback = playback(view, state.scene, state.revision, inspectLighting)
  } catch (e) {
    if (key === token)
      el('error').textContent = 'Could not load 3D view. ' + (e instanceof Error ? e.message : String(e))
  }
}
let stateTag: string | null = null
async function refresh() {
  try {
    const response = await fetch('/api/state', {
      headers: stateTag ? { 'If-None-Match': stateTag } : {},
    })
    if (response.status === 304) {
      el('status').textContent = 'Live'
      return
    }
    if (!response.ok) throw Error('Cannot read scene')
    const next: Summary = await response.json()
    el('status').textContent = 'Live'
    const changed = state?.revision !== next.revision
    if (
      changed ||
      state.shots.length !== next.shots.length ||
      state.shots.some((s, i) => s.id !== next.shots[i].id)
    ) {
      if (!state && !compact.matches) drawer(lighting)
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
          return btn
        }),
      )
      if (changed) {
        historyView()
        pair = undefined
        lastShot = undefined
        endPlayback?.()
        endPlayback = undefined
        view?.dispose()
        view = undefined
        void select(state.shots[0])
      } else {
        comparison()
      }
    }
    stateTag = response.headers.get('ETag')
  } catch {
    el('status').textContent = 'Reconnecting'
  } finally {
    setTimeout(refresh, 1800)
  }
}
el('orbit').onclick = () => select()
el('still').onclick = () => select(lastShot ?? state.shots.at(-1))
el('fit').onclick = () => view?.fit()
el('reset').onclick = () => view?.reset()
let restoreLighting = false
el('lights').onclick = () => drawer(lighting.hidden ? lighting : undefined)
el('inspect').onclick = () => {
  if (aside.hidden) {
    restoreLighting = !lighting.hidden
    drawer(aside)
  } else drawer(restoreLighting ? lighting : undefined)
}
compact.onchange = () => {
  restoreLighting = !compact.matches
  if (aside.hidden) drawer(restoreLighting ? lighting : undefined)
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
