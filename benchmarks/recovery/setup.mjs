import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { binary, run } from '../native-cli.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
export const player = join(
  root,
  'native-agent/target/wasm32-unknown-unknown/release/examples/web_player.wasm',
)
const read = (path) => JSON.parse(readFileSync(join(root, path)))
export const nearest = process.argv[2] === '--nearest'
export const panel = process.argv[2] === '--panel'
export const turn = process.argv[2] === '--turn'
const name = panel ? 'canal-sprint' : turn ? 'switchline' : nearest ? 'prism-lock' : 'glide-relay'
async function coupe() {
  const { tsImport } = await import('tsx/esm/api')
  const { solara } = await tsImport('../../examples/solara.ts', import.meta.url)
  return JSON.parse(JSON.stringify(solara()))
}
export const scene = panel ? await coupe() : read('examples/' + name + '.json')
export const { inputs } = read('examples/replays/' + name + '.json')
export const revised = structuredClone(scene)
if (panel) revised.shapes.part4.sections[2].z = 10.8
else if (turn) revised.parts.hazard1.position = [0, -0.5, 4]
else if (nearest) revised.instances.coral.position = [-12, 0, 0]
else revised.parts.second.position = [32, 23, 0]
export const order = ['prior', 'updated', 'updated', 'prior']
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"

export function prepare(exe, { history = false, deliver } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'recover-'))
  const { revision } = run(
    home,
    'replace',
    { base: 1, label: 'Original', scene, select: [], deliver },
    exe,
  )
  if (revision !== 2) throw Error('Expected original revision 2')
  writeFileSync(
    join(home, 'studio'),
    `#!/bin/sh
set -eu
export AGENTIC3D_HOME="$(cd "$(dirname "$0")" && pwd)"
export AGENTIC3D_WEB_PLAYER=${quote(player)}
unset AGENTIC3D_LIBRARY
case "$1" in
  help) set -- help --index inspect edit time_action replay_game export_game${history ? ' history' : ''} ;;
  describe|inspect|${history ? 'history|' : ''}edit|time_action|replay_game|export_game) ;;
  *) echo 'Unknown tool' >&2; exit 1 ;;
esac
status=0
${quote(exe)} "$@" || status=$?
printf '%s %s\\n' "$1" "$status" >> "$AGENTIC3D_HOME/calls"
exit "$status"
`,
    { mode: 0o700 },
  )
  return home
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const before = process.env.AGENTIC3D_BASELINE
  if (!before) throw Error('Set AGENTIC3D_BASELINE to the prior release executable')
  for (const arm of order) console.log(arm, prepare(arm === 'prior' ? before : binary))
}
