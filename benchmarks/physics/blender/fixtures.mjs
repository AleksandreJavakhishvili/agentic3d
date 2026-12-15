const gravity = 9810,
  radius = 100,
  height = 1000
export function fixture(name, hz) {
  const angle = name === 'roll' ? 10 : 0
  const sin = Math.sin((angle * Math.PI) / 180),
    cos = Math.cos((angle * Math.PI) / 180)
  const drop = name === 'fall' || name === 'bounce' ? height : 0
  const parts = {
    ball: {
      shape: 'sphere',
      dimensions: [2 * radius, 2 * radius, 2 * radius],
      position: [radius * sin, 0, radius * cos + drop],
      material: 'brass',
    },
  }
  if (name !== 'fall')
    parts.floor = {
      shape: 'box',
      dimensions: [6000, 2000, 200],
      position: [-100 * sin, 0, -100 * cos],
      rotation: [0, angle, 0],
      material: 'slate',
    }
  return {
    name,
    hz,
    gravity,
    parts,
    mass: 1,
    friction: angle ? 1 : 0,
    restitution: name === 'bounce' ? 1 : 0,
  }
}

// One second is shorter than the second impact (3 * sqrt(2h/g)).
export function ideal(name, t) {
  if (name === 'rest') return [0, radius]
  if (name === 'roll') {
    const a = Math.PI / 18,
      sin = Math.sin(a),
      cos = Math.cos(a)
    const s = (5 / 14) * gravity * sin * t * t
    return [radius * sin + s * cos, radius * cos - s * sin]
  }
  const time =
    name === 'bounce' && t > Math.sqrt((2 * height) / gravity)
      ? t - 2 * Math.sqrt((2 * height) / gravity)
      : t
  return [0, radius + height - 0.5 * gravity * time * time]
}

export function measure({ name, hz }, samples) {
  if (samples.length !== hz + 1) throw Error('Wrong frame count')
  let peak = 0,
    sum = 0
  for (const [i, point] of samples.entries()) {
    if (point.length !== 2 || !point.every(Number.isFinite)) throw Error('Bad position')
    const [x, z] = ideal(name, i / hz)
    const distance = Math.hypot(point[0] - x, point[1] - z)
    if (!i && distance > 0.001) throw Error('Initial position mismatch')
    peak = Math.max(peak, distance)
    sum += distance * distance
  }
  if (
    name !== 'rest' &&
    Math.hypot(samples[0][0] - samples.at(-1)[0], samples[0][1] - samples.at(-1)[1]) < 1
  )
    throw Error('Frozen trajectory')
  return { peakMm: peak, rmsMm: Math.sqrt(sum / samples.length) }
}
