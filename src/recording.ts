export const maxTicks = 72_000
export const totalTicks = (inputs: readonly { ticks: number }[]) =>
  inputs.reduce((n, input) => n + input.ticks, 0)

export function alignedTick(seconds: number, dt: number) {
  const tick = Math.round(seconds / dt)
  if (!Number.isSafeInteger(tick) || Math.abs(seconds / dt - tick) > 1e-8)
    throw Error('Samples must align with the physics timestep')
  return tick
}

export function downloadJSON(filename: string, data: unknown) {
  const link = document.createElement('a')
  link.download = filename
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}
