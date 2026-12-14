import assert from 'node:assert/strict'
import { Box3, Vector3 } from 'three'
import { solidReader } from '../../src/solid.js'
import { worldMesh } from '../../src/world-geometry.js'
import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, editableFusion, fuseParts, glb } from '../../src/sdk.js'
import { patch } from '../../src/scene.js'
import { gapReader } from '../../src/surface-gap.js'
import { traceImage } from '../../src/tracer.js'
import { reviewPair } from '../../src/render-review.js'

const original = evaluate(JSON.parse(readFileSync('../Pip groom.json', 'utf8')))
const list = (...indices: number[]) => indices.map((i) => 'part' + i)
const left = list(72, 76, 77, 79),
  right = list(72, 82, 83)
const groups = [
  { name: 'leftArm', parts: list(66, 67, 68), tools: left },
  { name: 'rightArm', parts: list(69, 70, 71), tools: right },
  { name: 'leftPaw', parts: list(97, 98, 99, 100), tools: left },
  { name: 'rightPaw', parts: list(101, 102, 103, 104), tools: right },
]
const messages = process.argv.includes('--messages')
const editable = messages || process.argv.includes('--editable')
const build = editable ? editableFusion : fuseParts
let scene = original.scene
for (const { name, parts, tools } of groups) {
  const arm = name.endsWith('Arm')
  const result = build(original, {
    parts,
    name,
    subtract: { parts: tools, clearance: arm ? 0.26 : 0.12 },
    resolution: arm ? 104 : 72,
    smooth: 0.55,
  })
  if (result.components !== 1) throw Error('Disconnected surface ' + name)
  if (!messages) console.log(name, result.audit.triangles, result.step, result.removedSamples)
  scene = patch(scene, result.changes)
}
const started = performance.now()
const fitted = evaluate(scene)
const evaluationMs = performance.now() - started
if (editable) {
  const bakedJson = readFileSync('../Pip grip.json', 'utf8')
  const compact = JSON.stringify(fitted.scene)
  const repeat = performance.now()
  const restored = evaluate(JSON.parse(compact))
  const repeatMs = performance.now() - repeat
  assert.deepEqual(restored.model, fitted.model)
  const start = performance.now()
  const baked = evaluate(JSON.parse(bakedJson))
  const bakedMs = performance.now() - start
  assert.deepEqual(fitted.model, baked.model)
  if (messages) {
    process.stdout.write(
      JSON.stringify({
        baked: [bakedJson],
        editable: [compact],
        recipes: [JSON.stringify(fitted.scene.fusions)],
      }),
    )
  } else
    console.log({
      bakedBytes: Buffer.byteLength(bakedJson),
      editableBytes: Buffer.byteLength(compact),
      evaluationMs,
      repeatMs,
      bakedMs,
    })
}
if (!messages) {
  const gap = gapReader(fitted.model)
  const envelope = list(...Array.from({ length: 25 }, (_, i) => 72 + i))
  const solid = solidReader(fitted.model)
  const surfaces = new Map(
    [...groups.map((g) => g.name), ...envelope].map((name) => {
      const { points } = worldMesh(fitted.model, name)
      return [
        name,
        { bounds: new Box3().setFromPoints(points), probe: new Box3(points[0], points[0]) },
      ] as const
    }),
  )
  for (const { name } of groups) {
    let closest = Infinity
    let nearest = ''
    const part = surfaces.get(name)!
    for (const detail of envelope) {
      const target = surfaces.get(detail)!
      // Each output and each envelope detail is a connected closed shell.
      // Disjoint surfaces alone do not exclude complete containment.
      if (
        part.bounds.intersectsBox(target.bounds) &&
        (solid(name)(target.probe) || solid(detail)(part.probe))
      )
        throw Error('Containment ' + name + ' ' + detail)
      const distance = gap(name, detail).distance
      if (!(distance > 0.01))
        throw Error('Insufficient clearance ' + name + ' ' + detail + ' ' + distance)
      if (distance < closest) {
        closest = distance
        nearest = detail
      }
    }
    console.log(name, { nearest, closest })
  }
  const before = solidReader(original.model)
  for (const [side, x, arm, paw] of [
    ['left', -17, 'part68', 'part97'],
    ['right', 19, 'part71', 'part101'],
  ] as const) {
    const p = new Vector3(x, -29, 49)
    const point = new Box3(p, p)
    if (!before(arm)(point) || !before(paw)(point) || !before('part72')(point))
      throw Error('Expected original overlap ' + side)
    if (!solid('part72')(point) || solid(side + 'Arm')(point) || solid(side + 'Paw')(point))
      throw Error('Point test failed ' + side)
  }
  for (const side of ['left', 'right']) {
    const d = gap(side + 'Arm', side + 'Paw').distance
    if (d > 1e-7) throw Error('Disconnected wrist ' + side)
  }
  const { png } = await traceImage(fitted, {
    width: 1024,
    height: 1024,
    samples: 192,
    backend: process.argv.includes('--cpu') ? 'cpu' : 'metal',
    denoise: true,
    sampler: 'progressive',
    toneMapping: 'filmic',
  })
  const base = editable ? '../Pip editable' : '../Pip grip'
  writeFileSync(base + '.png', png)
  writeFileSync(base + '.json', JSON.stringify(fitted.scene))
  writeFileSync(base + '.glb', await glb(fitted))
  writeFileSync(
    base + '.html',
    reviewPair(
      { label: 'Original grip', png: readFileSync('../Pip groom.png') },
      { label: 'Fitted grip', png },
    ).html,
  )
}
