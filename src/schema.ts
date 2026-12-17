import { numericUpdates } from './scene-pointer.js'
import { interchangeSchema } from './interchange.js'
import { groomEdits } from './groom.js'
import { heightEdits } from './heightfield.js'
import { fusionSettings, fusionShape } from './fusion.js'
import { fiberRecipe, fiberPatch } from './fibers.js'
import { subdivisionSchema } from './subdivision.js'
import { droneSchema } from './drone/scenario.js'
import { shapeSchema } from './modeling.js'
import { gameSchema } from './game.js'
import { animationSchema, aperture, focusDistance } from './animation.js'
import { bodyMasses, physicsSchema, solverSettings } from './physics.js'
import { assetSchema, referenceBounds } from './assets.js'
import { z } from 'zod'
import { id } from './id.js'
export { id }
const coordinate = z.number().min(-10000).max(10000)
const vec = z.tuple([coordinate, coordinate, coordinate])
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/)
const camera = z.strictObject({
  eye: vec,
  target: vec,
  span: z.number().min(0.01).max(10000),
  aperture: aperture.optional(),
  focusDistance: focusDistance.nullable().optional(),
})
const light = z.strictObject({
  previewShadow: z
    .strictObject({
      resolution: z.union([z.literal(512), z.literal(1024), z.literal(2048)]).optional(),
      radius: z.number().min(0).max(8).optional(),
      strength: z.number().min(0).max(1).optional(),
    })
    .nullable()
    .optional()
    .describe('Filtered panel-center WebGL shadows. Use null to disable. Up to four panels per scene.'),
  position: vec,
  target: vec.optional(),
  height: z.number().min(0.01).max(1000).optional(),
  roll: coordinate.optional(),
  power: z.number().min(0).max(1e6),
  size: z.number().min(0.01).max(1000),
  color,
})
const material = z.strictObject({
  kind: z.enum(['metal', 'matte', 'glass']),
  color,
  roughness: z.number().min(0).max(1),
  grain: z
    .strictObject({
      scale: z.number().min(0.001).max(10000).describe('Fine grain spacing in world mm'),
      pigment: z.number().min(0).max(1).optional(),
      roughness: z.number().min(0).max(1).optional(),
      bump: z.number().min(0).max(1).optional(),
    })
    .nullable()
    .optional()
    .describe('World-space procedural texture for native still renders. Null clears it.'),
  attenuationDistance: z
    .number()
    .min(0.001)
    .max(1_000_000)
    .optional()
    .describe('Glass attenuation distance in mm'),
  dispersion: z.number().min(0).max(0.2).optional(),
  ior: z.number().min(1).max(5).optional(),
})
const validAttenuation = (m: { kind?: string; attenuationDistance?: number }) =>
  m.attenuationDistance === undefined || m.kind === undefined || m.kind === 'glass'
const attenuationError = {
  path: ['attenuationDistance'],
  message: 'attenuationDistance is only valid for glass',
}
export const torusParameters = z.strictObject({
  radius: z.number().min(1).max(100).default(7),
  tube: z.number().min(0.1).max(20).default(2.5),
})

const size = z.number().min(0.001).max(10000)
const part = z.strictObject({
  shape: z.enum(['box', 'sphere', 'cylinder', 'cone', 'mesh', 'procedural']),
  asset: id.optional(),
  sweepSpans: z
    .tuple([z.int().min(0).max(126), z.int().min(1).max(127)])
    .nullable()
    .optional()
    .describe(
      'Half-open span range on a procedural sweep. Keeps the full sweep transform and shared normals.',
    ),
  parent: id.nullable().optional(),
  material: id,
  position: vec,
  dimensions: z.tuple([size, size, size]),
  rotation: vec.optional().describe('XYZ degrees'),
})
export const rigSchema = z
  .strictObject({
    root: vec,
    joint: vec,
    tip: vec,
    target: vec,
    targetSpace: z.enum(['local', 'world']).optional(),
    tipRotation: vec
      .nullable()
      .optional()
      .describe(
        'XYZ degrees of the bind mesh axes at the tip in targetSpace. Null follows the lower segment.',
      ),
    tipBlend: size
      .nullable()
      .optional()
      .describe(
        'Length in mm for the transition to tipRotation. Defaults to half the projected lower segment.',
      ),
    pole: vec,
    blend: size,
  })
  .describe(
    'Two-bone skin. Points use mesh-local mm. Set targetSpace to world to pin the tip in world mm. Pole stays local. Blend is the half-width around the joint.',
  )
