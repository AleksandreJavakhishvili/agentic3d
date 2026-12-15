// Decode each finite binary64 value without a decimal round trip. A shared
// power of two handles very small components, including subnormals.
export function scaledIntegers(values: number[]) {
  const view = new DataView(new ArrayBuffer(8))
  const terms = values.map((x) => {
    if (!Number.isFinite(x)) throw Error('Nonfinite contact observation')
    view.setFloat64(0, x)
    const bits = view.getBigUint64(0)
    return binaryTerm(bits)
  })
  const shift = Math.max(64, ...terms.map((t) => -t.power))
  const ints = terms.map((t) => t.integer << BigInt(shift + t.power))
  return { ints, shift }
}

export function binaryTerm(bits: bigint) {
  const exponent = Number((bits >> 52n) & 2047n)
  const fraction = bits & ((1n << 52n) - 1n)
  const significand = exponent ? (1n << 52n) + fraction : fraction
  return {
    integer: bits >> 63n !== 0n ? -significand : significand,
    power: significand === 0n ? 0 : Math.max(1, exponent) - 1075,
  }
}

// Floor of log2(n/d) for positive integers, including ratios below one.
export function ratioPower(n: bigint, d: bigint) {
  let power = n.toString(2).length - d.toString(2).length
  if (n << BigInt(Math.max(0, -power)) < d << BigInt(Math.max(0, power))) power--
  return power
}

// Round a positive rational up on the binary64 grid. Limit the smallest
// unit to the subnormal spacing and keep at most 53 significant bits.
export function ratioCeil(n: bigint, d: bigint) {
  const step = Math.max(-1074, ratioPower(n, d) - 52)
  const numerator = n << BigInt(Math.max(0, -step))
  const denominator = d << BigInt(Math.max(0, step))
  return Number((numerator + denominator - 1n) / denominator) * 2 ** step
}
