import { readFileSync } from 'node:fs'

export function turningBridge(position) {
  const scene = JSON.parse(readFileSync(new URL('../examples/skywell.json', import.meta.url)))
  scene.name = 'Turning bridge'
  scene.parts.pip.position = position
  scene.physics.bodies.deck.type = 'kinematic'
  scene.animation = {
    duration: 1,
    loop: false,
    tracks: [{
      target: 'parts.deck.rotation',
      keys: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 0, 90] }],
    }],
  }
  return scene
}
