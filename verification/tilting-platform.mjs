import { readFileSync } from 'node:fs'

export function tiltingPlatform({ mesh = false, roll = false, rise = 0, angle = 20 } = {}) {
  const scene = JSON.parse(readFileSync(new URL('./swing-gate.json', import.meta.url)))
  scene.name = 'Tilting platform'
  scene.parts.gate.position = [0, 0, 1]
  scene.parts.gate.dimensions = [40, 40, 2]
  scene.parts.pip.position = roll ? [0, 10, 8] : [-10, 0, 8]
  scene.animation.tracks[0].keys[1].value = roll ? [angle, 0, 0] : [0, angle, 0]
  if (rise)
    scene.animation.tracks.push({
      target: 'parts.gate.position',
      keys: [
        { time: 0, value: [0, 0, 1] },
        { time: scene.physics.dt, value: [0, 0, 1 + rise] },
      ],
    })
  if (mesh) scene.physics.bodies.gate.contactSurface = 'mesh'
  return scene
}

// The uphill rim of the cylinder is 12 mm from the pivot. Project the
// deck's 1 mm half-thickness onto Z, then add the walker's 4 mm half-height.
export function landingHeight(angle, rise) {
  const radians = (angle * Math.PI) / 180
  return 1 + rise + 1 / Math.cos(radians) + 12 * Math.tan(radians) + 4
}
