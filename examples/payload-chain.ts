import guided from './guided-payload.json' with { type: 'json' }

export function payloadChain(count: number, reverse = false) {
  if (!Number.isInteger(count) || count < 1 || count > 128) throw Error('Expected 1 to 128 payloads')
  const { parts, physics, camera, lights } = structuredClone(guided)
  const extra = 4 * (count - 1)
  for (const part of [parts.rail, parts.left, parts.right, parts.channel]) {
    part.dimensions[0] += extra
    part.position[0] += extra / 2
  }
  physics.joints.shuttle.anchorA[0] -= extra / 2
  camera.target[0] += extra / 2
  camera.eye[0] += extra / 2
  camera.span *= 1 + extra / 48
  for (const light of Object.values(lights)) {
    light.position[0] += extra / 2
    light.size *= 1 + extra / 96
  }
  const names = Array.from({ length: count }, (_, i) => 'payload' + i)
  const bodies: Record<string, unknown> = { rail: physics.bodies.rail, car: physics.bodies.car }
  const joints: Record<string, unknown> = { shuttle: physics.joints.shuttle }
  const objects: Record<string, unknown> = {
    rail: parts.rail,
    car: parts.car,
    left: parts.left,
    right: parts.right,
    channel: parts.channel,
    stripe: parts.stripe,
  }
  for (const [i, name] of names.entries()) {
    const position = [-8 + 4 * i, 0, 3.5]
    objects[name] = { ...parts.cargo, position }
    bodies[name] = physics.bodies.cargo
    joints['guide' + i] = {
      ...physics.joints.guide,
      b: name,
      anchorA: [position[0] - extra / 2, 0, 4.5],
    }
  }
  const order = (o: Record<string, unknown>) =>
    reverse ? Object.fromEntries(Object.entries(o).reverse()) : o
  const scene = {
    ...guided,
    name: 'Payload Chain',
    camera,
    lights,
    parts: order(objects),
    physics: {
      ...physics,
      bodies: order(bodies),
      joints: order(joints),
      forces: [{ target: 'car', start: 3, end: 6, newtons: [-0.6, 0, 0] }],
    },
  }
  return { scene, names: ['car', ...names] }
}
