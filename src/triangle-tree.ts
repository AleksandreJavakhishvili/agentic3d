import { Box3, Triangle, Vector3 } from 'three'
export type Face = { number: number; triangle: Triangle; center: Vector3 }
export type Tree = { bounds: Box3; faces: Face[]; children?: [Tree, Tree] }

function tree(faces: Face[]): Tree {
  const bounds = new Box3()
  for (const {
    triangle: { a, b, c },
  } of faces)
    bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
  return { bounds, faces }
}
export function surface({ points, indices }: { points: Vector3[]; indices: number[] }, name: string) {
  const faces: Face[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = new Triangle(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]])
    if (triangle.getArea() > 0)
      faces.push({ number: i / 3, triangle, center: triangle.getMidpoint(new Vector3()) })
  }
  if (!faces.length) throw Error('No measurable surface for ' + name)
  return tree(faces)
}

// Build only those branches that survive the nearest-distance bound.
export function split(node: Tree) {
  if (!node.children) {
    const span = node.bounds.getSize(new Vector3())
    const axis = span.x >= span.y && span.x >= span.z ? 'x' : span.y >= span.z ? 'y' : 'z'
    const faces = node.faces.sort((a, b) => a.center[axis] - b.center[axis])
    const mid = faces.length >> 1
    node.children = [tree(faces.slice(0, mid)), tree(faces.slice(mid))]
  }
  return node.children
}
