import { child, numericUpdates, pointerParts, readPath } from './scene-pointer.js'
import { generatedGeometry } from './generated-geometry.js'
import { rigMotion } from './characters/skin.js'
import { writeHeights } from './heightfield.js'
import { fusionAsset } from './fusion.js'
import { solidReader } from './solid.js'
import { fiberGeometry } from './fibers.js'
import { capBoundaries } from './boundaries.js'
import { subdivide } from './subdivision.js'
import { localPose } from './pose.js'
import { recomputeNormals } from './mesh.js'
import { expandedParts } from './game/prefabs.js'
import { shapeGeometry, sweepSlice } from './modeling.js'
import { sceneSampler, stageTrack, validateAnimation } from './animation.js'
import { validateGame } from './game.js'
import { validatePhysics, withMasses, withSolver } from './physics.js'
import { assetGeometry } from './assets.js'
import { z } from 'zod'
import { id, sceneSchema, patchSchema, torusParameters } from './schema.js'
import { serialize } from './geometry.js'
import { BoxGeometry, CylinderGeometry, SphereGeometry, ConeGeometry, Matrix4, Vector3 } from 'three'
import { ring, ringParameters } from './ring.js'
import type { Frame, Geometry, Model, Scene } from './types.js'

function torus(params: Record<string, number>): Model {
  const { radius, tube } = torusParameters.parse(params)
  if (tube >= radius) throw Error('Tube must be smaller than radius')
  return generatedGeometry(1, [radius, tube])
}
const generators = {
  assembly: { schema: z.strictObject({}), generate: (): Model => ({ meshes: {}, objects: {} }) },
  'eternity-band': { schema: ringParameters, generate: ring },
  torus: { schema: torusParameters, generate: torus },
}
// Keep review and application in agreement about the smallest independently
// editable unit. Arrays and whole simulation configurations are atomic.
export function patchDepth(key: string) {
  if (['parts', 'instances', 'lights', 'materials', 'fibers', 'fusions', 'rigs'].includes(key)) return 2
  if (
    ['assets', 'subdivision', 'shapes', 'prefabs', 'environment', 'camera', 'parameters'].includes(key)
  )
    return 1
  return 0
}
export function patch(scene: Scene, changes: z.infer<typeof patchSchema>) {
  const next = structuredClone(scene)
  // Merging ordinary patches can attach caller-owned arrays and objects to next.
  const { set, ...ordinary } = changes
  const {
    heightEdits,
    groomEdits,
    capBoundaries: caps,
    recomputeNormals: angles,
    solver,
    massesKg,
    ...fields
  } = set === undefined ? ordinary : structuredClone(ordinary)
  for (const [key, value] of Object.entries(fields)) {
    const depth = patchDepth(key)
    if (depth === 0) {
      if (value === null) Reflect.deleteProperty(next, key)
      else Object.assign(next, { [key]: value })
      continue
    }
    const group = key as keyof typeof fields
    const entries = { ...(next[group] as Record<string, unknown>) }
    for (const [name, item] of Object.entries(value ?? {})) {
      if (item === null) delete entries[name]
      else if (depth === 1) entries[name] = item
      else entries[name] = { ...(entries[name] as object), ...item }
    }
    Object.assign(next, { [key]: entries })
  }
  // Read from the original scene, but reserve names after all ordinary shape writes.
  for (const [name, edit] of Object.entries(fields.parts ?? {})) {
    if (!edit?.asset || typeof edit.asset === 'string') continue
    const { copyAs, ...overrides } = edit.asset
    id.parse(copyAs)
    const part = scene.parts?.[name]
    const source = part?.asset && scene.shapes?.[part.asset]
    if (part?.shape !== 'procedural' || !source || !next.shapes)
      throw Error('Expected an existing procedural part with a named shape: ' + name)
    const target = next.parts![name]
    if (target.shape !== 'procedural') throw Error('Copied part must remain procedural: ' + name)
    if (Object.hasOwn(next.shapes, copyAs)) throw Error('Shape already exists: ' + copyAs)
    if ('kind' in overrides && overrides.kind !== source.kind)
      throw Error('Cannot change shape kind when copying ' + name)
    next.shapes[copyAs] = structuredClone({ ...source, ...overrides })
    target.asset = copyAs
  }
  for (const [name, edits] of Object.entries(groomEdits ?? {})) {
    if (fields.shapes && Object.hasOwn(fields.shapes, name))
      throw Error('Cannot replace and patch the same groom: ' + name)
    const shape = next.shapes?.[name]
    if (shape?.kind !== 'groom') throw Error('Unknown groom ' + name)
    Object.assign(shape, edits)
  }
  for (const [name, blocks] of Object.entries(heightEdits ?? {})) {
    if (fields.shapes && Object.hasOwn(fields.shapes, name))
      throw Error('Cannot replace and patch the same heightfield: ' + name)
    writeHeights(next, name, blocks)
  }
  if (massesKg) next.physics = withMasses(next.physics, massesKg)
  if (solver) next.physics = withSolver(next.physics, solver)
  for (const [name, vertices] of Object.entries(caps ?? {})) {
    if (!next.assets || !Object.hasOwn(next.assets, name)) throw Error('Unknown mesh asset ' + name)
    next.assets[name] = capBoundaries(next.assets[name], vertices)
  }
  for (const [name, angle] of Object.entries(angles ?? {})) {
    if (!next.assets || !Object.hasOwn(next.assets, name)) throw Error('Unknown mesh asset ' + name)
    next.assets[name] = recomputeNormals(next.assets[name], angle)
  }
  if (set !== undefined) {
    for (const [path, value] of Object.entries(numericUpdates.parse(set))) {
      const parts = pointerParts(path)
      const key = parts.pop()!
      const parent = readPath(next, parts)
      if (typeof child(parent, key) !== 'number')
        throw Error('Expected an existing numeric field at ' + path)
      Reflect.set(parent as object, key, value)
    }
  }
  return next
}
const primitives = {
  box: () => new BoxGeometry(),
  sphere: () => new SphereGeometry(0.5, 48, 32),
  cylinder: () => new CylinderGeometry(0.5, 0.5, 1, 64).rotateX(Math.PI / 2),
  cone: () => new ConeGeometry(0.5, 1, 64).rotateX(Math.PI / 2),
}
export function evaluate(input: unknown) {
  const scene = sceneSchema.parse(input)
  const { eye, target } = scene.camera
  if (Math.hypot(...eye.map((v, i) => v - target[i])) < 0.001)
    throw Error('Camera eye and target coincide')
  const generator = generators[scene.generator]
  scene.parameters = generator.schema.parse(scene.parameters)
  const model = generator.generate(scene.parameters)
  const refined = refineAssets(scene)
  const generated = new Map<string, Geometry>()
  if (Object.keys(scene.fusions ?? {}).length > 16) throw Error('Limit of 16 fusion assets exceeded')
  for (const name of Object.keys(scene.fusions ?? {}))
    generated.set(name, compileFusion(scene, name, refined))
  addParts(scene, model, refined, generated)
  if (!Object.keys(model.objects).length) throw Error('Add at least one part to the assembly')
  for (const o of Object.values(model.objects)) {
    if (!Object.hasOwn(scene.materials, o.material)) throw Error('Missing material ' + o.material)
  }
  for (const name of scene.interchange?.namedMeshes ?? [])
    if (!Object.hasOwn(model.objects, name)) throw Error('Missing exported object: ' + name)
  validateLights(scene.lights)
  const frame = { scene, model }
  rigMotion(frame)(frame)
  validatePhysics(frame)
  validateGame(frame)
  validateAnimation(scene)
  return frame
}

