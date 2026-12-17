import { binary, run } from '../native-cli.mjs'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cases = {
  pendant: ['openwork', 'star0', 'star1', 'blush', '#ffc7df'],
  repair: ['carriage', 'payload', 'disk', 'enamel', '#338773'],
  character: ['beacon-steps', 'hood', 'gem', 'iris', '#758bff'],
  finish: ['assembly', 'stem', 'shade', 'lagoon', '#127c83'],
  shape: ['openwork', 'star0Seat', 'star1Seat', 'soloSeat'],
  glass: ['openwork', 'star0', 'star1', 'blush', '#ffc7df'],
}
export const isPendant = (mode) => mode === 'pendant' || mode === 'batch'
export const isRepair = (mode) => isPendant(mode) || ['repair', 'missing'].includes(mode)
export async function brief(mode) {
  if (mode === 'batch') mode = 'pendant'
  if (mode === 'missing') mode = 'repair'
  if (mode === 'library') {
    const fixture = JSON.parse(readFileSync(new URL('../lamp/agentic3d/scene.json', import.meta.url)))
    return { fixture, part: 'part5', shared: 'part10', color: '#496588' }
  }
  const [file, part, shared, newId, color] = cases[mode === 'review' ? 'shape' : mode] ?? cases.character
  const fixture = JSON.parse(readFileSync(new URL('../../examples/' + file + '.json', import.meta.url)))
  // Both Rust builds accept indexed meshes. Freeze only the four extrusions
  // in their original normalized coordinates, retaining native diamond cuts.
  if (['shape', 'review', 'pendant'].includes(mode)) fixture.shapes.brilliant.pavilionAngle ??= 40.75
  if (mode === 'glass') {
    const { tsImport } = await import('tsx/esm/api')
    const { evaluate } = await tsImport('../../src/sdk.ts', import.meta.url)
    const { model } = evaluate(fixture)
    // Make the imported revision’s default explicit before comparison.
    fixture.shapes.brilliant.pavilionAngle ??= 40.75
    fixture.assets = {}
    for (const [id, shape] of Object.entries(fixture.shapes)) {
      if (shape.kind !== 'extrude') continue
      const mesh = model.meshes['procedural-' + id]
      fixture.assets[id] = { ...mesh, reference: { min: [-0.5, -0.5, -0.5], extent: [1, 1, 1] } }
      delete fixture.shapes[id]
      for (const p of Object.values(fixture.parts)) if (p.asset === id) p.shape = 'mesh'
    }
  }
  // Compare against the exact JSON sent by the wrapper (including -0 serialized as 0).
  return { fixture: JSON.parse(JSON.stringify(fixture)), part, shared, newId, color }
}
export function order(mode) {
  if (mode === 'library') return ['shell', 'library', 'library', 'shell']
  if (isRepair(mode) || mode === 'delivery' || ['shape', 'review'].includes(mode))
    return ['prior', 'delivery', 'delivery', 'prior']
  if (mode === 'index') return ['compact', 'index', 'index', 'compact']
  if (mode === 'finish' || mode === 'glass') return ['baseline', 'copy', 'copy', 'baseline']
  if (!['scoped', 'compact'].includes(mode)) throw Error('Choose scoped or compact')
  return ['full', mode, mode, 'full']
}
export function draft(fixture, task) {
  const draft = structuredClone(fixture)
  if (isPendant(task)) {
    draft.materials.blush = { ...fixture.materials.ice, color: '#ffc7df' }
    draft.parts.star0.material = 'blush'
    draft.camera.span = 43
    if (task === 'batch') {
      for (const [name, part] of Object.entries(draft.parts))
        if (name.endsWith('Seat')) part.position[2] = +(part.position[2] + 0.2).toFixed(5)
    } else delete draft.parts.star7Seat
    draft.shapes.brilliant.tableRatio = 0.57
    draft.materials.gold.roughness = 0.65
    return draft
  }
  draft.materials.enamel = { ...draft.materials.blue, color: '#338773', roughness: 0.19 }
  draft.parts.payload.material = 'enamel'
  draft.animation.tracks[0].keys[1].value[0] = 23
  draft.materials.brass.roughness = 0.8
  if (task === 'missing') delete draft.parts.cap
  else draft.parts.cap.position[2] = 16
  draft.camera.span = 75
  return draft
}
export function prepare(mode, fixture, task) {
  const compare = ['baseline', 'copy'].includes(mode)
  const executable = ['baseline', 'prior'].includes(mode)
    ? process.env.AGENTIC3D_BASELINE
    : process.env.AGENTIC3D_CANDIDATE || binary
  if (!executable) throw Error('Set AGENTIC3D_BASELINE to the original binary')
  const scoped = mode === 'scoped'
  const home = mkdtempSync(join(tmpdir(), 'catalog-'))
  const cold = ['shell', 'library'].includes(mode)
  if (cold) writeFileSync(join(home, 'Lamp.json'), JSON.stringify(fixture))
  else run(home, 'replace', { base: 1, scene: fixture, label: 'Original', select: [] }, executable)
  if (isRepair(task))
    run(
      home,
      'replace',
      { base: 2, label: 'Draft', scene: draft(fixture, task), select: [] },
      executable,
    )
  const names = cold
    ? ['inspect', 'replace', 'edit', 'render', 'export_glb']
    : scoped
      ? ['inspect', 'edit', 'export_glb', 'render', 'restore']
      : []
  const discovery =
    cold || compare || mode === 'compact'
      ? '--compact'
      : ['index', 'prior', 'delivery'].includes(mode)
        ? '--index'
        : ''
  const help = [discovery, ...names].filter(Boolean).join(' ')
  writeFileSync(
    join(home, 'studio'),
    `#!/bin/sh
set -eu
export AGENTIC3D_HOME="$(cd "$(dirname "$0")" && pwd)"
${mode === 'library' ? 'export AGENTIC3D_LIBRARY="$AGENTIC3D_HOME"' : 'unset AGENTIC3D_LIBRARY'}
case "$1" in
  help) set -- help ${help} ;;
  ${scoped || cold ? names.join('|') : '*'}) ;;
  *) echo 'Unknown tool' >&2; exit 1 ;;
esac
status=0
${"'" + executable.replaceAll("'", "'\\''") + "'"} "$@" || status=$?
printf '%s %s\\n' "$1" "$status" >> "$AGENTIC3D_HOME/calls"
exit "$status"
`,
    { mode: 0o700 },
  )
  return home
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const task = process.argv[2] ?? 'scoped'
  const { fixture } = await brief(task)
  for (const mode of order(task)) console.log(mode, prepare(mode, fixture, task))
}
