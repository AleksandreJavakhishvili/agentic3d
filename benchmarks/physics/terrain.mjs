import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../../src/sdk.ts'
import example from '../../examples/terrain.json' with { type: 'json' }

// Identical triangles. Give the control a generic mesh identity to force tree lookup.
const size = 128
const heights = Array.from({ length: size }, (_, y) =>
  Array.from({ length: size }, (_, x) =>
    Math.max(Math.abs(x - 64), Math.abs(y - 64)) <= 8 ? 0.25 : 0.5 + 0.2 * Math.sin(x) * Math.cos(y),
  ),
)
const frame = evaluate({
  ...example,
  shapes: { basin: { kind: 'heightfield', heights } },
  parts: {
    ...example.parts,
    terrain: { ...example.parts.terrain, dimensions: [254, 254, 12] },
    ball: { ...example.parts.ball, position: [0, 0, 5] },
  },
})
const { model } = frame
const control = {
  ...frame,
  model: {
    objects: { ...model.objects, terrain: { ...model.objects.terrain, mesh: 'generic' } },
    meshes: { ...model.meshes, generic: model.meshes['procedural-basin'] },
  },
}
async function trial(input) {
  const before = performance.now()
  const world = await openPhysics(input)
  try {
    const start = performance.now()
    world.step()
    const first = performance.now()
    for (let i = 0; i < 200; i++) world.step()
    const end = performance.now()
    assert.ok(world.contacts().length)
    return {
      openMs: start - before,
      firstMs: first - start,
      next200Ms: end - first,
      motion: world.motion('ball'),
    }
  } finally {
    world.free()
  }
}
const trials = [control, frame].map((input) => ({ input, open: [], first: [], rest: [] }))
for (let i = 0; i < 8; i++) {
  let prior
  for (const t of i % 2 ? trials : trials.toReversed()) {
    const r = await trial(t.input)
    if (prior) assert.deepEqual(prior, r.motion)
    prior = r.motion
    if (i) {
      t.open.push(r.openMs)
      t.first.push(r.firstMs)
      t.rest.push(r.next200Ms)
    }
  }
}
const median = (a) => a.sort((a, b) => a - b)[3]
console.table(
  trials.map(({ open, first, rest }, i) => ({
    mesh: i ? 'terrain' : 'generic',
    openMs: median(open),
    firstMs: median(first),
    next200Ms: median(rest),
  })),
)
