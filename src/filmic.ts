// Beyond this point the shoulder is effectively white. Bound the input before
// multiplying channels so even an overflowing exposure has a defined result.
function radiance(x: number) {
  return x > 0 ? Math.min(x, 1e10) : 0
}

/** Already exposed linear RGB to display-linear RGB. Encode sRGB afterwards. */
export function filmic(r: number, g: number, b: number): [number, number, number] {
  r = radiance(r)
  g = radiance(g)
  b = radiance(b)
  const peak = Math.max(r, g, b)
  if (peak === 0) return [0, 0, 0]

  // A nonzero slope at black keeps dim bounce light visible. Map 18% gray
  // after the renderer's 0.73 exposure scale to ~0.17, then ease toward white.
  const signal = peak * (peak + 0.09)
  const white = signal / (signal + 0.235 * peak + 0.111)

  // Compress channel differences together to keep the hue angle in RGB.
  // The common component softens pastels under studio light. Luminance
  // delays the fade to white for saturated colors, especially deep blues.
  const common = Math.min(r, g, b)
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const chroma = white / (1 + 0.85 * common + 0.1 * peak * luminance)
  return [
    white - chroma * ((peak - r) / peak),
    white - chroma * ((peak - g) / peak),
    white - chroma * ((peak - b) / peak),
  ]
}
