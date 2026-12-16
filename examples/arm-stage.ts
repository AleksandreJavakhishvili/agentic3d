import type { openStudio } from '../src/sdk.js'
export async function armStage(studio: ReturnType<typeof openStudio>, resolution = 80) {
  const start = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Stage',
    scene: {
      version: 1,
      name: 'Elbow study',
      generator: 'assembly',
      parameters: {},
      materials: {
        clay: { kind: 'matte', color: '#b56846', roughness: 0.47 },
        slate: { kind: 'matte', color: '#233140', roughness: 0.8 },
      },
      parts: {
        wall: {
          shape: 'box',
          material: 'slate',
          position: [150, 240, 140],
          dimensions: [2200, 20, 1400],
        },
      },
      camera: { eye: [140, -950, 190], target: [140, 0, 140], span: 580 },
      lights: {
        key: {
          position: [-125, -270, 410],
          target: [100, 0, 140],
          size: 180,
          power: 980000,
          color: '#ffe5ca',
        },
        rim: {
          position: [335, 120, 240],
          target: [100, 0, 140],
          size: 90,
          height: 320,
          power: 940000,
          color: '#b5dcff',
        },
      },
      exposure: 0,
    },
  })
  const arm = await studio.call('character_arm', {
    base: start.revision,
    label: 'Sculpt',
    name: 'arm',
    material: 'clay',
    shoulder: [0, 0, 300],
    elbow: [0, 0, 0],
    wrist: [270, 0, 20],
    resolution,
  })
  return studio.call('bind_arm', {
    base: arm.revision,
    label: 'Bind',
    name: 'arm',
  })
}
