import { brushScene } from './brush.js'
import { sceneSchema } from '../src/schema.js'

// Two opposing pads pass one another. A shared collision group lets the
// coarse and fine bristles deflect one another across moving frames.
export function pairedBrush(backend: 'native' | 'rapier' = 'native') {
  const base = brushScene(backend)
  const pad = { shape: 'box', dimensions: [20, 11, 1], material: 'rim' }
  const pile = {
    ...base.fibers!.pile,
    count: 96,
    dynamics: { frequencyHz: 12, damping: 15, collisionGroup: 'brushes' },
  }
  function track(name: string, z: number, direction: number) {
    return {
      target: 'parts.' + name + '.position',
      keys: [0, 0.5, 1].map((time) => ({ time, value: [direction * (time === 0.5 ? 13 : -13), 0, z] })),
    }
  }
  return sceneSchema.parse({
    ...base,
    name: 'Opposing brushes',
    materials: { ...base.materials, blue: { kind: 'matte', color: '#217cb3', roughness: 0.45 } },
    parts: {
      lower: { ...pad, position: [-13, 0, 0] },
      upper: { ...pad, position: [13, 0, 15], rotation: [180, 0, 0] },
    },
    fibers: {
      coarse: { ...pile, source: 'lower', material: 'blue', radius: 0.45 },
      fine: { ...pile, source: 'upper', radius: 0.24, seed: 4 },
    },
    physics: {
      ...base.physics,
      gravity: [0, 0, 0],
      bodies: { lower: { type: 'kinematic', shape: 'box' }, upper: { type: 'kinematic', shape: 'box' } },
    },
    animation: { duration: 1, tracks: [track('lower', 0, 1), track('upper', 15, -1)] },
    camera: { eye: [28, -100, 25], target: [0, 0, 7.5], span: 34 },
  })
}

// Isolate the reaction on each coasting pad. Gravity and rigid contacts
// are disabled so the fiber layer accounts for all of its momentum change.
export function coastingBrush(backend: 'native' | 'rapier', strandNodeMassKg?: number) {
  const scene = pairedBrush(backend)
  delete scene.animation
  scene.parts!.upper.position = [13, 0, 13]
  scene.fibers!.coarse.dynamics!.ccd = true
  scene.fibers!.coarse.dynamics!.relativeMass = 3
  const pad = (vx: number) => ({
    type: 'dynamic',
    shape: 'box',
    mass: 0.01,
    velocity: [vx, 0, 0],
    collidesWith: [],
  })

  return sceneSchema.parse({
    ...scene,
    physics: { ...scene.physics, strandNodeMassKg, bodies: { lower: pad(80), upper: pad(-80) } },
  })
}