function refineAssets(scene: Scene) {
  const refined = new Map<string, Geometry>()
  for (const [name, settings] of Object.entries(scene.subdivision ?? {})) {
    const asset = scene.assets?.[name]
    if (!asset) throw Error('Unknown subdivision asset ' + name)
    refined.set(name, assetGeometry(subdivide(asset, settings)))
  }
  return refined
}

// Source parts live in an isolated namespace. They resolve ordinary shared
// assets, never another generated fusion, so evaluation cannot recurse.
export function compileFusion(scene: Scene, name: string, refined = refineAssets(scene)) {
  const recipe = scene.fusions?.[name]
  if (!recipe) throw Error('Unknown fusion asset ' + name)
  if (scene.assets?.[name]) throw Error('Duplicate mesh asset ' + name)
  const model: Model = { objects: {}, meshes: {} }
  addParts(
    { ...scene, parts: recipe.inputs, prefabs: undefined, instances: undefined, fibers: undefined },
    model,
    refined,
  )
  const mesh = fusionAsset(model, recipe)
  if (recipe.reference) mesh.reference = structuredClone(recipe.reference)
  return mesh
}

function addParts(
  scene: Scene,
  model: Model,
  refined: Map<string, Geometry>,
  generated?: Map<string, Geometry>,
) {
  const readSolid = solidReader(model)
  const procedural = new Map<string, Geometry>()
  placeParts(scene, (name, part, matrix) => {
    if (Object.hasOwn(model.objects, name)) throw Error('Duplicate object ' + name)
    if (part.sweepSpans && part.shape !== 'procedural') throw Error('Expected sweep for ' + name)
    let mesh: string
    const layer = scene.fibers?.[name]
    if (layer) {
      mesh = 'fibers-' + name
      model.meshes[mesh] = fiberGeometry({ scene, model }, layer, readSolid).asset
    } else if (part.shape === 'procedural') {
      const profile = part.asset && scene.shapes?.[part.asset]
      if (!profile) throw Error('Missing procedural definition for ' + name)
      if (profile.kind === 'plate' && profile.size.some((d, i) => d !== part.dimensions[i]))
        throw Error('Plate dimensions must match its size to preserve bore diameters: ' + name)
      mesh = 'procedural-' + part.asset
      const source = procedural.get(mesh) ?? shapeGeometry(profile)
      procedural.set(mesh, source)
      if (part.sweepSpans) {
        if (profile.kind !== 'sweep') throw Error('Expected sweep for ' + name)
        mesh += ':' + part.sweepSpans.join('-')
        model.meshes[mesh] ??= sweepSlice(profile, source, part.sweepSpans)
      } else model.meshes[mesh] = source
    } else if (part.shape === 'mesh') {
      const asset = part.asset && (scene.assets?.[part.asset] ?? generated?.get(part.asset))
      if (!asset) throw Error('Missing mesh asset for ' + name)
      mesh = scene.physics?.cloth?.[name] ? 'cloth-' + name : 'asset-' + part.asset
      model.meshes[mesh] ??= refined.get(part.asset!) ?? assetGeometry(asset)
      if (scene.physics?.cloth?.[name]) {
        const { positions, indices } = model.meshes[mesh]
        model.meshes[mesh] = { positions, indices }
      }
    } else {
      mesh = 'primitive-' + part.shape
      model.meshes[mesh] ??= serialize(primitives[part.shape]())
    }
    model.objects[name] = { mesh, material: part.material, matrix }
  })
}

