import { comparedRange, prepareRange, compareActions, maxTickShift } from './action-comparison.js'
import { ballisticSchema, watchBallistic } from '../physics/ballistic.js'
import { totalTicks } from '../recording.js'
import { z } from 'zod'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { angle } from '../physics/rotation-sweep.js'
import {
  physicsEngineSchema,
  solverSettings,
  withSolver,
  motionReferences,
  referenceShape,
} from '../physics.js'
import type { Frame } from '../types.js'
import { inputSchema, inputTicks } from './inputs.js'
import { SignalLog, maxSignalShift, equalSignal, type Signal } from './signals.js'
import { createSession } from './session.js'

export const gameComparison = z.strictObject({
  inputs: inputSchema,
  actionRange: comparedRange.extend({ maxTickShift }).optional(),
  maxSignalShift,
  ...referenceShape,
  ballistic: ballisticSchema.optional(),
  against: solverSettings.describe('Override the second session only. Use {} to check repeatability.'),
  watch: z
    .array(z.string().min(1))
    .min(1)
    .max(16)
    .optional()
    .describe('Object transforms to compare every tick. Defaults to the player.'),
  positionMm: z
    .number()
    .nonnegative()
    .default(0.001)
    .describe('Report translation differences strictly above this distance.'),
  orientationRad: z
    .number()
    .nonnegative()
    .default(0.0001)
    .describe('Report angular differences strictly above this angle.'),
})

export const solverChoices = z.strictObject({
  backends: z
    .array(physicsEngineSchema)
    .max(2)
    .optional()
    .describe('Also require success on these backends at every requested resolution.'),
  substeps: z
    .array(solverSettings.shape.substeps.unwrap())
    .max(8)
    .optional()
    .describe('Additional physics resolutions to check alongside the authored one.'),
})

export function solverGrid(
  physics: NonNullable<Frame['scene']['physics']>,
  options: z.input<typeof solverChoices>,
) {
  const levels = [...new Set([physics.substeps ?? 1, ...(options.substeps ?? [])])]
  const engines = [...new Set([physics.backend, ...(options.backends ?? [])])]
  return engines.flatMap((backend) => levels.map((substeps) => ({ backend, substeps })))
}

export function gameVariant(frame: Frame, overrides: z.input<typeof solverSettings>) {
  const physics = withSolver(frame.scene.physics, overrides)
  return {
    backend: physics.backend,
    substeps: physics.substeps ?? 1,
    frame: { ...frame, scene: { ...frame.scene, physics } },
  }
}

async function observe(
  frame: Frame,
  log: SignalLog | undefined,
  options: z.output<typeof gameComparison>,
) {
  const reference = motionReferences(frame, options)
  const signals: Signal[] = []
  const session = await createSession(frame, {
    onLoadCommand: reference?.onLoadCommand,
    onMotorTarget: reference?.onMotorTarget,
    onJointMotion: reference?.onJointMotion,
    event(e) {
      log?.record(e.tick, e)
      signals.push(e)
    },
    rule(tick, rule, decision) {
      const signal = { rule, decision }
      log?.record(tick, signal)
      signals.push(signal)
    },
  })
  return { session, signals, reference }
}

function pose() {
  const matrix = new Matrix4(),
    position = new Vector3(),
    rotation = new Quaternion(),
    scale = new Vector3()
  return {
    position,
    rotation,
    read(values: number[]) {
      matrix.fromArray(values).decompose(position, rotation, scale)
      rotation.normalize()
    },
  }
}

