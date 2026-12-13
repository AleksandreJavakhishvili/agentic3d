import type { z } from 'zod'
import type { sceneSchema } from './schema.js'
export type Scene = z.infer<typeof sceneSchema>
export type Material = Scene['materials'][string]
export type Geometry = { positions: number[]; indices: number[]; normals?: number[] }
export type Instance = { mesh: string; material: string; matrix: number[] } // column-major world matrix
export type Model = { meshes: Record<string, Geometry>; objects: Record<string, Instance> }
export type Frame = { scene: Scene; model: Model } // Z up, millimetres, #rrggbb sRGB, exposure in stops
