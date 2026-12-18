import assert from 'node:assert/strict'
// Creases can split indices. Weld identical exported positions before checking
// that each directed triangle edge has exactly one opposing edge.
export function checkShell({ geometry: g }) {
  const edges = new Map()
  const neighbors = []
  const pos = g.attributes.position
  const vertex = (i) => {
    const id = g.index ? g.index.getX(i) : i
    return [pos.getX(id), pos.getY(id), pos.getZ(id)].join(',')
  }
  for (let i = 0; i < (g.index?.count ?? pos.count); i += 3) {
    neighbors.push([])
    for (let j = 0; j < 3; j++) {
      const a = vertex(i + j),
        b = vertex(i + ((j + 1) % 3))
      assert.notEqual(a, b)
      const key = a + ' ' + b
      assert(!edges.has(key))
      edges.set(key, i / 3)
    }
  }
  assert(edges.size > 0)
  for (const [edge, id] of edges) {
    const other = edges.get(edge.split(' ').reverse().join(' '))
    assert.notEqual(other, undefined, 'open shell')
    neighbors[id].push(other)
  }
  const connected = new Set([0])
  for (const id of connected) for (const next of neighbors[id]) connected.add(next)
  assert.equal(connected.size, neighbors.length, 'disconnected triangles')
}
