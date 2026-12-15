import R from '@dimforge/rapier3d-compat'
export const dt = 1 / 120
export const lanes = [-8, 0, 8]
export type Axle = { x: number; y: number; radius: number; steer: boolean }
export function range(wheels: Axle[], lane: number) {
  const world = new R.World({ x: 0, y: 0, z: -9.81 })
  world.timestep = dt
  world.maxCcdSubsteps = 4
  world.numSolverIterations = 10
  const targets: { collider: R.Collider; size: number[]; kind: string }[] = []
  function box(x: number, y: number, z: number, w: number, l: number, h: number, kind = '', kg = 0) {
    const body = world.createRigidBody(
      (kg ? R.RigidBodyDesc.dynamic() : R.RigidBodyDesc.fixed())
        .setTranslation(x, y, z)
        .setCcdEnabled(kg > 0),
    )
    const shape = R.ColliderDesc.cuboid(w / 2, l / 2, h / 2)
      .setFriction(0.6)
      .setRestitution(0.08)
    if (kg) shape.setMass(kg)
    const collider = world.createCollider(shape, body)
    if (kind) targets.push({ collider, size: [w, l, h], kind })
  }
  box(0, 45, -0.25, 32, 136, 0.5)
  for (const x of [-13.2, 13.2]) box(x, 45, 0.55, 0.4, 140, 1.1)
  for (const y of [-13, 111]) box(0, y, 1, 26, 1, 2, 'wall')
  box(-8, 72, 0.94, 5, 1.4, 1.88, 'wall')
  for (let i = -3; i <= 3; i++)
    for (let k = 0; k < 5; k++) box(i * 0.81, 72, 0.25 + k * 0.502, 0.8, 0.76, 0.5, 'brick', 75)
  box(8.47, 72, 1.4, 0.55, 0.55, 2.8, 'post')
  const car = world.createRigidBody(
    R.RigidBodyDesc.dynamic()
      .setTranslation(lanes[lane], 0, 0.63)
      .setCcdEnabled(true)
      .setLinearDamping(0.03)
      .setAngularDamping(0.45),
  )
  const nose = world.createCollider(
    R.ColliderDesc.cuboid(0.92, 2.22, 0.32).setMass(1380).setFriction(0.48).setRestitution(0.1),
    car,
  )
  world.createCollider(
    R.ColliderDesc.cuboid(0.64, 0.85, 0.16).setTranslation(0, -0.38, 0.48).setMass(40),
    car,
  )
  const motor = world.createVehicleController(car)
  motor.indexUpAxis = 2
  motor.setIndexForwardAxis = 1
  wheels.forEach(({ x, y, radius }, i) => {
    motor.addWheel({ x, y, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 1, y: 0, z: 0 }, 0.32, radius)
    motor.setWheelSuspensionStiffness(i, 55)
    motor.setWheelSuspensionCompression(i, 4)
    motor.setWheelSuspensionRelaxation(i, 5)
    motor.setWheelMaxSuspensionTravel(i, 0.16)
    motor.setWheelFrictionSlip(i, 2)
  })
  let steering = 0
  function step(gas: number, turn: number, brake: boolean) {
    steering += (turn * 0.28 - steering) * 0.09
    wheels.forEach((w, i) => {
      motor.setWheelSteering(i, w.steer ? steering : 0)
      motor.setWheelEngineForce(i, brake ? 0 : gas * 3200)
      motor.setWheelBrake(i, brake ? 100 : 0)
    })
    motor.updateVehicle(dt, undefined, undefined, (c) => c.parent()?.handle !== car.handle)
    const before = car.linvel()
    world.step()
    let impulse = 0,
      hitX = 0,
      hitY = 0,
      post = false
    world.contactPairsWith(nose, (other) => {
      const target = targets.find((t) => t.collider.handle === other.handle)
      if (!target) return
      world.contactPair(nose, other, (m, flip) => {
        for (let i = 0; i < m.numContacts(); i++) {
          const pt = flip ? m.localContactPoint2(i) : m.localContactPoint1(i)
          if (!pt || pt.y < 1.1) continue
          const j = m.contactImpulse(i)
          if (j > 0 && target.kind === 'post') post = true
          impulse += j
          hitX += pt.x * j
          hitY += pt.y * j
        }
      })
    })
    return {
      impulse,
      post,
      x: impulse ? hitX / impulse : 0,
      y: impulse ? hitY / impulse : 0,
      speed: Math.hypot(before.x, before.y),
    }
  }
  return { world, motor, car, nose, targets, step }
}