export const armLandmarks = z.strictObject({
  shoulder: vec,
  elbow: vec,
  wrist: vec,
  girth: z.number().positive(),
})
const fusionRecipe = fusionSettings.extend({
  arm: armLandmarks.optional(),
  inputs: z.record(id, part),
  reference: referenceBounds.optional(),
})
const fusionPatch = fusionRecipe
  .extend({
    smooth: fusionShape.smooth.removeDefault(),
    resolution: fusionShape.resolution.removeDefault(),
  })
  .partial()
const prefab = z.strictObject({
  parts: z.record(id, part),
  bodies: physicsSchema.shape.bodies.optional(),
  joints: physicsSchema.shape.joints,
  springs: physicsSchema.shape.springs,
})
const instance = z.strictObject({
  prefab: id,
  position: vec,
  rotation: vec.optional(),
  materials: z.record(id, id).optional().describe('Local part to replacement material'),
})
export const sceneSchema = z.strictObject({
  version: z.literal(1),
  interchange: interchangeSchema
    .optional()
    .describe(
      'Saved GLB defaults shared by audits and exports. Per-call settings override individual fields.',
    ),
  environment: z
    .strictObject({ strength: z.number().min(0).max(20).optional(), yaw: coordinate.optional() })
    .optional(),
  assets: z.record(id, assetSchema).optional(),
  rigs: z.record(id, rigSchema).optional(),
  fusions: z.record(id, fusionRecipe).optional(),
  fibers: z.record(id, fiberRecipe).optional(),
  subdivision: z
    .record(id, subdivisionSchema)
    .optional()
    .describe('Non-destructive Loop subdivision by indexed asset ID'),
  shapes: z.record(id, shapeSchema).optional(),
  drone: droneSchema.optional(),
  physics: physicsSchema.optional(),
  animation: animationSchema.optional(),
  game: gameSchema.optional(),
  name: z.string().trim().min(1).max(80),
  generator: z.enum(['eternity-band', 'torus', 'assembly']),
  parts: z.record(id, part).optional(),
  prefabs: z.record(id, prefab).optional(),
  instances: z.record(id, instance).optional(),
  parameters: z.record(id, z.number()),
  materials: z.record(id, material.refine(validAttenuation, attenuationError)),
  camera,
  lights: z
    .record(id, light)
    .refine(
      (lights) => Object.values(lights).filter((l) => l.previewShadow).length <= 4,
      'Limit of four preview shadow maps exceeded',
    ),
  exposure: z.number().min(-8).max(8),
})
const shapeCopy = z
  .looseObject({ copyAs: id })
  .describe(
    'Copy this procedural part’s original shape to a fresh ID and override fields of the same kind.',
  )
const partPatch = part.partial().extend({ asset: z.union([id, shapeCopy]).optional() })

export const patchSchema = sceneSchema
  .omit({ version: true, generator: true })
  .extend({
    set: numericUpdates,
    fibers: z.record(id, fiberPatch.nullable()),
    rigs: z.record(id, rigSchema.partial().nullable()),
    fusions: z.record(id, fusionPatch.nullable()),
    subdivision: z.record(id, subdivisionSchema.nullable()),
    heightEdits,
    groomEdits,
    capBoundaries: z
      .record(id, z.array(z.int().nonnegative()).min(1).max(64))
      .describe(
        'Close selected convex planar mesh boundaries by one vertex ID per loop. Recompute normals afterwards if desired.',
      ),
    recomputeNormals: z
      .record(id, z.number().min(0).max(180))
      .describe(
        'Mesh asset ID to crease angle in degrees. 0 for flat faces, 180 to smooth across shared edges.',
      ),
    interchange: interchangeSchema.nullable(),
    drone: droneSchema.nullable(),
    physics: physicsSchema.nullable(),
    massesKg: bodyMasses,
    solver: solverSettings.describe(
      'Override backend, substeps, contact timing or velocity motor integration on existing physics. Applied after any full physics replacement.',
    ),
    game: gameSchema.nullable(),
    animation: animationSchema.nullable(),
    parts: z.record(id, partPatch.nullable()),
    prefabs: z.record(id, prefab.nullable()),
    instances: z.record(id, instance.partial().nullable()),
    camera: camera.partial(),
    lights: z.record(id, light.partial()),
    materials: z.record(id, material.partial().refine(validAttenuation, attenuationError)),
  })
  .partial()
