import { readFileSync, existsSync } from 'node:fs'
import { PNG } from 'pngjs'
const compare = !!process.env.COMPARE_STUDIO
const dir = compare ? '.local/matte/' : '.local/gloss/'
const baseline = compare ? 'previous' : 'smooth'
const path = (name, backend, mode, seed) => dir + [name, backend, mode, seed].join('-') + '.png'
const load = (file) => PNG.sync.read(readFileSync(file))
function score(reference, frame, other = reference) {
  const { width, height, data: ref } = reference
  if ([frame, other].some((f) => f.width !== width || f.height !== height))
    throw Error('Frame dimensions differ')
  const metrics = {}
  function add(name, error) {
    const m = (metrics[name] ??= { pixels: 0, sse: 0 })
    m.pixels++
    m.sse += error
  }
  for (let i = 0; i < width * height; i++) {
    const p = i * 4,
      x = i % width
    let edge = false,
      error = 0
    for (let c = 0; c < 3; c++) {
      const j = p + c
      error += (frame.data[j] - other.data[j]) ** 2
      if (
        (x && Math.abs(ref[j] - ref[j - 4]) > 32) ||
        (i >= width && Math.abs(ref[j] - ref[j - width * 4]) > 32)
      )
        edge = true
    }
    const r = ref[p],
      g = ref[p + 1],
      b = ref[p + 2]
    add('all', error)
    add(edge ? 'edge' : 'flat', error)
    if (Math.max(r, g, b) >= 235) add('bright', error)
    if (g - r > 30 && b - r > 25) add('teal', error)
    if (r - g > 12 && g - b > 45) add('gold', error)
  }
  return Object.fromEntries(
    Object.entries(metrics).map(([k, { pixels, sse }]) => [
      k,
      { pixels, rmse: Math.sqrt(sse / (3 * pixels)) },
    ]),
  )
}
const rows = []
for (const name of ['bird1', 'bird2', 'speaker', 'pendant', ...(compare ? ['hop', 'lamp'] : [])]) {
  const ref = path(name, 'cpu', 'reference', 7431)
  if (!existsSync(ref)) throw Error('Missing reference ' + ref)
  const target = load(ref)
  for (const backend of ['cpu', 'metal'])
    for (const seed of compare ? [0, 89, 'betweenSeeds'] : [0, 89]) {
      const paired = seed === 'betweenSeeds'
      const files = [baseline, 'studio'].map((mode) => path(name, backend, mode, paired ? 0 : seed))
      if (backend === 'metal' && !files.some(existsSync)) continue
      const [prior, studio] = files.map((f) =>
        score(target, load(f), paired ? load(f.replace(/-0\.png$/, '-89.png')) : target),
      )
      rows.push({ name, backend, seed, [baseline]: prior, studio })
      console.error(
        name,
        backend,
        seed,
        ...['all', 'edge', 'bright', 'teal', 'gold'].map((k) =>
          prior[k] ? ((1 - studio[k].rmse / prior[k].rmse) * 100).toFixed(2) : '-',
        ),
      )
    }
}
console.log(JSON.stringify(rows, null, 2))
