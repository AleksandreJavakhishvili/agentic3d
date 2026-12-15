// Treat the three fixed spheres as one free rigid body. All four radii
// are 1 mm. The strike acts at x = 5 mm and positive Y is tangential.
export function impactReference(
  linkMass: number,
  ballMass: number,
  restitution: number,
  friction: number,
  sideSpeed: number,
) {
  const xs = [-3, 2, 4],
    masses = [1, linkMass, 1]
  const mass = 2 + linkMass
  const center = (1 + 2 * linkMass) / mass
  const inertia = xs.reduce((sum, x, i) => sum + masses[i] * (0.4 + (x - center) ** 2), 0)
  const arm = 5 - center
  const normal = ((1 + restitution) * 120) / (1 / mass + 1 / ballMass)
  const inverse = 1 / mass + arm ** 2 / inertia + 3.5 / ballMass
  const tangent = Math.sign(sideSpeed) * Math.min(Math.abs(sideSpeed) / inverse, friction * normal)
  const spin = (tangent * arm) / inertia
  return [
    ...xs.map((x) => ({ vx: -normal / mass, vy: tangent / mass + spin * (x - center), spin })),
    {
      vx: normal / ballMass - 120,
      vy: sideSpeed - tangent / ballMass,
      spin: tangent / (0.4 * ballMass),
    },
  ]
}
