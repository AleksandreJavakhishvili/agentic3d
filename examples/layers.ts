import { catchScene } from './catch.js'
import { sceneSchema } from '../src/schema.js'

// A loose swatch lands on the suspended sheet. No rigid colliders.
export function layersScene() {
  const scene = catchScene()
  const { marble: _, ...parts } = scene.parts!
  return sceneSchema.parse({
    ...scene,
    name: 'Layers',
    materials: { ...scene.materials, linen: { kind: 'matte', color: '#dc6141', roughness: 0.75 } },
    parts: {
      ...parts,
      swatch: { ...parts.net, position: [0, 0, 43], dimensions: [20, 20, 1], material: 'linen' },
    },
    physics: {
      ...scene.physics,
      backend: 'native',
      bodies: {},
      substeps: 3,
      cloth: { ...scene.physics!.cloth, swatch: { mass: 0.008, radius: 0.5, damping: 4 } },
    },
  })
}
