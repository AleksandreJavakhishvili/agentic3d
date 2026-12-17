import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { z } from 'zod'
import example from '../examples/modeling.json' with { type: 'json' }
import { evaluate } from '../src/scene.js'
import { assetSchema } from '../src/assets.js'
import { shapeGeometry, shapeSchema } from '../src/modeling.js'

function solid(input: unknown, holes = 0) {
  const mesh = shapeGeometry(shapeSchema.parse(input))
  assetSchema.parse(mesh)
  const { positions, indices, normals } = mesh
  const vertices: Vector3[] = []
  for (let i = 0; i < positions.length; i += 3) {
    vertices.push(new Vector3().fromArray(positions, i))
    assert.ok(Math.abs(new Vector3().fromArray(normals!, i).length() - 1) < 1e-5)
  }
  for (const axis of ['x', 'y', 'z'] as const) {
    const values = vertices.map((p) => p[axis])
    assert.equal(Math.min(...values), -0.5)
    assert.equal(Math.max(...values), 0.5)
  }
  const edges = new Set<number>()
  const key = (a: number, b: number) => a * vertices.length + b
  let volume = 0
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3)
    volume += vertices[a].dot(vertices[b].clone().cross(vertices[c])) / 6
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      assert.ok(!edges.has(key(u, v)), 'duplicate directed edge')
      edges.add(key(u, v))
    }
  }
  for (const edge of edges)
    assert.ok(edges.has(key(edge % vertices.length, Math.floor(edge / vertices.length))), 'open seam')
  assert.equal(vertices.length - edges.size / 2 + indices.length / 3, 2 - 2 * holes)
  assert.ok(volume > 0 && volume <= 1.000001)
  return volume
}

test('profile winding, automatic caps and axis poles', () => {
  const cylinder = solid({
    kind: 'lathe',
    profile: [
      [2, 4],
      [2, 0],
    ],
  })
  assert.ok(Math.abs(cylinder - Math.PI / 4) < 0.001)
  const cone = solid({
    kind: 'lathe',
    profile: [
      [0, 0],
      [2, 0],
      [0, 4],
    ],
  })
  assert.ok(Math.abs(cone - cylinder / 3) < 1e-8)
})
test('concave polygon supports a chamfer and either winding', () => {
  const polygon = [
    [0, 0],
    [4, 0],
    [4, 2],
    [2, 2],
    [2, 4],
    [0, 4],
  ]
  const base = solid({ kind: 'extrude', polygon })
  assert.ok(Math.abs(base - 0.75) < 1e-8)
  assert.ok(solid({ kind: 'extrude', polygon: polygon.reverse(), bevel: 0.2 }) < base)
})
test('sweeps close both ends and transport sections around 3D bends', () => {
  solid({
    kind: 'sweep',
    path: [
      [0, 0, 2],
      [0, 0, -2],
    ],
    radius: 1,
  })
  solid({
    kind: 'sweep',
    path: [
      [0, 0, 0],
      [0, 0, 2],
      [3, 1, 3],
      [3, 4, 2],
    ],
    radius: 0.3,
  })
})
test('rounded box welds face boundaries at both segment limits', () => {
  for (const segments of [1, 16]) solid({ kind: 'roundedBox', size: [3, 4, 2], radius: 0.8, segments })
})
test('sample reuses valid named solids', () => {
  const { model } = evaluate(example)
  assert.equal(Object.keys(model.meshes).length, 5)
  assert.equal(model.objects.dawn.mesh, model.objects.dusk.mesh)
  assert.equal(model.objects.dawn.matrix[0], 84)
  assert.equal(model.objects.dawn.matrix[14], 48.5)
  const used = new Set(Object.values(example.parts).map((p) => p.asset))
  assert.deepEqual(used, new Set(Object.keys(example.shapes)))
  for (const s of Object.values(example.shapes)) solid(s)
})
test('reject invalid outlines, offsets, paths and tessellation limits', () => {
  const square = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ]
  const sweep = { kind: 'sweep', radius: 0.2 }
  for (const input of [
    {
      kind: 'lathe',
      profile: [
        [1, 0],
        [0, 1],
        [1, 2],
      ],
    },
    {
      kind: 'lathe',
      profile: [
        [1, 0],
        [1, 1],
      ],
      segments: 257,
    },
    {
      kind: 'lathe',
      profile: [
        [-1, 0],
        [2, 1],
      ],
    },
    {
      kind: 'extrude',
      polygon: [
        [0, 0],
        [2, 2],
        [0, 2],
        [3, 0],
      ],
    },
    { kind: 'extrude', polygon: square, bevel: 0.5 },
    { kind: 'extrude', polygon: square, depth: 4, bevel: 0.6 },
    { kind: 'extrude', polygon: Array(129).fill([1, 1]) },
    {
      ...sweep,
      path: [
        [0, 0, 0],
        [0, 0, 0],
      ],
    },
    {
      ...sweep,
      path: [
        [0, 0, 0],
        [0, 0, 1],
        [0, 0, 0],
      ],
    },
    {
      ...sweep,
      path: [
        [0, 0, 0],
        [2, 2, 0],
        [2, 0, 0],
        [0, 2, 0],
      ],
    },
    {
      ...sweep,
      path: [
        [0, 0, 0],
        [0.1, 0, 0],
        [0.1, 1, 0],
      ],
    },
    { kind: 'roundedBox', radius: 0.5 },
    { kind: 'roundedBox', segments: 2.5 },
    { kind: 'roundedBox', typo: 1 },
  ])
    assert.equal(shapeSchema.safeParse(input).success, false, JSON.stringify(input))
  assert.ok(z.toJSONSchema(shapeSchema))
})

