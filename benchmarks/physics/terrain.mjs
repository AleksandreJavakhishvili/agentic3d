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
const mode = process.argv[2] ?? 'contact'
const probe = {
  origin: [0.31, 0.51, 14],
  direction: [0, 0, -1],
  maxDistance: 13,
  surface: 'mesh',
  exclude: ['ball'],
}
function prepare(world) {
  switch (mode) {
    case 'contact':
      return () => world.step()
    case 'ray':
      return world.prepareRays([probe])
    case 'cast':
      return world.prepareShapes([{ ...probe, shape: { type: 'sphere', radius: 0.25 } }])
    default:
      throw Error('Expected contact, ray or cast')
  }
}
async function trial(input) {
  const before = performance.now()
  const world = await openPhysics(input)
  try {
    const run = prepare(world)
    const start = performance.now()
    const result = run()
    const first = performance.now()
    for (let i = 0; i < 200; i++) run()
    const end = performance.now()
    if (mode === 'contact') assert.ok(world.contacts().length)
    else assert.equal(result[0]?.body, 'terrain')
    return {
      openMs: start - before,
      firstMs: first - start,
      next200Ms: end - first,
      motion: mode === 'contact' ? world.motion('ball') : result,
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
