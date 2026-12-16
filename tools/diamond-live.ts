import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { offlineScript } from '../src/offline.js'
import { rigidDefines, wasmFile } from '../src/portable/files.js'
import { cutSchema } from '../src/diamond/cuts.js'
const source = new URL('../src/diamond/worker.ts', import.meta.url)
const worker = await offlineScript(source, {
  ...(await rigidDefines(false)),
  __CORE__: JSON.stringify((await readFile(wasmFile)).toString('base64')),
})
const html = await readFile(new URL('live.html', source), 'utf8')
const target = resolve(process.argv[2] ?? '../Diamond Live.html')
const controls = cutSchema.shape
const ranges = Object.fromEntries(
  (['tableRatio', 'crownAngle', 'pavilionAngle'] as const).map((key) => {
    const field = controls[key].unwrap()
    return [key, [field.minValue, field.maxValue, controls[key].parse(undefined)]]
  }),
)
await writeFile(
  target,
  html
    .replace('<!-- worker -->', () => '<script type="text/plain" id="worker">' + worker + '</script>')
    .replace('__OPTICS_SETTINGS__', () =>
      JSON.stringify({ cuts: controls.cut.unwrap().options, ranges }),
    ),
)
console.log(target)
