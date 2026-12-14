import { root } from './workspace.js'
import { fileURLToPath } from 'node:url'

export async function offlineScript(entry: URL, define: Record<string, string> = {}) {
  const { build } = await import('vite')
  const result = await build({
    root,
    configFile: false,
    publicDir: false,
    envFile: false,
    logLevel: 'silent',
    define,
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(entry),
        formats: ['iife'],
        name: 'Exploratium',
      },
      minify: 'oxc',
    },
  })
  const bundle = Array.isArray(result) ? result[0] : result
  if (!('output' in bundle) || bundle.output.length !== 1 || bundle.output[0].type !== 'chunk')
    throw Error('Expected one offline bundle')
  return bundle.output[0].code.replace(/<\/script/gi, '<\\/script')
}
