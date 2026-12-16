import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const outdir = resolve(root, 'release/agent')

await build({
  absWorkingDir: root,
  entryPoints: ['src/mcp.ts', 'src/cli.ts'],
  outdir,
  outExtension: { '.js': '.mjs' },
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  minifyWhitespace: true,
  external: ['zod', 'vite', 'playwright-core', '@dimforge/rapier3d-compat', 'pngjs'],
  // Bundled CommonJS dependencies can still require Node builtins.
  banner: {
    js: "import { createRequire as agentRequire } from 'node:module'; const require = agentRequire(import.meta.url);",
  },
  plugins: [
    {
      name: 'source-urls',
      setup(builder) {
        builder.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
          if (!path.startsWith(resolve(root, 'src') + sep)) return
          const source = await readFile(path, 'utf8')
          // Both outputs live at the same depth. Keep URLs relocatable with the checkout.
          const file = relative(outdir, path).split(sep).map(encodeURIComponent).join('/')
          const url = `new URL(${JSON.stringify(file)}, import.meta.url).href`
          return { loader: 'ts', contents: source.replaceAll('import.meta.url', url) }
        })
      },
    },
  ],
})
