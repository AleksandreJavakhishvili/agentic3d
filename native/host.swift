import Foundation
import Metal

struct HostError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

struct Scene {
    let vertices, normals, materials, lights, settings: MTLBuffer
    let adaptive: Bool
    let sampleFlags: UInt32
    let triangles, width, height, samples, lightCount, imageBytes: Int

    init(device: MTLDevice, data: Data) throws {
        let headerBytes = 6 * 4
        guard data.count >= headerBytes else { throw HostError("Truncated scene header") }
        let header = data.withUnsafeBytes { bytes in
            (0..<6).map { Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: $0 * 4, as: UInt32.self))) }
        }
        triangles = header[0]
        let materialCount = header[1]
        lightCount = header[2]
        width = header[3]
        height = header[4]
        adaptive = header[5] & 0x80000000 != 0
        sampleFlags = UInt32(header[5])
        samples = header[5] & 0xfff
        guard triangles > 0, materialCount > 0, width > 0, height > 0, samples > 0 else {
            throw HostError("Triangle count, material count, dimensions and samples must be positive")
        }
        guard width <= device.maxBufferLength / 16 / height else {
            throw HostError("Image exceeds the Metal buffer limit")
        }
        imageBytes = width * height * 16
        let vertexBytes = triangles * 3 * 16
        let materialBytes = materialCount * (header[5] & 0x20000000 != 0 ? 48 : 32)
        let cameraBytes = header[5] & 0x10000000 != 0 ? 80 : 64
        let expected = headerBytes + cameraBytes + vertexBytes * 2 + materialBytes + lightCount * 64
        guard data.count == expected else {
            throw HostError("Expected \(expected) scene bytes, got \(data.count)")
        }

        var offset = headerBytes
        func readBuffer(_ length: Int) throws -> MTLBuffer {
            guard length <= device.maxBufferLength,
                  let buffer = device.makeBuffer(length: length == 0 ? 64 : length, options: .storageModeShared)
            else { throw HostError("Cannot allocate \(length) scene bytes") }
            if length == 0 {
                memset(buffer.contents(), 0, buffer.length)
            } else {
                data.copyBytes(to: buffer.contents().assumingMemoryBound(to: UInt8.self),
                               from: offset..<(offset + length))
                offset += length
            }
            return buffer
        }

        settings = try readBuffer(cameraBytes)
        vertices = try readBuffer(vertexBytes)
        let points = vertices.contents().assumingMemoryBound(to: SIMD4<Float>.self)
        for index in 0..<(triangles * 3) {
            let v = points[index]
            guard v.x.isFinite, v.y.isFinite, v.z.isFinite,
                  v.w >= 0, Double(v.w) < Double(materialCount), v.w.rounded() == v.w else {
                throw HostError("Invalid position or material ID at vertex \(index)")
            }
        }
        normals = try readBuffer(vertexBytes)
        materials = try readBuffer(materialBytes)
        lights = try readBuffer(lightCount * 64)
    }
}

func submit(_ queue: MTLCommandQueue, encode: (MTLCommandBuffer) throws -> Void) throws {
    try autoreleasepool {
        guard let command = queue.makeCommandBuffer() else { throw HostError("Cannot create command buffer") }
        try encode(command)
        command.commit()
        command.waitUntilCompleted()
        guard command.status == .completed else {
            throw command.error ?? HostError("Metal command failed")
        }
    }
}

func buildGeometry(_ scene: Scene, queue: MTLCommandQueue) throws -> MTLAccelerationStructure {
    let geometry = MTLAccelerationStructureTriangleGeometryDescriptor()
    geometry.vertexBuffer = scene.vertices
    geometry.vertexFormat = .float3
    geometry.vertexStride = 16
    geometry.triangleCount = scene.triangles
    let descriptor = MTLPrimitiveAccelerationStructureDescriptor()
    descriptor.geometryDescriptors = [geometry]
    let device = queue.device
    let sizes = device.accelerationStructureSizes(descriptor: descriptor)
    guard let structure = device.makeAccelerationStructure(size: sizes.accelerationStructureSize),
          let scratch = device.makeBuffer(length: max(1, sizes.buildScratchBufferSize), options: .storageModePrivate)
    else { throw HostError("Cannot allocate acceleration structure or scratch buffer") }
    try submit(queue) { command in
        guard let encoder = command.makeAccelerationStructureCommandEncoder() else {
            throw HostError("Cannot create acceleration structure encoder")
        }
        encoder.build(accelerationStructure: structure, descriptor: descriptor,
                      scratchBuffer: scratch, scratchBufferOffset: 0)
        encoder.endEncoding()
    }
    return structure
}

