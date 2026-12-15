import * as T from 'three'
import { instanceGroups } from './instances.js'
import { fixedBatch } from '../physics/rigid-runtime.js'
import { reduceGrid } from '../mesh-packet.js'
import type { Frame, Geometry } from '../types.js'
function bufferGeometry(g: Geometry) {
  const buffer = new T.BufferGeometry()
  buffer.setAttribute('position', new T.Float32BufferAttribute(g.positions, 3))
  buffer.setIndex(g.indices)
  if (g.normals) buffer.setAttribute('normal', new T.Float32BufferAttribute(g.normals, 3))
  else buffer.computeVertexNormals()
  return buffer
}
export function buildMeshes(
  world: T.Scene,
  { scene, model }: Frame,
  floor?: string,
  pickups: string[] = [],
) {
  const geometry = new Map<string, T.BufferGeometry>()
  for (const [id, g] of Object.entries(model.meshes)) {
    geometry.set(id, bufferGeometry(g))
  }
  const meshes = new Map<string, T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>>()
  for (const [id, obj] of Object.entries(model.objects)) {
    const material = scene.materials[obj.material]
    const mesh = new T.Mesh(
      geometry.get(obj.mesh),
      new T.MeshStandardMaterial({
        color: material.color,
        roughness: material.roughness,
        metalness: material.kind === 'metal' ? 0.35 : 0,
        emissive: pickups.includes(id) ? material.color : 0,
        emissiveIntensity: 0.45,
      }),
    )
    mesh.applyMatrix4(new T.Matrix4().fromArray(obj.matrix))
    mesh.castShadow = id !== floor
    mesh.receiveShadow = true
    meshes.set(id, mesh)
    world.add(mesh)
  }
  const budget = scene.game?.detailPixels
  const choices = new Map<string, { geometry: T.BufferGeometry; error: number }>()
  if (budget) {
    // The candidate is measured once in local coordinates. Each current
    // model-view matrix is accounted for at draw time, including parents.
    const identity = new T.Matrix4().toArray()
    for (const [mesh, full] of geometry) {
      const choice = reduceGrid(
        { meshes: model.meshes, objects: { local: { mesh, matrix: identity, material: '' } } },
        ['local'],
        0.025,
      )
      if (!choice) continue
      full.computeBoundingSphere()
      choices.set(mesh, { geometry: bufferGeometry(choice.geometry), error: choice.error })
    }
  }
  const candidates = Array.from(meshes, ([name, mesh]) => {
    const choice = choices.get(model.objects[name].mesh)
    return choice ? { mesh, full: mesh.geometry, choice } : undefined
  }).filter((c) => c !== undefined)
  const batch = candidates.length ? fixedBatch('screen_lod_v1', 5 + 22 * candidates.length) : undefined
  const view = new T.Matrix4()
  const source = (name: string) => geometry.get(model.objects[name].mesh)!
  function selectDetail(
    camera: T.PerspectiveCamera | T.OrthographicCamera,
    canvas: Pick<HTMLCanvasElement, 'width' | 'height' | 'dataset'>,
  ) {
    if (!budget || !batch) return
    camera.updateMatrixWorld()
    const data = batch.packet
    const proj = camera.projectionMatrix.elements
    data[0] = budget
    data[1] = Math.max(Math.abs(proj[0]) * canvas.width, Math.abs(proj[5]) * canvas.height) / 2
    data[2] = Number(camera instanceof T.PerspectiveCamera)
    data[3] = camera.near
    data[4] = camera.far
    for (const [i, { mesh, full, choice }] of candidates.entries()) {
      const start = 5 + 22 * i
      mesh.updateWorldMatrix(true, false)
      view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld).toArray(data, start)
      const sphere = full.boundingSphere!
      sphere.center.toArray(data, start + 16)
      data[start + 19] = sphere.radius
      data[start + 20] = choice.error
      data[start + 21] = Number(mesh.geometry === choice.geometry)
    }
    const valid = batch.run() === 0
    let reduced = 0
    for (const [i, { mesh, full, choice }] of candidates.entries()) {
      // Animated vertex data no longer matches the authored error estimate.
      const use =
        valid &&
        mesh.visible &&
        batch.packet[26 + 22 * i] === 1 &&
        (full.getAttribute('position') as T.BufferAttribute).version === 0
      mesh.geometry = use ? choice.geometry : full
      if (use) reduced++
    }
    if (canvas.dataset.reducedMeshes !== String(reduced)) canvas.dataset.reducedMeshes = String(reduced)
  }
  function setupInstances(individual: string[] = []) {
    if (!scene.game?.instancing) return
    const excluded = new Set([...individual, ...pickups])
    if (floor) excluded.add(floor)
    for (const [name, obj] of Object.entries(model.objects))
      if (choices.has(obj.mesh)) excluded.add(name)
    return instanceGroups(world, model, meshes, excluded)
  }
  return { meshes, selectDetail, source, setupInstances }
}
