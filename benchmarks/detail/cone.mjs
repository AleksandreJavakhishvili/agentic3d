import { readFileSync } from 'node:fs'

export const settings = { width: 320, height: 240 }
const span = 54
export function speaker(y) {
  const scene = JSON.parse(readFileSync(new URL('../../examples/stereo.json', import.meta.url)))
  scene.camera = { eye: [-39, y, 46], target: [-39, -29, 46], span }
  return scene
}

// RGB channel offsets inside the paper annulus, excluding the cap and rim.
export const channels = []
const { width, height } = settings
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const radius = (Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) * span) / height
    if (radius < 10 || radius > 18) continue
    const i = (y * width + x) * 4
    channels.push(i, i + 1, i + 2)
  }
}
