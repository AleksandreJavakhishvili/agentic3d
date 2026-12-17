import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const repo = 'https://github.com/AleksandreJavakhishvili/agentic3d/tree/main/benchmarks/'
const tasks = [
  {
    id: 'gesture',
    path: 'encore/gesture',
    title: 'Soften the second beat',
    alt: 'Two wind-up penguins conducting the same two-second loop',
    finding:
      'Both hit the 54% target. Agentic3D used 43% fewer tokens with a dedicated editing command and its native project. Blender worked from a baked animation.',
    note: 'The first Agentic3D export changed two metals. The video shows the corrected export. Its repair time is excluded.',
  },
  {
    id: 'squat',
    path: 'sway/reduction',
    title: 'Keep both feet planted',
    alt: 'Two robots performing a shallower second squat',
    finding:
      'Both kept the feet still and passed the joint checks. Blender finished less than a second earlier and used 43% fewer tokens.',
    note: 'Agentic3D used its editable scene. The Blender agent edited the exported animation with Python and NumPy.',
  },
  {
    id: 'portrait',
    path: 'faceoff',
    title: 'Create two fighters',
    finding:
      'Both blind AI reviewers preferred Blender overall for anatomy, lighting and realism. They preferred Agentic3D’s gloves, guard placement and composition.',
    note: 'Each agent chose the models, lighting, camera and render settings. Select either portrait to inspect the original.',
  },
  {
    id: 'songbird',
    subject: 'songbird',
    prefix: 'bird',
    path: 'songbird',
    title: 'Build and revise a wind-up bird',
    finding:
      'Both blind reviewers preferred Blender in both pairs for smoother enamel, reflections and lighting. Agentic3D finished sooner in both pairs.',
    note: 'Means for two artists per tool, including the wing revision. Agentic3D used 22% more uncached input and 22% fewer output tokens. All eight GLBs passed validation.',
  },
  {
    id: 'rover',
    path: 'rover',
    subject: 'moon rover',
    prefix: 'rover',
    title: 'Build and repaint a moon rover',
    finding:
      'Agentic3D finished sooner in both pairs. Both blind reviewers chose Blender for smoother lighting and finer wheel detail.',
    note: 'Means for two artists per tool, including the roof stripe revision. Agentic3D used 29% more total tokens. One failed command printed the entire scene.',
  },
]
function table(title, headings, rows) {
  return `<table aria-label="${title}"><thead><tr>${headings.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(([label, ...values]) => `<tr><th scope="row">${label}</th>${values.map((v) => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>`
}
const read = async (path) => JSON.parse(await readFile('benchmarks/' + path, 'utf8'))
const seconds = (ms) => (ms / 1000).toFixed(3) + ' s'
async function scultaTable() {
  const report = async (name) =>
    JSON.parse(await readFile('docs/results/mcp-bdf8553-' + name + '.json', 'utf8'))
  const [timing, memory] = await Promise.all(['plate-host', 'plate-host-rss'].map(report))
  const engines = ['Agentic3D', 'Source', 'Sculta']
  const row = (label, get) => [label, ...engines.map(get)]
  const entry = (run, engine, mode) =>
    run.results.find((r) => r.count === 512 && r.engine === engine && r.mode === mode)
  return table(
    '512-box GLB export',
    ['Metric', 'Rust', 'Node', 'Sculta'],
    [
      row('Cold (ms)', (e) => entry(timing, e, 'cold').medianMs.toFixed(2)),
      row('Warm (ms)', (e) => entry(timing, e, 'warm').medianMs.toFixed(2)),
      row('GLB bytes', (e) => entry(timing, e, 'warm').bytes.toLocaleString('en-US')),
      row('RSS (MiB)', (e) => (entry(memory, e, 'cold').medianPeakRssBytes / 2 ** 20).toFixed(2)),
      row('Reply bytes', (e) => entry(timing, e, 'warm').responseBytes.toLocaleString('en-US')),
    ],
  )
}

export async function buildComparisons(out) {
  const index = join(out, 'index.html')
  const html = await readFile(index, 'utf8')
  const panels = []
  for (const { id, path, title, alt, finding, note, subject, prefix } of tasks) {
    const usage = await read(path + (subject ? '/results.json' : '/usage.json'))
    const rows = ['Agentic3D', 'Blender'].map((name) => {
      if (subject) {
        const runs = usage.filter((r) => r.engine === name.toLowerCase())
        const mean = (k) => runs.reduce((s, r) => s + r[k], 0) / runs.length
        return [name, seconds(mean('elapsedMs')), mean('total').toLocaleString('en-US'), mean('calls')]
      }
      const { elapsedMs, total, calls } = usage[name.toLowerCase()]
      return [name, seconds(elapsedMs), total.toLocaleString('en-US'), calls]
    })
    let media
    if (id === 'portrait' || subject) {
      media = '<div class="portraits">'
      for (const sample of subject ? [1, 2] : [0]) {
        for (const [name] of rows) {
          const key = name.toLowerCase()
          const file = sample ? prefix + '-' + key + '-' + sample + '.png' : key + '.png'
          const src = sample ? key + '-' + sample + '/revised.png' : key + '/hero.png'
          const caption = sample ? 'Revised ' + subject + ' ' + sample : 'Boxers'
          await cp(join('benchmarks', path, src), join(out, file))
          media += `<a href="${file}"><img loading="lazy" src="${file}" alt="${caption} rendered with ${name}"><span>${name}${sample ? ' ' + sample : ''} ↗</span></a>`
        }
      }
      media += '</div>'
    } else {
      await cp('benchmarks/' + path + '/playback.mp4', join(out, id + '.mp4'))
      await cp('benchmarks/' + path + '/preview.png', join(out, id + '.png'))
      media = `<video controls muted loop playsinline preload="none" aria-label="${alt}. Agentic3D left, Blender right." poster="${id}.png" src="${id}.mp4"></video>`
    }
    panels.push(`<article class="pair" id="${id}" ${panels.length ? 'hidden' : ''}>
      ${media}<div><h3>${title}</h3><p>${finding}</p>
      ${table(title, ['Tool', 'Time', 'Tokens', 'Calls'], rows)}
      <p class="method">${note}</p><a href="${repo + path}">Brief, files and measurements ↗</a></div></article>`)
  }
  const { results } = await read('cost/ringside-timings.json')
  const timings = table(
    'Warm render time',
    ['Device', 'Agentic3D', 'Cycles'],
    results.map(({ backend, agentic, cycles }) => [
      backend === 'metal' ? 'Metal' : 'CPU',
      seconds(agentic.medianMs),
      seconds(cycles.medianMs),
    ]),
  )
  await writeFile(
    index,
    html
      .replace('<!-- BENCHMARKS -->', panels.join('\n'))
      .replace('<!-- TIMINGS -->', timings)
      .replace('<!-- SCULTA -->', await scultaTable()),
  )
}
