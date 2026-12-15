import track from './canal-sprint.json' with { type: 'json' }
import source from '../benchmarks/coupe/agentic3d/scene.json' with { type: 'json' }
import { attachVehicleArt } from '../src/vehicle-art.js'

// Each tire in this assembly is followed by 23 rim, spoke and hub parts.
function wheel(first: number) {
  return {
    root: 'part' + first,
    members: Array.from({ length: 23 }, (_, i) => 'part' + (first + i + 1)),
  }
}

export function solara() {
  const scale = 6 / 13
  const scene = attachVehicleArt(track, source, {
    chassis: 'kart',
    wheels: [wheel(56), wheel(31), wheel(130), wheel(105)],
    exclude: ['part179'], // studio floor
    materialPrefix: 'auto_',
    scale,
    yawDeg: -90,
    restLength: 2.55,
    groundZ: 0,
    replaceChildren: true,
    hideChassis: true,
    bodyLift: { sagMargin: 0.14 },
  })
  if (!scene.game || !('mode' in scene.game) || scene.game.mode !== 'sandbox')
    throw Error('Expected a drivable course')
  scene.parts!.kart.dimensions = [6.5, 16, 2.2]
  scene.parts!.kart.material = 'rubber'
  // Tail trim in the same authoring units as the coupe. The shell has a
  // rotated local frame, so mount siblings at its computed ride height.
  const parts = scene.parts!
  scene.materials.auto_tail = { ...scene.materials.auto_lamp, color: '#e01519' }
  function trim(
    id: string,
    material: string,
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
    round = false,
  ) {
    parts[id] = {
      parent: 'kart',
      shape: round ? 'cylinder' : 'box',
      material: 'auto_' + material,
      position: [x * scale, -y * scale, parts.part1.position[2] + (z - 5.1) * scale],
      dimensions: round ? [w * scale, w * scale, d * scale] : [w * scale, d * scale, h * scale],
      rotation: round ? [90, 0, 0] : [0, 0, 0],
    }
  }
  trim('tailPanel', 'ink', 0, 21.99, 6, 17.75, 0.24, 2.26)
  trim('tailBumper', 'alloy', 0, 22.07, 4.32, 18, 0.52, 0.39)
  trim('tailLip', 'ink', 0, 21.55, 3.67, 17.3, 1.44, 0.65)
  trim('tailPlate', 'lamp', 0, 22.15, 5.86, 3.82, 0.1, 1.42)
  trim('tailDeck', 'copper', 0, 21.52, 8.53, 17.7, 0.86, 0.24)
  for (const sign of [-1, 1]) {
    const side = sign === 1 ? 'R' : 'L'
    for (let j = 0; j < 3; j++) {
      trim('tailLens' + side + j, 'tail', sign * (4.41 + 1.54 * j), 22.16, 6, 1.36, 0.21, 1.42)
      trim('tailBar' + side + j, 'amber', sign * (4.41 + 1.54 * j), 22.28, 6.39, 1.15, 0.04, 0.14)
    }
    trim('tailPipe' + side, 'alloy', sign * 6.42, 21.7, 3.17, 1.01, 1.8, 1, true)
    trim('tailOutlet' + side, 'ink', sign * 6.42, 22.62, 3.17, 0.79, 0.05, 1, true)
  }
  scene.name = 'Solara • Canal Sprint'
  scene.game.follow = { axes: 'xy', offset: [0, 0, 0], deadZone: [0, 0, 0], halfLife: 0.045 }
  scene.camera = { ...scene.camera, eye: [-20, -121, 69], target: [-50, -68, 2], span: 72 }
  return scene
}
