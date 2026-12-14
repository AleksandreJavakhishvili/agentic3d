import { seededRandom } from '../random.js'
const parkWidth = 64
const parkHeight = 40

const vertex = `#version 300 es
layout(location=0) in vec2 position;
uniform vec2 wind, resolution;
uniform float dt;
out vec2 nextPosition;
flat out vec2 direction;
flat out float speed, diameter;

const vec2 park = vec2(${parkWidth}.0, ${parkHeight}.0);
void main() {
  // Crosswise shear keeps the field divergence-free and periodic at the seams.
  vec2 phase = position / park * 6.2831853;
  vec2 velocity = wind + length(wind) * .24 * sin(phase.yx * vec2(2., 3.));
  nextPosition = mod(position + velocity * dt, park);
  gl_Position = vec4(nextPosition / park * 2. - 1., 0., 1.);

  vec2 pixels = velocity * resolution / park;
  speed = length(velocity);
  direction = speed > 0. ? normalize(pixels) : vec2(1., 0.);
  diameter = clamp(3. + .065 * length(pixels), 3., 20.);
  gl_PointSize = diameter;
}`

const fragment = `#version 300 es
precision highp float;
flat in vec2 direction;
flat in float speed, diameter;
out vec4 color;
void main() {
  // Point coordinates start at the top left. Fade towards the trailing end.
  vec2 p = (gl_PointCoord - .5) * vec2(1., -1.);
  float along = dot(p, direction);
  float across = dot(p, vec2(-direction.y, direction.x));
  float radius = length(vec2(2. * along, across * diameter / 1.45));
  float alpha = (1. - smoothstep(.3, 1., radius)) * (.7 + along);
  vec3 tint = mix(vec3(.18,.48,1.), vec3(.18,1.,.86), smoothstep(0.,5.,speed));
  tint = mix(tint, vec3(1.,.76,.24), smoothstep(5.,12.,speed));
  color = vec4(tint, alpha);
}`

/**
 * Owns a dedicated WebGL2 canvas. Each step advances by dt seconds and draws
 * using the first two wind components (m/s, +X right, +Y up). The caller sizes
 * the drawing buffer. read() synchronously copies packed x,y pairs in metres
 * from a periodic 64 × 40 m park with its origin at the lower left.
 */
export function createParticles(canvas: HTMLCanvasElement, count: number, seed: number) {
  if (!Number.isSafeInteger(count) || count <= 0) throw RangeError('Expected a positive particle count')
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false })
  if (!gl) throw Error('Wind tracers require WebGL2')

  const program = gl.createProgram()
  const buffers = [gl.createBuffer(), gl.createBuffer()]
  const arrays = [gl.createVertexArray(), gl.createVertexArray()]
  let current = 0
  let disposed = false

  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const array of arrays) gl.deleteVertexArray(array)
    for (const buffer of buffers) gl.deleteBuffer(buffer)
    gl.deleteProgram(program)
  }

  try {
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)
      if (!shader) throw Error('Cannot allocate wind tracer shader')
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader)!)
    }
    gl.transformFeedbackVaryings(program, ['nextPosition'], gl.INTERLEAVED_ATTRIBS)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!)

    const random = seededRandom(seed)
    const positions = new Float32Array(2 * count)
    for (let i = 0; i < positions.length; i++) {
      positions[i] = (Math.floor(random() * 2 ** 24) / 2 ** 24) * (i % 2 ? parkHeight : parkWidth)
    }
    for (const [i, buffer] of buffers.entries()) {
      gl.bindVertexArray(arrays[i])
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      if (i === 0) gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_COPY)
      else gl.bufferData(gl.ARRAY_BUFFER, positions.byteLength, gl.DYNAMIC_COPY)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    }
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
  } catch (error) {
    dispose()
    throw error
  }

  const flow = gl.getUniformLocation(program, 'wind')
  const seconds = gl.getUniformLocation(program, 'dt')
  const resolution = gl.getUniformLocation(program, 'resolution')
  return {
    step(wind: number[], dt: number) {
      if (disposed) throw Error('Wind tracers disposed')
      if (!Number.isFinite(wind[0]) || !Number.isFinite(wind[1]) || !Number.isFinite(dt) || dt < 0)
        throw RangeError('Expected finite XY wind and a nonnegative time step')
      const { drawingBufferWidth: width, drawingBufferHeight: height } = gl
      gl.viewport(0, 0, width, height)
      gl.clearColor(0.018, 0.042, 0.105, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
      gl.useProgram(program)
      gl.uniform2f(flow, wind[0], wind[1])
      gl.uniform1f(seconds, dt)
      gl.uniform2f(resolution, width, height)

      // Rasterize the new positions while capturing them for the next frame.
      gl.bindVertexArray(arrays[current])
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffers[1 - current])
      gl.beginTransformFeedback(gl.POINTS)
      gl.drawArrays(gl.POINTS, 0, count)
      gl.endTransformFeedback()
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null)
      gl.bindVertexArray(null)
      gl.useProgram(null)
      current = 1 - current
    },
    read() {
      if (disposed) throw Error('Wind tracers disposed')
      const result = new Float32Array(count * 2)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[current])
      gl.getBufferSubData(gl.ARRAY_BUFFER, 0, result)
      gl.bindBuffer(gl.ARRAY_BUFFER, null)
      return result
    },
    dispose,
  }
}