const rectangle = (x: number, y: number, w = 2, h = 2) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
]
const plate = {
  kind: 'extrude',
  polygon: rectangle(0, 0, 10, 6),
  depth: 2,
  holes: [rectangle(2, 2), rectangle(6, 2).reverse()],
}

test('two aligned openings preserve manifold seams, signed volume and genus', () => {
  const volume = solid(plate, 2)
  assert.ok(Math.abs(volume - 52 / 60) < 1e-6)
  const reversed = {
    ...plate,
    polygon: plate.polygon.slice().reverse(),
    holes: plate.holes.map((h) => h.slice().reverse()),
  }
  assert.ok(Math.abs(solid(reversed, 2) - volume) < 1e-6)
  const cut = solid({ ...plate, bevel: 0.25 }, 2)
  assert.ok(cut < volume && cut > 0.8)
})

test('extrusion rejects intersecting, touching, exterior, nested and bevel-colliding openings', () => {
  for (const holes of [
    [rectangle(0, 2)],
    [rectangle(11, 2)],
    [rectangle(9, 2)],
    [rectangle(2, 2), rectangle(4, 2)],
    [rectangle(2, 2), rectangle(3, 1)],
    [rectangle(1, 1, 5, 4), rectangle(2, 2)],
  ]) {
    assert.equal(shapeSchema.safeParse({ ...plate, holes }).success, false)
  }
  for (const holes of [[rectangle(0.4, 2)], [rectangle(2, 2), rectangle(4.5, 2)]]) {
    assert.equal(shapeSchema.safeParse({ ...plate, holes, bevel: 0.3 }).success, false)
  }
})

test('crease angle isolates flat caps and inward facing hole walls', () => {
  const mesh = shapeGeometry(shapeSchema.parse({ ...plate, creaseAngle: 30 }))
  const normals = new Set<string>()
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = new Vector3().fromArray(mesh.positions, i)
    if (p.distanceTo(new Vector3(-0.3, -1 / 6, 0.5)) < 1e-6)
      normals.add(mesh.normals!.slice(i, i + 3).join(','))
  }
  assert.deepEqual(normals, new Set(['0,0,1', '1,0,0', '0,1,0']))
})

test('surface nets converge on sphere volume with shared edges and outward normals', () => {
  const ball = { kind: 'blend', strokes: [{ start: [0, 0, 0], end: [0, 0, 0], radius: 1 }] }
  const coarse = solid({ ...ball, resolution: 16 }),
    fine = solid({ ...ball, resolution: 48 })
  assert.ok(Math.abs(fine - Math.PI / 6) < 0.002)
  assert.ok(Math.abs(fine - Math.PI / 6) < Math.abs(coarse - Math.PI / 6))
  const g = shapeGeometry(shapeSchema.parse(ball))
  for (let i = 0; i < g.positions.length; i += 3) {
    const p = new Vector3().fromArray(g.positions, i).normalize()
    assert.ok(p.dot(new Vector3().fromArray(g.normals!, i)) > 0.999)
  }
})

