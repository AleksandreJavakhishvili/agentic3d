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
  const scene = attachVehicleArt(track, source, {
    chassis: 'kart',
    wheels: [wheel(56), wheel(31), wheel(130), wheel(105)],
    exclude: ['part179'], // studio floor
    materialPrefix: 'auto_',
    scale: 6 / 13,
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
  scene.name = 'Solara • Canal Sprint'
  scene.game.follow = { axes: 'xy', offset: [0, 0, 0], deadZone: [0, 0, 0], halfLife: 0.045 }
  scene.camera = { ...scene.camera, eye: [-20, -121, 69], target: [-50, -68, 2], span: 72 }
  return scene
}
