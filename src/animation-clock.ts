import { z } from 'zod'

export const timeWindow = z
  .strictObject({
    start: z.number().nonnegative(),
    end: z.number().positive(),
  })
  .refine((w) => w.start < w.end, 'Time window must have positive width')

export const timingSchema = z.strictObject({
  sourceDuration: z.number().positive().max(3600),
  delays: z
    .array(timeWindow.safeExtend({ extra: z.number().positive() }))
    .min(1)
    .max(8),
})
type Timing = z.infer<typeof timingSchema>
type Clock = { duration: number; timing?: Timing; loop?: boolean }
type Delay = Timing['delays'][number]

// Integrating a nonnegative speed adjustment keeps event order strict.
// The first two derivatives of the added delay vanish at both joins.
export function delayTime(t: number, { start, end, extra }: Delay) {
  if (t <= start) return t
  if (t >= end) return t + extra
  const x = (t - start) / (end - start)
  const u = Math.min(x, 1 - x)
  const s = u * u * u * (10 + u * (6 * u - 15))
  return t + extra * (x <= 0.5 ? s : 1 - s)
}

export function playbackTime(clock: Clock, authored: number) {
  return clock.timing?.delays.reduce(delayTime, authored) ?? authored
}

export function clipTime({ duration, loop }: Clock, seconds: number) {
  const t = loop ? seconds % duration : Math.max(0, Math.min(seconds, duration))
  return t < 0 ? t + duration : t
}

// Invert the complete clock once per pose. Keep the last source instant
// at or before the query so step keys fire on their playback boundary.
export function sourceTime(clock: Clock, seconds: number) {
  if (!clock.timing) return seconds
  let lo = 0,
    hi = clock.timing.sourceDuration
  if (seconds >= clock.duration) return hi
  if (seconds <= clock.timing.delays[0].start && clock.timing.delays.length === 1) return seconds
  hi = Math.min(hi, seconds)
  if (playbackTime(clock, hi) === seconds) return hi
  for (let i = 0; i < 64; i++) {
    const mid = lo + (hi - lo) / 2
    if (mid === lo || mid === hi) break
    if (playbackTime(clock, mid) <= seconds) lo = mid
    else hi = mid
  }
  return lo
}
