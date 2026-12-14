import { PNG } from 'pngjs'
import { Box3, Ray, Triangle, Vector3 } from 'three'
import type { Geometry } from '../types.js'

type Facet = { triangle: Triangle; normal: Vector3; center: Vector3 }
type Node = { bounds: Box3 } & ({ facets: Facet[] } | { left: Node; right: Node })

// Split once per cut so repeated internal reflections only visit nearby triangles.
function buildTree(facets: Facet[]): Node {
  const bounds = new Box3()
  for (const {
    triangle: { a, b, c },
  } of facets) {
    bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
  }
  if (facets.length <= 6) return { bounds, facets }
  const { x, y, z } = bounds.getSize(new Vector3())
  const axis = x >= y && x >= z ? 'x' : y >= z ? 'y' : 'z'
  facets.sort((a, b) => a.center[axis] - b.center[axis])
  const mid = facets.length >> 1
  return { bounds, left: buildTree(facets.slice(0, mid)), right: buildTree(facets.slice(mid)) }
}

const colors = {
  background: 0x0c1220,
  returned: 0x22d3ee,
  leaked: 0xfb923c,
  trapped: 0xa855f7,
}

type Sampling = { ior: number; size: number }
export function analyzeCut(geometry: Geometry, options: Sampling) {
  const metrics = measureCut(geometry, options, true)
  const { png, ...fractions } = metrics
  return { ...fractions, map: PNG.sync.write(png!) }
}

export function measureCut(geometry: Geometry, { ior, size }: Sampling, capture = false) {
  if (!Number.isFinite(ior) || ior < 1) throw new RangeError('Expected IOR >= 1')
  if (!Number.isSafeInteger(size) || size < 1)
    throw new RangeError('Expected a positive integer map size')
  const { positions, indices } = geometry
  const vertex = (i: number) => new Vector3().fromArray(positions, indices[i] * 3)
  const facets: Facet[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = new Triangle(vertex(i), vertex(i + 1), vertex(i + 2))
    const normal = triangle.getNormal(new Vector3())
    if (normal.lengthSq() > 0)
      facets.push({ triangle, normal, center: triangle.getMidpoint(new Vector3()) })
  }
  const tree = buildTree(facets)
  const center = tree.bounds.getCenter(new Vector3())
  const extent = tree.bounds.getSize(new Vector3())
  const span = Math.max(extent.x, extent.y) * 1.05
  if (!(span > 0)) throw new Error('Cut has no face-up area')
  const epsilon = span * 1e-9
  const ray = new Ray()
  const point = new Vector3(),
    normal = new Vector3()
  let nearest: Facet | undefined
  let distance: number

  function visit(node: Node) {
    if (!ray.intersectBox(node.bounds, point)) return
    if ('facets' in node) {
      for (const facet of node.facets) {
        const { a, b, c } = facet.triangle
        if (!ray.intersectTriangle(a, b, c, false, point)) continue
        const t = point.distanceTo(ray.origin)
        if (t > epsilon && t < distance) {
          nearest = facet
          distance = t
        }
      }
    } else {
      visit(node.left)
      visit(node.right)
    }
  }

  function hit(): Facet | undefined {
    nearest = undefined
    distance = Infinity
    visit(tree)
    return nearest
  }

  function trace(x: number, y: number): keyof typeof colors {
    ray.origin.set(x, y, tree.bounds.max.z + span)
    const d = ray.direction.set(0, 0, -1)
    // One transmission on entry, then allow up to 32 internal facet encounters.
    for (let bounce = 0; bounce <= 32; bounce++) {
      const facet = hit()
      if (!facet) return bounce === 0 ? 'background' : 'trapped'
      ray.recast(distance)
      normal.copy(facet.normal)
      if (d.dot(normal) > 0) normal.negate()
      const cosine = -d.dot(normal)
      const eta = bounce === 0 ? 1 / ior : ior
      const k = 1 - eta * eta * (1 - cosine * cosine)
      if (k < 0) {
        d.reflect(normal)
        continue
      }
      // Snell's law. Classify by the hemisphere reached by the transmitted ray.
      d.multiplyScalar(eta)
        .addScaledVector(normal, eta * cosine - Math.sqrt(k))
        .normalize()
      if (bounce > 0) return d.z > 0 ? 'returned' : 'leaked'
    }
    return 'trapped'
  }

  const png = capture ? new PNG({ width: size, height: size }) : undefined
  const counts = { background: 0, returned: 0, leaked: 0, trapped: 0 }
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const result = trace(
        center.x + ((col + 0.5) / size - 0.5) * span,
        center.y + (0.5 - (row + 0.5) / size) * span,
      )
      counts[result]++
      png?.data.writeUInt32BE(colors[result] * 256 + 255, 4 * (row * size + col))
    }
  }
  const total = size * size - counts.background
  if (!total) throw new Error('No face-up samples hit the cut')
  return {
    png,
    returnFraction: counts.returned / total,
    leakageFraction: counts.leaked / total,
    trappedFraction: counts.trapped / total,
  }
}
