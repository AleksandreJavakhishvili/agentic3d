import { cutGeometry } from './cuts.js'
import { wasmTracer, fractions, rgba } from '../portable/optics.js'

declare const __CORE__: string
const trace = wasmTracer(Uint8Array.from(atob(__CORE__), (c) => c.charCodeAt(0)))
self.onmessage = ({ data: { design, size, ior } }) => {
  try {
    const start = performance.now()
    const pixels = trace(cutGeometry(design), { size, ior })
    self.postMessage({
      size,
      stats: fractions(pixels),
      ms: performance.now() - start,
      data: rgba(pixels),
    })
  } catch (e) {
    self.postMessage({ error: String(e) })
  }
}