func render(_ scene: Scene, structure: MTLAccelerationStructure, pipeline: MTLComputePipelineState,
            queue: MTLCommandQueue) throws -> MTLBuffer {
    guard let output = queue.device.makeBuffer(length: scene.imageBytes, options: .storageModeShared)
    else { throw HostError("Cannot allocate output image") }
    memset(output.contents(), 0, scene.imageBytes)
    let statsLength = scene.adaptive ? scene.imageBytes : 16
    guard let stats = queue.device.makeBuffer(length: statsLength, options: .storageModeShared)
    else { throw HostError("Cannot allocate adaptive sampling statistics") }
    memset(stats.contents(), 0, statsLength)
    var dimensions = SIMD4<UInt32>(UInt32(scene.width), UInt32(scene.height),
                                   scene.sampleFlags, UInt32(scene.lightCount))
    let grid = MTLSize(width: scene.width, height: scene.height, depth: 1)
    let group = MTLSize(width: 8, height: 8, depth: 1)
    for start in stride(from: 0, to: scene.samples, by: 8) {
        var batch = SIMD2<UInt32>(UInt32(start), UInt32(min(8, scene.samples - start)))
        try submit(queue) { command in
            guard let encoder = command.makeComputeCommandEncoder() else {
                throw HostError("Cannot create compute encoder")
            }
            encoder.setComputePipelineState(pipeline)
            encoder.setAccelerationStructure(structure, bufferIndex: 0)
            encoder.setBuffer(scene.vertices, offset: 0, index: 1)
            encoder.setBuffer(scene.normals, offset: 0, index: 2)
            encoder.setBuffer(scene.materials, offset: 0, index: 3)
            encoder.setBuffer(scene.lights, offset: 0, index: 4)
            encoder.setBuffer(scene.settings, offset: 0, index: 5)
            encoder.setBytes(&dimensions, length: 16, index: 6)
            encoder.setBuffer(output, offset: 0, index: 7)
            encoder.setBytes(&batch, length: 8, index: 8)
            encoder.setBuffer(stats, offset: 0, index: 9)
            encoder.dispatchThreads(grid, threadsPerThreadgroup: group)
            encoder.endEncoding()
        }
    }
    return output
}

func run() throws {
    let args = CommandLine.arguments
    guard args.count == 4 else { throw HostError("Usage: \(args[0]) shaderPath inputPath outputPath") }
    let start = ProcessInfo.processInfo.systemUptime
    guard let device = MTLCreateSystemDefaultDevice(), device.supportsRaytracing,
          let queue = device.makeCommandQueue() else { throw HostError("Metal ray tracing unavailable") }
    let scene = try Scene(device: device, data: Data(contentsOf: URL(fileURLWithPath: args[2]), options: .mappedIfSafe))
    let shader = URL(fileURLWithPath: args[1])
    var source = try String(contentsOf: shader, encoding: .utf8)
    for name in ["sampling.h", "surface.h"] {
        let header = shader.deletingLastPathComponent().appendingPathComponent(name)
        let shared = try String(contentsOf: header, encoding: .utf8)
        source = source.replacingOccurrences(of: "#include \"\(name)\"", with: shared)
    }
    let compileStart = ProcessInfo.processInfo.systemUptime
    let library = try device.makeLibrary(source: source, options: nil)
    guard let trace = library.makeFunction(name: "trace") else { throw HostError("Missing kernel 'trace'") }
    let pipeline = try device.makeComputePipelineState(function: trace)
    let buildStart = ProcessInfo.processInfo.systemUptime
    let structure = try buildGeometry(scene, queue: queue)
    let renderStart = ProcessInfo.processInfo.systemUptime
    let image = try render(scene, structure: structure, pipeline: pipeline, queue: queue)
    let renderEnd = ProcessInfo.processInfo.systemUptime
    try withExtendedLifetime(image) {
        let pixels = Data(bytesNoCopy: image.contents(), count: scene.imageBytes, deallocator: .none)
        try pixels.write(to: URL(fileURLWithPath: args[3]), options: .atomic)
    }
    let report: [String: Any] = [
        "device": device.name,
        "compileMs": (buildStart - compileStart) * 1000,
        "buildMs": (renderStart - buildStart) * 1000,
        "renderMs": (renderEnd - renderStart) * 1000,
        "totalMs": (ProcessInfo.processInfo.systemUptime - start) * 1000
    ]
    print(String(decoding: try JSONSerialization.data(withJSONObject: report), as: UTF8.self))
}

do {
    try run()
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