test('a tapered Y joint joins branches with continuous increasing volume', () => {
  const fork = {
    kind: 'blend',
    resolution: 40,
    strokes: [
      { start: [0, 0, -3], end: [0, 0, 0], radius: 1.6, endRadius: 1.25 },
      { start: [0, 0, -1], end: [-3, 0, 3], radius: 1, endRadius: 0.7 },
      { start: [0, 0, -1], end: [3, 0, 3], radius: 1, endRadius: 0.7 },
    ],
  }
  const volume = solid(fork)
  assert.ok(solid({ ...fork, smooth: 1 }) > volume)
  const reverse = {
    ...fork,
    strokes: fork.strokes.map((s) => ({
      start: s.end,
      end: s.start,
      radius: s.endRadius,
      endRadius: s.radius,
    })),
  }
  assert.ok(Math.abs(solid(reverse) - volume) < 0.00001)
})
test('blends bound resolution, reject undersampling and handle a contained endpoint', () => {
  const stroke = { start: [0, 0, 0], end: [0.1, 0, 0], radius: 2, endRadius: 1 }
  const shape = { kind: 'blend', strokes: [stroke] }
  assert.ok(Math.abs(solid(shape) - Math.PI / 6) < 0.002)
  for (const change of [
    { smooth: 2 },
    { resolution: 97 },
    { strokes: [] },
    { strokes: Array(33).fill(stroke) },
    { strokes: [{ ...stroke, endRadius: 0.01 }] },
  ]) {
    assert.equal(shapeSchema.safeParse({ ...shape, ...change }).success, false)
  }
})

test('the 32-stroke coral compiles to a closed shaded surface in the agent SDK and GLB', async () => {
  const { default: coral } = await import('../examples/coral.json', { with: { type: 'json' } })
  const { glb } = await import('../src/sdk.js')
  const { NodeIO } = await import('@gltf-transform/core')
  const { auditMesh } = await import('../src/mesh.js')
  const frame = evaluate(coral)
  const mesh = frame.model.meshes['procedural-fan']
  const audit = auditMesh(mesh)
  assert.deepEqual(audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  assert.equal(audit.degenerate, 0)
  assert.equal(audit.normals?.opposingTriangles, 0)
  assert.equal(audit.vertices - audit.triangles / 2, 2)
  const bytes = await glb(frame, { shot: false })
  const doc = await new NodeIO().readBinary(bytes)
  const node = doc
    .getRoot()
    .listNodes()
    .find((n) => n.getName() === 'coral')
  assert.equal(node?.getMesh()?.listPrimitives()[0].getIndices()?.getCount(), mesh.indices.length)
})

test('sweep supports independent width and thickness through bends and tapered tips', () => {
  const shape = {
    kind: 'sweep',
    path: [
      [0, 0, 0],
      [3, 0, 0],
      [6, 0, 0],
    ],
    radius: [
      [2, 1],
      [1, 0.25],
      [0.1, 0.1],
    ],
    segments: 16,
  }
  solid(shape)
  const mesh = shapeGeometry(shapeSchema.parse(shape))
  // For a +X tangent the transported axes start at +Y and +Z.
  const middle = mesh.positions.slice(17 * 3, 33 * 3)
  const max = (k: number) => Math.max(...middle.filter((_, i) => i % 3 === k))
  assert.equal(max(1), 0.25)
  assert.equal(max(2), 0.125)
  solid({
    ...shape,
    path: [
      [0, 0, 0],
      [4, 0, 0],
      [5, 1, 4],
    ],
  })
  const round = (radius: unknown) => shapeGeometry(shapeSchema.parse({ ...shape, radius }))
  assert.deepEqual(
    round(1),
    round([
      [1, 1],
      [1, 1],
      [1, 1],
    ]),
  )
})

test('sweep rejects incomplete profiles, collapsed axes and flares through miter planes', () => {
  const shape = {
    kind: 'sweep',
    path: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
    ],
  }
  const valid = (radius: unknown) => shapeSchema.safeParse({ ...shape, radius }).success
  assert.ok(
    valid([
      [1, 1],
      [1, 1],
      [1, 1],
    ]),
  )
  assert.ok(
    !valid([
      [1, 1],
      [1, 1],
    ]),
  )
  assert.ok(
    !valid([
      [1, 1],
      [0, 1],
      [1, 1],
    ]),
  )
  assert.ok(
    !valid([
      [3, 1],
      [0.5, 1],
      [1, 1],
    ]),
  )
})

