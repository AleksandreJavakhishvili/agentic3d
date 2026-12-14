import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { exportDirectory } from '../workspace.js'
import { offlineScript } from '../offline.js'
import { wasmFile } from '../portable/files.js'

export const labShape = {
  grid: z.int().min(8).max(48).default(28),
  wind: z.number().min(-10).max(10).default(4),
  bump: z.number().min(0.01).max(0.5).default(0.35),
  particles: z.int().min(128).max(100000).default(16384),
  seed: z.int().min(0).max(4294967295).default(42),
}
export async function packageLab(settings: z.output<z.ZodObject<typeof labShape>>) {
  const bytes = await readFile(wasmFile)
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes))
  if (typeof exports.surface_v1 !== 'function')
    throw Error('Run npm run core:build for the surface kernel')
  const script = await offlineScript(new URL('./viewer.ts', import.meta.url), {
    __WASM__: JSON.stringify(bytes.toString('base64')),
    __SETTINGS__: JSON.stringify(settings),
  })
  const html = join(await exportDirectory(), 'surfaces.html')
  const source = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  await writeFile(
    html,
    source.replace('<!--script-->', () => '<script>' + script + '</script>'),
  )
  return { html, settings }
}
