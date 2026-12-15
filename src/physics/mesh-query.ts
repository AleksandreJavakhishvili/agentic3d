import { Triangle, Vector3 } from 'three'
import type { ContactBody } from './pair-contact.js'
import { fixedBatch } from './rigid-runtime.js'

// mesh_v2 keeps the immutable coordinates and index beside query scratch.
// A WASM build may grow memory, so read the packet again after every run.
type Geometry = NonNullable<ContactBody['instance']['contactMesh']>
const cache = new WeakMap<Geometry, ReturnType<typeof fixedBatch>>()
const header = 36

function prepare(geometry: Geometry, mode: number, center: Vector3, reach: number, radius = 0) {
  let batch = cache.get(geometry)
  if (!batch) {
    const { positions, indices, grid } = geometry
    const faces = indices.length / 3
    batch = fixedBatch('mesh_v2', header + positions.length + faces * (grid ? 4 : 11))
    batch.packet.set([0, positions.length, faces, grid?.rows ?? 0, grid?.cols ?? 0])
    batch.packet.set(positions, header)
    batch.packet.set(indices, header + positions.length)
    if (batch.run() < 0) throw Error('No measurable surface for mesh')
    cache.set(geometry, batch)
  }
  const row = batch.packet
  row.fill(0, 9, 31)
  row[0] = mode
  center.toArray(row, 6)
  row[15] = reach
  row[16] = radius
  return batch
}

function execute(batch: ReturnType<typeof fixedBatch>) {
  const count = batch.run()
  if (count < 0) throw Error('Invalid mesh query')
  return count
}

export function* nearby(geometry: Geometry, center: Vector3, reach: number) {
  const { positions, indices } = geometry
  const batch = prepare(geometry, 1, center, reach)
  const count = execute(batch)
  const start = header + positions.length + indices.length
  const triangle = new Triangle()
  for (const id of batch.packet.slice(start, start + count)) {
    triangle.a.fromArray(positions, 3 * indices[3 * id])
    triangle.b.fromArray(positions, 3 * indices[3 * id + 1])
    triangle.c.fromArray(positions, 3 * indices[3 * id + 2])
    yield triangle
  }
}

export function nearestSphere(mesh: ContactBody, body: ContactBody, center: Vector3, reach: number) {
  const batch = prepare(mesh.instance.contactMesh!, 2, center, reach, body.radius)
  const hit = execute(batch)
  if (!hit) return
  const n = new Vector3().fromArray(batch.packet, 32).applyQuaternion(mesh.orientation)
  if (hit === 2) {
    const arm = body.position.clone().sub(mesh.position)
    const surfaceVelocity = arm.crossVectors(mesh.spin, arm).add(mesh.velocity)
    if (n.dot(body.velocity) > n.dot(surfaceVelocity)) n.negate()
  }
  return {
    n,
    overlap: batch.packet[31],
    points: [body.position.clone().addScaledVector(n, -body.radius)],
  }
}

export function sweepMesh(
  mesh: ContactBody,
  body: ContactBody,
  velocity: Vector3,
  acceleration: Vector3,
  margin: number,
  entry: boolean,
) {
  const p = body.position.clone().sub(mesh.position).applyQuaternion(mesh.inverse)
  const v = velocity.clone().applyQuaternion(mesh.inverse)
  const a = acceleration.clone().applyQuaternion(mesh.inverse)
  const batch = prepare(
    mesh.instance.contactMesh!,
    entry ? 5 : 3,
    p,
    body.bound + margin + v.length() + a.length(),
    body.radius,
  )
  const row = batch.packet
  v.toArray(row, 9)
  a.toArray(row, 12)
  if (!body.radius) {
    writeSolid(row, mesh, body)
    velocity.clone().applyQuaternion(body.inverse).toArray(row, 24)
    acceleration.clone().applyQuaternion(body.inverse).toArray(row, 27)
  }
  if (execute(batch)) return batch.packet[31]
}

function writeSolid(row: Float64Array, mesh: ContactBody, body: ContactBody) {
  body.inverse.clone().multiply(mesh.orientation).toArray(row, 17)
  body.instance.half.toArray(row, 21)
  row[30] = body.cylinder ? 1 : 0
}

export function meshPatch(mesh: ContactBody, body: ContactBody, center: Vector3, reach: number) {
  const batch = prepare(mesh.instance.contactMesh!, 4, center, reach)
  writeSolid(batch.packet, mesh, body)
  body.orientation.toArray(batch.packet, 9)
  body.position.toArray(batch.packet, 24)
  const count = execute(batch)
  if (!count) return
  const row = batch.packet
  return {
    n: new Vector3().fromArray(row, 32),
    overlap: row[31],
    points: Array.from({ length: count }, (_, i) => new Vector3().fromArray(row, 6 + 3 * i)),
  }
}