function compare(
  left: Awaited<ReturnType<typeof observe>>,
  right: Awaited<ReturnType<typeof observe>>,
  names: string[],
  options: z.output<typeof gameComparison>,
  frame: Frame,
) {
  const ballistic = options.ballistic && {
    original: watchBallistic(frame, left.session, options.ballistic),
    against: watchBallistic(frame, right.session, options.ballistic),
  }
  const a = pose(),
    b = pose(),
    relative = new Quaternion()
  const peaks = names.map((name) => ({
    name,
    positionMm: { value: 0, tick: 0 },
    orientationRad: { value: 0, tick: 0 },
  }))
  let firstSignal: null | {
    tick: number
    index: number
    original: Signal | null
    against: Signal | null
  } = null
  type PoseMismatch = {
    tick: number
    name: string
    positionMm: number
    orientationRad: number
    originalVisible: boolean
    againstVisible: boolean
  }
  let firstPose: PoseMismatch | null = null
  let firstOutcome: null | {
    tick: number
    original: ReturnType<typeof left.session.outcome>
    against: ReturnType<typeof right.session.outcome>
  } = null
  let comparedTicks = 0
  function sample(tick: number) {
    let mismatch: PoseMismatch | null = null
    const hiddenA = left.session.hiddenObjects(),
      hiddenB = right.session.hiddenObjects()
    for (const peak of peaks) {
      const { name } = peak
      a.read(left.session.objectMatrix(name))
      b.read(right.session.objectMatrix(name))
      const positionMm = a.position.distanceTo(b.position)
      relative.copy(a.rotation).conjugate().multiply(b.rotation)
      const orientationRad = a.rotation.equals(b.rotation) ? 0 : angle(relative)
      if (!Number.isFinite(positionMm + orientationRad))
        throw Error('Invalid transform for ' + name + ' at tick ' + tick)
      if (positionMm > peak.positionMm.value) peak.positionMm = { value: positionMm, tick }
      if (orientationRad > peak.orientationRad.value)
        peak.orientationRad = { value: orientationRad, tick }
      const originalVisible = !hiddenA.includes(name),
        againstVisible = !hiddenB.includes(name)
      if (
        positionMm > options.positionMm ||
        orientationRad > options.orientationRad ||
        originalVisible !== againstVisible
      )
        mismatch ??= { tick, name, positionMm, orientationRad, originalVisible, againstVisible }
    }
    return mismatch
  }
  firstPose = sample(0)
  for (const input of inputTicks(options.inputs)) {
    left.signals.length = right.signals.length = 0
    left.session.step(input)
    right.session.step(input)
    const original = left.session.outcome(),
      against = right.session.outcome()
    const tick = Math.max(original.ticks, against.ticks)
    if (original.ticks === against.ticks) {
      if (ballistic && tick > comparedTicks) {
        ballistic.original.inspect(tick)
        ballistic.against.inspect(tick)
      }
      comparedTicks = tick
      const mismatch = sample(tick)
      firstPose ??= mismatch
    }
    if (!firstSignal) {
      for (let index = 0; index < Math.max(left.signals.length, right.signals.length); index++) {
        const l = left.signals[index] ?? null,
          r = right.signals[index] ?? null
        if (!equalSignal(l, r)) {
          firstSignal = { tick, index, original: l, against: r }
          break
        }
      }
    }
    if (
      original.status !== against.status ||
      original.score !== against.score ||
      original.ticks !== against.ticks
    )
      firstOutcome ??= { tick, original, against }
    if (left.session.finished && right.session.finished) break
  }
  return {
    comparedTicks,
    ...(ballistic && {
      ballistic: { original: ballistic.original.report(), against: ballistic.against.report() },
    }),
    peaks,
    firstSignal,
    firstPose,
    firstOutcome,
    matched: !firstPose && !firstSignal && !firstOutcome,
  }
}

export async function compareGame(frame: Frame, request: z.input<typeof gameComparison>) {
  const options = gameComparison.parse(request)
  const game = frame.scene.game
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const names = [...new Set(options.watch ?? [game.player])]
  for (const name of names)
    if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown entity ' + name)
  const { frame: base, ...original } = gameVariant(frame, {})
  const { frame: variant, ...against } = gameVariant(frame, options.against)
  const range = options.actionRange && prepareRange(options.inputs, options.actionRange)
  if (range && 2 * totalTicks(options.inputs) * (1 + range.starts.length) > 240000)
    throw Error('Action comparison exceeds 240000 replay ticks')
  const actionComparison =
    range &&
    (await compareActions(base, variant, range, {
      maxSignalShift: options.maxSignalShift,
      maxTickShift: options.actionRange?.maxTickShift,
    }))
  const logs =
    options.maxSignalShift === undefined
      ? undefined
      : { left: new SignalLog(), right: new SignalLog(), tolerance: options.maxSignalShift }
  const left = await observe(base, logs?.left, options)
  try {
    const right = await observe(variant, logs?.right, options)
    try {
      const result = compare(left, right, names, options, base)
      return {
        ...result,
        ...(actionComparison && {
          actionComparison,
          matched: result.matched && actionComparison.matched,
        }),
        ...(logs && { signalComparison: logs.left.compare(logs.right, logs.tolerance) }),
        ...(left.reference?.slider &&
          right.reference?.slider && {
            freeSlider: {
              original: left.reference.slider.report(),
              against: right.reference.slider.report(),
            },
          }),
        ...(left.reference?.hinge &&
          right.reference?.hinge && {
            freeHinge: {
              original: left.reference.hinge.report(),
              against: right.reference.hinge.report(),
            },
          }),
        original: { ...original, ...left.session.outcome() },
        against: { ...against, ...right.session.outcome() },
      }
    } finally {
      right.session.free()
    }
  } finally {
    left.session.free()
  }
}
