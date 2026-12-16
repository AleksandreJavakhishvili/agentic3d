// Rust supplies the desktop shader, packed buffers and visible draw ranges.
// Only the device, canvas and command submission live in the browser.
async function webGPU(canvas, api, check, message, fallback) {
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error('No hardware adapter')
  const device = await adapter.requestDevice()
  try {
    check(api.prepare_gpu())
    const layout = JSON.parse(message())
    const { width, height } = canvas
    const format = navigator.gpu.getPreferredCanvasFormat()
    const depth = 'depth32float'
    const context = canvas.getContext('webgpu')
    const render = GPUTextureUsage.RENDER_ATTACHMENT
    device.pushErrorScope('validation')
    context.configure({ device, format, alphaMode: 'opaque', usage: render | GPUTextureUsage.COPY_DST })
    const module = device.createShaderModule({ code: layout.shader })
    const pipeline = (shadow) =>
      device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: {
          module,
          entryPoint: shadow ? 'depth' : 'surface',
          buffers: [
            {
              arrayStride: 24,
              attributes: [0, 1].map((i) => ({ shaderLocation: i, offset: i * 12, format: 'float32x3' })),
            },
            {
              arrayStride: 80,
              stepMode: 'instance',
              attributes: [0, 1, 2, 3, 4].map((i) => ({
                shaderLocation: i + 2,
                offset: i * 16,
                format: 'float32x4',
              })),
            },
          ],
        },
        fragment: shadow ? undefined : { module, entryPoint: 'shade', targets: [{ format }] },
        depthStencil: {
          format: depth,
          depthWriteEnabled: true,
          depthCompare: 'less',
          depthBias: shadow ? 2 : 0,
          depthBiasSlopeScale: shadow ? 1.8 : 0,
        },
        multisample: { count: shadow ? 1 : 4 },
      })
    const [light, camera] = await Promise.all([pipeline(true), pipeline(false)])
    const { queue } = device
    const upload = (buffer, [ptr, size]) => queue.writeBuffer(buffer, 0, api.memory.buffer, ptr, size)
    function buffer(data, usage) {
      const result = device.createBuffer({
        size: Math.max(data[1], 4),
        usage: usage | GPUBufferUsage.COPY_DST,
      })
      if (data[1]) upload(result, data)
      return result
    }
    const pitch = width * 4
    const hudBuffer = device.createBuffer({
      size: pitch * (layout.header + layout.footer),
      usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    })
    const bands = [
      [0, layout.header, 0],
      [height - layout.footer, layout.footer, pitch * layout.header],
    ]
    const vertices = buffer(layout.vertices, GPUBufferUsage.VERTEX)
    const indices = buffer(layout.indices, GPUBufferUsage.INDEX)
    const instances = buffer(layout.instances, GPUBufferUsage.VERTEX)
    const uniform = buffer(layout.uniform, GPUBufferUsage.UNIFORM)
    const texture = (format, size = [width, height], sampleCount = 4, usage = render) =>
      device.createTexture({ size, format, sampleCount, usage }).createView()
    const shadow = texture(depth, [layout.shadow, layout.shadow], 1, render | GPUTextureUsage.TEXTURE_BINDING)
    const z = texture(depth),
      color = texture(format)
    const sampler = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' })
    const group = (pipe, resources) =>
      device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: resources.map((resource, binding) => ({ binding, resource })),
      })
    const lights = group(light, [{ buffer: uniform }])
    const surfaces = group(camera, [{ buffer: uniform }, shadow, sampler])
    const error = await device.popErrorScope()
    if (error) throw Error(error.message)
    device.lost.then((info) => fallback(info.message))
    device.onuncapturederror = (e) => fallback(e.error.message)
    return {
      close() {
        device.destroy()
      },
      draw(paused) {
        const count = check(api.gpu_frame()) - 1
        const hud = check(api.gpu_overlay(paused, format === 'bgra8unorm'))
        // Memory growth during a WASM call invalidates earlier typed views.
        const draws = new Uint32Array(api.memory.buffer, layout.draws, 4 * count)
        upload(instances, layout.instances)
        upload(uniform, layout.uniform)
        const target = context.getCurrentTexture()
        const encoder = device.createCommandEncoder()
        function draw(pipe, bindings, view, colorAttachments) {
          const pass = encoder.beginRenderPass({
            colorAttachments,
            depthStencilAttachment: {
              view,
              depthLoadOp: 'clear',
              depthClearValue: 1,
              depthStoreOp: 'store',
            },
          })
          pass.setPipeline(pipe)
          pass.setBindGroup(0, bindings)
          pass.setVertexBuffer(0, vertices)
          pass.setVertexBuffer(1, instances)
          pass.setIndexBuffer(indices, 'uint32')
          for (let i = 0; i < draws.length; i += 4) {
            pass.drawIndexed(draws[i + 1] - draws[i], draws[i + 3] - draws[i + 2], draws[i], 0, draws[i + 2])
          }
          pass.end()
        }
        draw(light, lights, shadow, [])
        draw(camera, surfaces, z, [
          {
            view: color,
            resolveTarget: target.createView(),
            loadOp: 'clear',
            storeOp: 'discard',
            clearValue: [11 / 255, 20 / 255, 34 / 255, 1],
          },
        ])
        for (const [y, rows, offset] of bands) {
          if (hud !== 1)
            queue.writeBuffer(hudBuffer, offset, api.memory.buffer, hud + pitch * y, pitch * rows)
          encoder.copyBufferToTexture(
            { buffer: hudBuffer, offset, bytesPerRow: pitch },
            { texture: target, origin: [0, y] },
            [width, rows],
          )
        }
        queue.submit([encoder.finish()])
      },
    }
  } catch (error) {
    device.destroy()
    throw error
  }
}
