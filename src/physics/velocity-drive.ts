import { driveKernel } from './rigid-runtime.js'

let run: ReturnType<typeof driveKernel> | undefined
const packet = new Float64Array(9)
export function velocityDrive(h: number, error: number, damping: number, load: number, cap: number) {
  run ??= driveKernel()
  packet.set([h, error, damping, load, cap])
  if (run(packet) < 0) throw Error('Invalid integrated velocity motor')
  return { leading: packet[5], trailing: packet[6], impulse: packet[7], drift: packet[8] }
}
