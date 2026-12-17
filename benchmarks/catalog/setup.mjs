import { binary, run } from '../native-cli.mjs'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const fixture = JSON.parse(
  readFileSync(new URL('../../examples/beacon-steps.json', import.meta.url)),
)
export function order(mode) {
  if (!['scoped', 'compact'].includes(mode)) throw Error('Choose scoped or compact')
  return ['full', mode, mode, 'full']
}
function prepare(mode) {
  const scoped = mode === 'scoped'
  const home = mkdtempSync(join(tmpdir(), 'catalog-'))
  run(home, 'replace', { base: 1, scene: fixture, label: 'Original', select: [] })
  const names = scoped ? ['inspect', 'edit', 'export_glb', 'render', 'restore'] : []
  writeFileSync(
    join(home, 'studio'),
    `#!/bin/sh
set -eu
export AGENTIC3D_HOME="$(cd "$(dirname "$0")" && pwd)"
case "$1" in
  help) set -- help ${mode === 'compact' ? '--compact' : names.join(' ')} ;;
  ${scoped ? names.join('|') : '*'}) ;;
  *) echo 'Unknown tool' >&2; exit 1 ;;
esac
status=0
"${binary}" "$@" || status=$?
printf '%s %s\\n' "$1" "$status" >> "$AGENTIC3D_HOME/calls"
exit "$status"
`,
    { mode: 0o700 },
  )
  return home
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const mode of order(process.argv[2] ?? 'scoped')) console.log(mode, prepare(mode))
}
