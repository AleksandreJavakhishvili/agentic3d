import { strandSolidFields, validateStrandSolid } from '../physics/strand-query.js'
import { walkPushFields, validateWalkPush } from '../physics/walk-push.js'
import { supportFields, validateSupport } from '../physics/support.js'
import { beamQuery, beamResolver } from './beam.js'
import { validateBeamTarget, type TransitWatch } from '../physics/ray-transit.js'
import { raySchema, type RayHit } from '../physics/rays.js'
import { castsSchema, type ShapeHit } from '../physics/shape-casts.js'
import { crossingFields, validateCrossing } from '../physics/joint-crossing.js'
import { impactBounds, validImpactBounds } from '../physics/impact-log.js'
import { validateMotorTarget } from '../physics/joints.js'
import { impulseFields, forceDuration } from '../physics/push.js'
import { collisionLayers, layerList } from '../physics/layers.js'
import { followSchema } from './follow.js'
import { validateBodyTracks } from '../animated-pose.js'
import { expandedParts, expandedPhysics } from './prefabs.js'
import { z } from 'zod'
import type { Frame } from '../types.js'

import { id as name } from '../id.js'
const match = {
  expect: z.enum(['hit', 'clear']),
  target: name.optional().describe('Require this body to be the nearest hit.'),
}
const probe = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ray'), query: raySchema, ...match }),
    z.strictObject({
      kind: z.literal('cast'),
      query: castsSchema.element.refine(
        (q) => q.verify === undefined,
        'Use trace_game casts for verification',
      ),
      ...match,
    }),
  ])
  .refine((p) => !p.target || p.expect === 'hit', 'A probe target requires a hit')
export type ProbeResult = { status: 'disabled' | 'clear' } | { status: 'hit'; hit: RayHit | ShapeHit }

const component = z.strictObject({
  sensor: z
    .strictObject({ radius: z.number().positive().max(10000), watch: name.optional() })
    .optional(),
  controller: z
    .strictObject({
      speed: z.number().positive().max(10000),
      response: z.number().positive().max(60).default(10),
    })
    .optional(),
})
const action = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('motor'), joint: name, target: z.number() }),
  z.strictObject({ type: z.literal('score'), amount: z.int().min(-10000).max(10000) }),
  z.strictObject({ type: z.literal('collisions'), target: name, collidesWith: layerList.optional() }),
  z.strictObject({ type: z.literal('enable'), target: name, value: z.boolean() }),
  z.strictObject({ type: z.literal('reset'), target: name }),
  z.strictObject({
    type: z.literal('impulse'),
    ...impulseFields,
  }),
  forceDuration.extend({ type: z.literal('force') }),
  z.strictObject({ type: z.literal('finish'), status: z.enum(['won', 'lost']) }),
])
const trigger = z.discriminatedUnion('type', [
  z
    .strictObject({
      type: z.literal('rayTransit'),
      query: beamQuery,
      target: name
        .optional()
        .describe('Only consider entries by this rigid body, including its compound members.'),
    })
    .describe(
      'First entry into a finite beam during the physics tick, including crossings between samples.',
    ),
  z
    .strictObject({ type: z.literal('strandSolid'), ...strandSolidFields })
    .describe('Match solid contact with a dynamic fiber layer at most once per tick.'),
  z.strictObject({ type: z.literal('walkPush'), ...walkPushFields }),
  z.strictObject({ type: z.literal('support'), ...supportFields }),
  z.strictObject({ type: z.literal('joint'), ...crossingFields }),
  z.strictObject({ type: z.literal('enter'), entity: name, other: name.optional() }),
  z.strictObject({ type: z.literal('exit'), entity: name, other: name.optional() }),
  z.strictObject({ type: z.literal('contact'), entity: name, other: name }),
  z
    .strictObject({ type: z.literal('impact'), entity: name, other: name, ...impactBounds })
    .refine(validImpactBounds, 'Impact minimum exceeds maximum')
    .describe(
      'Rigid contact response within inclusive speed and impulse bounds. Checks each response and triggers at most once per tick.',
    ),
  z.strictObject({ type: z.literal('action') }),
  z.strictObject({ type: z.literal('timer'), ticks: z.int().min(1).max(1e7) }),
])
export const instancing = z
  .boolean()
  .optional()
  .describe('Batch repeated meshes with matching materials into GPU instance draws')
export const detailPixels = z
  .number()
  .positive()
  .max(8)
  .optional()
  .describe('Maximum projected mesh displacement in drawing-buffer pixels for adaptive visual detail')
export const sandboxSchema = z.strictObject({
  detailPixels,
  instancing,
  mode: z.literal('sandbox'),
  lighting: z.enum(['default', 'studio']).optional(),
  player: name,
  follow: followSchema.optional(),
  invisibleMeshes: z
    .array(name)
    .optional()
    .describe('Hide only these meshes, preserving children and simulation.'),
  instructions: z.string().trim().min(1).max(180),
  goal: z.int().positive().max(1e6),
  entities: z.record(name, component),
  rules: z
    .array(
      z.strictObject({
        on: trigger,
        once: z.boolean().default(false),
        probe: probe
          .optional()
          .describe(
            'Test the nearest rigid surface or swept volume just before applying the rule actions.',
          ),
        touching: z.tuple([name, name]).optional(),
        minScore: z.int().optional(),
        actions: z.array(action).min(1).max(32),
      }),
    )
    .max(256),
})
export const ruleDecision = z.enum(['fired', 'once', 'minScore', 'touching', 'probe'])
export const eventType = z.enum([
  'enter',
  'exit',
  'action',
  'contact',
  'timer',
  'score',
  'reset',
  'impulse',
  'force',
  'motor',
  'collisions',
  'enabled',
  'disabled',
  'won',
  'lost',
])
export type GameEvent = { type: z.infer<typeof eventType>; entity: string; other?: string; tick: number }

