import { fixedBatch } from '../physics/rigid-runtime.js'

const statuses = ['playing', 'won', 'lost'] as const
const decisions = ['fired', 'once', 'minScore', 'touching'] as const
const enum Op {
  Begin,
  Gate,
  Spend,
  Award,
  Finish,
  End,
}

// Each session owns its score, action latch and rule bits in the game_v1 buffer.
export function gameState(goal: number) {
  const kernel = fixedBatch('game_v1', 16)
  function send(op: Op, arg: number, minimum = 0, touching = true) {
    const p = kernel.packet
    p[0] = op
    p[1] = arg
    p[2] = minimum
    p[3] = Number(touching)
    if (kernel.run() !== 0) throw Error('Invalid sandbox state transition')
    return kernel.packet[4]
  }
  return {
    begin: (down: boolean) => !!send(Op.Begin, Number(down)),
    gate: (index: number, minimum: number | undefined, touching: boolean) =>
      decisions[send(Op.Gate, index, minimum ?? Number.MIN_SAFE_INTEGER, touching)],
    spend: (index: number) => send(Op.Spend, index),
    award: (amount: number) => send(Op.Award, amount),
    finish(status: 'won' | 'lost') {
      send(Op.Finish, statuses.indexOf(status))
    },
    end() {
      if (!kernel.packet[7]) send(Op.End, goal)
      return statuses[kernel.packet[7]]
    },
    get score() {
      return kernel.packet[5]
    },
  }
}
