import { readFileSync } from 'node:fs'

// Skywell has a flat platform at z=0, a 1:3 ramp and a rectangular opening.
// Use its original indexed asset and transforms for all three probes.
export function meshCatch(x, shape = 'sphere', rise = 0) {
  const scene = JSON.parse(readFileSync(new URL('../examples/skywell.json', import.meta.url)))
  const { deck, pip } = scene.parts
  Object.assign(pip, { shape, dimensions: [4, 4, 4], position: [x, 0, 20] })
  scene.name = 'Bridge impact'
  scene.parts = { deck, pip }
  const material = { friction: 0, restitution: 1 }
  scene.physics = {
    backend: 'native',
    gravity: [0, 0, 0],
    dt: 0.02,
    bodies: {
      deck: { ...material, shape: 'box', contactSurface: 'mesh', type: rise ? 'kinematic' : 'fixed' },
      pip: { ...material, shape, type: 'dynamic', velocity: [0, 0, -2000], mass: 1 },
    },
  }
  if (rise) {
    scene.animation = {
      duration: 0.02,
      loop: false,
      tracks: [{
        target: 'parts.deck.position',
        keys: [{ time: 0, value: [0, 0, 4] }, { time: 0.02, value: [0, 0, 4 + rise] }],
      }],
    }
  }
  scene.game = {
    mode: 'sandbox',
    instructions: 'Watch the impact on the bridge.',
    player: 'pip',
    entities: {},
    goal: 1,
    rules: [{
      on: { type: 'contact', entity: 'pip', other: 'deck' },
      actions: [{ type: 'score', amount: 1 }],
    }],
  }
  return scene
}