test('closed sweep joins the seam without caps and transports frames on spatial loops', () => {
  const path = Array.from({ length: 121 }, (_, i) => {
    const t = (2 * Math.PI * i) / 120
    return [2.49 * Math.cos(t), 2.49 * Math.sin(t), 0.22]
  })
  solid({ kind: 'sweep', path, radius: 0.044 }, 1)
  const loop = [
    [0, 0, 0],
    [4, 0, 0],
    [5, 3, 2],
    [2, 5, 4],
    [0, 3, 1],
    [0, 0, 0],
  ]
  solid({ kind: 'sweep', path: loop, radius: 0.1 }, 1)
  assert.throws(
    () =>
      shapeSchema.parse({
        kind: 'sweep',
        path: loop,
        radius: loop.map((_, i) => (i ? [0.1, 0.1] : [0.2, 0.2])),
      }),
    /matching/,
  )
  assert.throws(
    () =>
      shapeSchema.parse({
        kind: 'sweep',
        path: [
          [0, 0, 0],
          [2, 2, 0],
          [2, 0, 0],
          [0, 2, 0],
          [0, 0, 0],
        ],
        radius: 0.1,
      }),
    /overlap/,
  )
})

test('round caps approach analytic capsule volume and seal elliptical tapers', () => {
  const sweep = {
    kind: 'sweep',
    path: [
      [0, 0, 0],
      [0, 0, 2],
    ],
    radius: 1,
    caps: ['round', 'round'],
  }
  // Unit bounding box normalization divides the volume by 2 * 2 * 4.
  const expected = (2 * Math.PI + (4 * Math.PI) / 3) / 16
  const coarse = solid({ ...sweep, segments: 8 })
  const fine = solid({ ...sweep, segments: 96 })
  assert.ok(coarse < fine && fine < expected && fine > expected * 0.998)
  solid({
    ...sweep,
    segments: 17,
    radius: [
      [1, 0.4],
      [0.2, 0.35],
    ],
  })
})

test('loft connects corresponding profiles with closed caps and positive winding', () => {
  const profile = [
    [-2, -1],
    [2, -1],
    [2, 1],
    [-2, 1],
  ]
  const sections = [
    { z: 0, profile },
    { z: 1, profile },
    { z: 4, profile },
  ]
  const shape = { kind: 'loft', sections, steps: 3 }
  assert.ok(Math.abs(solid({ ...shape, rounding: 1 }) - 1) < 1e-10)
  const rounded = solid(shape)
  assert.ok(rounded > 0.7 && rounded < 1)
  assert.throws(
    () => shapeSchema.parse({ ...shape, sections: sections.slice().reverse() }),
    /increasing Z/,
  )
  assert.throws(
    () =>
      solid({ ...shape, sections: sections.map((s) => ({ ...s, profile: profile.slice().reverse() })) }),
    /convex/,
  )
  assert.throws(
    () => solid({ ...shape, sections: [sections[0], { z: 2, profile: profile.slice(1) }] }),
    /matching/,
  )
})

test('loft rejects a folded strip or a loop traversed twice', () => {
  const profile = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ]
  const make = (a: number[][], b: number[][]) =>
    solid({
      kind: 'loft',
      steps: 1,
      sections: [
        { z: 0, profile: a },
        { z: 1, profile: b },
      ],
    })
  assert.throws(() => make(profile, [...profile.slice(2), ...profile.slice(0, 2)]), /aligned/)
  assert.throws(() => make(profile.concat(profile), profile.concat(profile)), /convex/)
})

test('closed lathe revolves a hollow profile without axis caps', () => {
  const profile = [
    [1, -1],
    [2, -1],
    [2, 1],
    [1, 1],
  ]
  const volume = solid({ kind: 'lathe', closed: true, profile }, 1)
  assert.ok(Math.abs(volume - (3 * Math.PI) / 16) < 0.001)
  assert.equal(solid({ kind: 'lathe', closed: true, profile: profile.reverse() }, 1), volume)
  assert.throws(() =>
    solid({
      kind: 'lathe',
      closed: true,
      profile: [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    }),
  )
})