export function validateSandbox(frame: Frame) {
  const { game } = frame.scene
  const physics = expandedPhysics(frame.scene)
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  if (!physics) throw Error('Sandbox requires physics')
  const layout = expandedParts(frame.scene)
  validateBodyTracks(frame.scene, physics, layout)
  const bodies = physics.bodies
  const colliders = { ...bodies, ...physics.cloth }
  const groups = collisionLayers(colliders)
  function check(id: string, role: 'object' | 'body' | 'dynamic' = 'object') {
    if (!Object.hasOwn(frame.model.objects, id)) throw Error('Unknown entity ' + id)
    if (role !== 'object' && !Object.hasOwn(role === 'dynamic' ? bodies : colliders, id))
      throw Error('Missing body ' + id)
    if (role === 'body' && bodies[id]?.sensor) throw Error('Use enter or exit for sensor ' + id)
    if (role === 'dynamic' && bodies[id].type !== 'dynamic') throw Error('Expected dynamic body ' + id)
  }
  const mobile = (name: string) => {
    const body = bodies[name]
    if (body?.type !== 'kinematic' || !body.walk) check(name, 'dynamic')
  }
  mobile(game.player)
  for (const id of game.invisibleMeshes ?? []) check(id)
  if (game.follow?.entity) check(game.follow.entity)
  for (const [id, c] of Object.entries(game.entities)) {
    check(id, c.controller ? 'dynamic' : 'object')
    const actor = bodies[id]
    if (c.controller && actor?.type === 'dynamic' && actor.vehicle)
      throw Error('Choose vehicle or impulse controller for ' + id)
    if (c.sensor && bodies[id]?.sensor) throw Error('Choose one sensor type for ' + id)
    if (c.sensor) mobile(c.sensor.watch ?? game.player)
  }
  const layers = new Set(Object.values(bodies).map((body) => body.layer ?? 'default'))
  const beams = new Map<number, TransitWatch>()
  let resolve: ReturnType<typeof beamResolver> | undefined
  for (const [index, { on, actions, touching, probe }] of game.rules.entries()) {
    if (on.type === 'rayTransit') {
      const query =
        'part' in on.query ? (resolve ??= beamResolver(frame, physics, layout))(on.query) : on.query
      const watch = { query, target: on.target }
      validateBeamTarget(watch, (id) => Object.hasOwn(bodies, id))
      beams.set(index, watch)
    }
    for (const condition of [probe, beams.get(index)]) {
      if (!condition) continue
      const { from, exclude = [], layers: requested = [] } = condition.query
      for (const id of [from, condition.target, ...exclude])
        if (id !== undefined && !Object.hasOwn(bodies, id)) throw Error('Unknown probe body ' + id)
      for (const layer of requested)
        if (!layers.has(layer)) throw Error('Unknown collision layer ' + layer)
    }
    if (on.type === 'strandSolid') validateStrandSolid(frame, on)
    if (on.type === 'walkPush') validateWalkPush(bodies, on)
    if (on.type === 'support') validateSupport(frame, bodies, on)
    if (on.type === 'joint') validateCrossing(on, physics.joints)
    if (touching) {
      check(touching[0], 'body')
      check(touching[1], 'body')
      if (touching[0] === touching[1]) throw Error('Contact needs distinct bodies')
    }
    if (on.type === 'contact' || on.type === 'impact') {
      check(on.entity, 'body')
      check(on.other, 'body')
      if (on.entity === on.other) throw Error('Contact needs distinct bodies')
      if (on.type === 'impact') {
        if (!Object.hasOwn(bodies, on.entity) || !Object.hasOwn(bodies, on.other))
          throw Error('Impact rules require rigid bodies')
        if (bodies[on.entity].type !== 'dynamic' && bodies[on.other].type !== 'dynamic')
          throw Error('Impact rules require a dynamic body')
      }
    }
    if (on.type === 'enter' || on.type === 'exit') {
      if (bodies[on.entity]?.sensor) {
        if (on.other !== undefined && (!Object.hasOwn(bodies, on.other) || bodies[on.other].sensor))
          throw Error('Expected nonsensor rigid body ' + on.other)
      } else {
        const sensor = game.entities[on.entity]?.sensor
        if (!sensor) throw Error('Missing sensor ' + on.entity)
        if (on.other !== undefined && on.other !== (sensor.watch ?? game.player))
          throw Error('Unexpected watched actor ' + on.other)
      }
    }
    for (const a of actions) {
      if (a.type === 'motor') validateMotorTarget(physics.joints?.[a.joint], a.target)
      if (a.type === 'reset') mobile(a.target)
      if (a.type === 'impulse' || a.type === 'force') check(a.target, 'dynamic')
      if (a.type === 'collisions') {
        if (!bodies[a.target]?.sensor) check(a.target, 'body')
        groups(colliders[a.target], a.collidesWith)
      }
      if (a.type === 'enable') {
        check(a.target)
        if (physics.cloth?.[a.target])
          throw Error('Use collisions to change cloth contact participation')
      }
    }
  }
  return { game, bodies, springs: physics.springs, layout, beams }
}
export type RuleDecision = z.infer<typeof ruleDecision>