function placeParts(
  scene: Scene,
  put: (name: string, part: NonNullable<Scene['parts']>[string], matrix: number[]) => void,
) {
  const { parts, roots } = expandedParts(scene)
  // Child positions are local millimetres. Parent dimensions resize its geometry only.
  const poses = new Map<string, Matrix4>(),
    resolving = new Set<string>()
  function pose(name: string): Matrix4 {
    const cached = poses.get(name)
    if (cached) return cached
    if (resolving.has(name)) throw Error('Parent cycle at ' + name)
    resolving.add(name)
    const part = parts[name]
    if (!part) throw Error('Missing parent ' + name)
    const transform = localPose(part)
    const root = roots.get(name)
    if (root) transform.premultiply(localPose(root))
    if (part.parent) transform.premultiply(pose(part.parent))
    resolving.delete(name)
    poses.set(name, transform)
    return transform
  }
  for (const [name, part] of Object.entries(parts)) {
    // Independent parts need no parent traversal or temporary rotation.
    const matrix =
      !part.parent && !part.rotation && !roots.has(name)
        ? new Matrix4().makeScale(...part.dimensions).setPosition(...part.position)
        : pose(name)
            .clone()
            .scale(new Vector3(...part.dimensions))
    put(name, part, matrix.elements)
  }
}
export function validateLights(lights: Scene['lights']) {
  for (const [name, light] of Object.entries(lights)) {
    const target = light.target ?? [0, 0, 0]
    if (light.position.every((v, i) => v === target[i]))
      throw Error('Light and target coincide: ' + name)
  }
}

// Rig tracks affect vertex positions independently of part transforms.
// Rebuild placements with the same parent rules as initial evaluation. Keep
// generated objects that do not have an authored part, including ring stones.
export function frameSampler(rest: Frame) {
  const sample = sceneSampler(rest.scene)
  const tracks = rest.scene.animation?.tracks ?? []
  const anchored = Object.values(rest.scene.rigs ?? {}).some((r) => r.targetSpace === 'world')
  const skin = anchored || tracks.some((t) => t.target.startsWith('rigs.')) ? rigMotion(rest) : undefined
  const moving = tracks.some((t) => !stageTrack(t.target) && !t.target.startsWith('rigs.'))
  return (time: number, placeSimulation?: (frame: Frame) => void): Frame => {
    const scene = sample(time)
    const objects: Model['objects'] = {}
    for (const [name, obj] of Object.entries(rest.model.objects))
      objects[name] = { ...obj, matrix: obj.matrix.slice() }
    const frame = { scene, model: { meshes: rest.model.meshes, objects } }
    if (scene.animation) validateLights(scene.lights)
    if (moving) {
      placeParts(scene, (name, _part, matrix) => {
        objects[name].matrix = matrix
      })
      validatePhysics(frame)
      validateGame(frame)
    }
    placeSimulation?.(frame)
    skin?.(frame)
    return frame
  }
}
export function describeGenerators() {
  return Object.fromEntries(
    Object.entries(generators).map(([k, g]) => [k, z.toJSONSchema(g.schema, { io: 'input' })]),
  )
}
