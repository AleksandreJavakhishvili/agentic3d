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
  const [first, second, memory, schemas] = await Promise.all(['1', '2', 'rss', 'discovery'].map(report))
  const engines = ['Agentic3D', 'Sculta']
  const row = (label, get) => [label, ...engines.map(get)]
  const entry = (run, engine, mode) =>
    run.results.find((r) => r.count === 512 && r.engine === engine && r.mode === mode)
  const timings = (mode) =>
    row(mode === 'cold' ? 'Cold (ms)' : 'Warm (ms)', (engine) =>
      [first, second]
        .map((run) => entry(run, engine, mode).medianMs.toFixed(mode === 'cold' ? 1 : 2))
        .join(' / '),
    )
  return table(
    '512-box GLB export',
    ['Metric', ...engines],
    [
      timings('cold'),
      timings('warm'),
      row('GLB bytes', (engine) => entry(first, engine, 'warm').bytes.toLocaleString('en-US')),
      row('RSS (MiB)', (engine) =>
        (entry(memory, engine, 'cold').medianPeakRssBytes / 2 ** 20).toFixed(1),
      ),
      row('List tokens', (engine) => {
        const { tokens, names } = schemas.listings.find((list) => list.engine === engine)
        return tokens.toLocaleString('en-US') + ' (' + names.length + ' tools)'
      }),
    ],
  )
}

export async function buildComparisons(out) {
  const index = join(out, 'index.html')
  const html = await readFile(index, 'utf8')
  const panels = []
  for (const { id, path, title, alt, finding, note } of tasks) {
    const usage = await read(path + '/usage.json')
    const rows = ['Agentic3D', 'Blender'].map((name) => {
      const { elapsedMs, total, calls } = usage[name.toLowerCase()]
      return [name, seconds(elapsedMs), total.toLocaleString('en-US'), calls]
    })
    let media
    if (id === 'portrait') {
      media = '<div class="portraits">'
      for (const [name] of rows) {
        const file = name.toLowerCase() + '.png'
        await cp('benchmarks/' + path + '/' + name.toLowerCase() + '/hero.png', join(out, file))
        media += `<a href="${file}"><img loading="lazy" src="${file}" alt="Boxers rendered with ${name}"><span>${name} ↗</span></a>`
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
