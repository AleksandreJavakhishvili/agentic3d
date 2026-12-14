import { Box3, Line3, Matrix4, Plane, Ray, Triangle, Vector3 } from 'three'
import { evaluate, patch } from './scene.js'
import type { Frame, Model, Scene } from './types.js'

type Face = { number: number; triangle: Triangle; center: Vector3 }
type Tree = { bounds: Box3; faces: Face[]; children?: [Tree, Tree] }

function tree(faces: Face[]): Tree {
  const bounds = new Box3()
  for (const {
    triangle: { a, b, c },
  } of faces)
    bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
  return { bounds, faces }
}
function surface(model: Model, name: string) {
  const object = model.objects[name]
  if (!Object.hasOwn(model.objects, name)) throw Error('Unknown object ' + name)
  const matrix = new Matrix4().fromArray(object.matrix)
  const { positions, indices } = model.meshes[object.mesh]
  const points: Vector3[] = []
  for (let i = 0; i < positions.length; i += 3)
    points.push(new Vector3().fromArray(positions, i).applyMatrix4(matrix))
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
function split(node: Tree) {
  if (!node.children) {
    const span = node.bounds.getSize(new Vector3())
    const axis = span.x >= span.y && span.x >= span.z ? 'x' : span.y >= span.z ? 'y' : 'z'
    const faces = node.faces.sort((a, b) => a.center[axis] - b.center[axis])
    const mid = faces.length >> 1
    node.children = [tree(faces.slice(0, mid)), tree(faces.slice(mid))]
  }
  return node.children
}

function lowerBound(a: Box3, b: Box3) {
  const x = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x)
  const y = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y)
  const z = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z)
  return x * x + y * y + z * z
}

// Keep transformed triangles and split branches local to one evaluated pose.
export function gapReader(model: Model) {
  const cache = new Map<string, Tree>()
  function get(name: string) {
    let result = cache.get(name)
    if (!result) {
      result = surface(model, name)
      cache.set(name, result)
    }
    return result
  }
  return (first: string, second: string) => {
    if (first === second) throw Error('Choose two different objects')
    return measure(first, second, get(first), get(second))
  }
}

export function surfaceGap(model: Model, first: string, second: string) {
  return gapReader(model)(first, second)
}

// Compare vertices to faces, edges to faces and interior edge pairs.
// Endpoint minima are already covered by the vertex-to-face tests.
function measure(first: string, second: string, firstTree: Tree, secondTree: Tree) {
  const left = new Vector3(),
    right = new Vector3(),
    p = new Vector3(),
    q = new Vector3(),
    edge = new Line3(),
    plane = new Plane(),
    ray = new Ray()
  let best = Infinity,
    i = -1,
    j = -1
  function consider(a: Vector3, b: Vector3, x: Face, y: Face) {
    const d = a.distanceToSquared(b)
    if (d >= best) return
    best = d
    left.copy(a)
    right.copy(b)
    i = x.number
    j = y.number
  }
  function inspect(x: Face, y: Face, reverse: boolean) {
    const a = x.triangle,
      b = y.triangle
    b.getPlane(plane)
    for (let k = 0; k < 3; k++) {
      const start = k === 0 ? a.a : k === 1 ? a.b : a.c
      const end = k === 0 ? a.b : k === 1 ? a.c : a.a
      b.closestPointToPoint(start, p)
      if (reverse) consider(p, start, y, x)
      else consider(start, p, x, y)
      if (best === 0) return
      ray.origin.copy(start)
      const lengthSq = ray.direction.subVectors(end, start).lengthSq()
      ray.direction.normalize()
      // A nearly coplanar ray can report an intersection outside the face.
      // Intersect the finite segment with its plane, then check barycentrics.
      if (plane.intersectLine(edge.set(start, end), p) && b.containsPoint(p)) {
        if (reverse) consider(p, p, y, x)
        else consider(p, p, x, y)
        return
      }
      if (reverse) continue
      for (let e = 0; e < 3; e++) {
        ray.distanceSqToSegment(
          e === 0 ? b.a : e === 1 ? b.b : b.c,
          e === 0 ? b.b : e === 1 ? b.c : b.a,
          p,
          q,
        )
        if (start.distanceToSquared(p) <= lengthSq) consider(p, q, x, y)
      }
    }
  }
  function search(a: Tree, b: Tree) {
    if (lowerBound(a.bounds, b.bounds) >= best) return
    if (a.faces.length <= 4 && b.faces.length <= 4) {
      for (const x of a.faces)
        for (const y of b.faces) {
          inspect(x, y, false)
          if (best !== 0) inspect(y, x, true)
          if (best === 0) return
        }
      return
    }
    const onLeft = a.faces.length >= b.faces.length
    const other = onLeft ? b : a
    let [u, v] = split(onLeft ? a : b)
    if (lowerBound(u.bounds, other.bounds) > lowerBound(v.bounds, other.bounds)) [u, v] = [v, u]
    if (onLeft) {
      search(u, b)
      search(v, b)
    } else {
      search(a, u)
      search(a, v)
    }
  }
  search(firstTree, secondTree)
  return {
    distance: Math.sqrt(best),
    first: { name: first, triangle: i, point: left.toArray() },
    second: { name: second, triangle: j, point: right.toArray() },
  }
}

// The translation along a shortest segment can reduce an unsigned gap.
// Once surfaces meet, its direction no longer defines a way to separate them.
export function fitGap(
  frame: Frame,
  gap: ReturnType<typeof surfaceGap>,
  target: number,
  source: Scene,
  temporary?: Parameters<typeof patch>[1],
) {
  const { scene, model } = frame
  const first = gap.first.name,
    second = gap.second.name
  const part = scene.parts?.[first]
  if (!part) throw Error('The moving object must be an authored part')
  if (target >= gap.distance) throw Error('Target must be smaller than the current surface gap')
  for (let id = scene.parts?.[second]?.parent; id; id = scene.parts?.[id]?.parent)
    if (id === first) throw Error('The reference object would move with its parent')
  const delta = new Vector3().fromArray(gap.second.point).sub(new Vector3().fromArray(gap.first.point))
  delta.setLength(gap.distance - target)
  if (part.parent) {
    // Child placements inherit rotation but never their parent's dimensions.
    const rotation = new Matrix4().extractRotation(
      new Matrix4().fromArray(model.objects[part.parent].matrix),
    )
    delta.applyMatrix4(rotation.transpose())
  }
  const position = delta.add(new Vector3(...part.position)).toArray()
  const changes = {
    ...temporary,
    parts: { ...temporary?.parts, [first]: { ...temporary?.parts?.[first], position } },
  }
  const trial = evaluate(patch(source, changes))
  const verified = surfaceGap(trial.model, first, second)
  if (Math.abs(verified.distance - target) > 1e-7)
    throw Error('Could not verify the requested surface gap')
  return { changes, verified }
}
