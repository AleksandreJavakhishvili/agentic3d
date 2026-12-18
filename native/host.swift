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
        samples = header[5] & 0x7ff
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
    if #available(macOS 13, *) { geometry.vertexFormat = .float3 }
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
            queue: MTLCommandQueue, guidesEnabled: Bool, edges: Bool) throws -> (MTLBuffer, MTLBuffer) {
    guard let output = queue.device.makeBuffer(length: scene.imageBytes, options: .storageModeShared)
    else { throw HostError("Cannot allocate output image") }
    memset(output.contents(), 0, scene.imageBytes)
    let guideStride = 6 * MemoryLayout<Float>.stride
    let pixels = scene.width * scene.height
    guard !guidesEnabled || pixels <= queue.device.maxBufferLength / guideStride else {
        throw HostError("Guides exceed the Metal buffer limit")
    }
    var guideFlag: UInt32 = guidesEnabled ? (edges ? 2 : 1) : 0
    let guideLength = guidesEnabled ? pixels * guideStride : guideStride
    guard let guides = queue.device.makeBuffer(length: guideLength, options: .storageModeShared)
    else { throw HostError("Cannot allocate guides") }
    memset(guides.contents(), 0, guideLength)
    let statsLength = scene.adaptive || guidesEnabled ? scene.imageBytes : 16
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
            encoder.setBytes(&guideFlag, length: 4, index: 10)
            encoder.setBuffer(guides, offset: 0, index: 11)
            encoder.dispatchThreads(grid, threadsPerThreadgroup: group)
            encoder.endEncoding()
        }
    }
    return (output, guides)
}

// Retain only owned Metal resources. The scene Data may point at a Rust
// packet that is immediately overwritten for the next material variant.
private final class TraceCache {
    static let shared = TraceCache()
    private let lock = NSLock()
    private var compiled: (source: String, pipeline: MTLComputePipelineState)?
    private var geometry: (vertices: MTLBuffer, structure: MTLAccelerationStructure)?

    func pipeline(_ source: String, device: MTLDevice) throws -> MTLComputePipelineState {
        lock.lock()
        defer { lock.unlock() }
        if let compiled, compiled.pipeline.device.registryID == device.registryID,
           compiled.source.utf8.elementsEqual(source.utf8) {
            return compiled.pipeline
        }
        let library = try device.makeLibrary(source: source, options: nil)
        guard let trace = library.makeFunction(name: "trace") else { throw HostError("Missing kernel 'trace'") }
        let pipeline = try device.makeComputePipelineState(function: trace)
        compiled = (source, pipeline)
        return pipeline
    }

    func structure(_ scene: Scene, queue: MTLCommandQueue) throws -> (MTLAccelerationStructure, Bool) {
        lock.lock()
        defer { lock.unlock() }
        let vertices = scene.vertices
        if let geometry, geometry.vertices.device.registryID == queue.device.registryID,
           geometry.vertices.length == vertices.length,
           memcmp(geometry.vertices.contents(), vertices.contents(), vertices.length) == 0 {
            return (geometry.structure, true)
        }
        geometry = nil
        let structure = try buildGeometry(scene, queue: queue)
        if vertices.length + structure.size <= 64 * 1024 * 1024 {
            geometry = (vertices, structure)
        }
        return (structure, false)
    }
}

func traceFrame(data: Data, source: String, pixels: UInt? = nil, guidesEnabled: Bool = false, edges: Bool = false)
    throws -> (image: MTLBuffer, guides: MTLBuffer, imageBytes: Int, report: [String: Any]) {
    guard let device = MTLCreateSystemDefaultDevice(), device.supportsRaytracing,
          let queue = device.makeCommandQueue() else { throw HostError("Metal ray tracing unavailable") }
    let scene = try Scene(device: device, data: data)
    if let pixels, pixels != UInt(scene.width * scene.height) {
        throw HostError("Output pixel count does not match scene dimensions")
    }
    let compileStart = ProcessInfo.processInfo.systemUptime
    let pipeline = try TraceCache.shared.pipeline(source, device: device)
    let buildStart = ProcessInfo.processInfo.systemUptime
    let (structure, reused) = try TraceCache.shared.structure(scene, queue: queue)
    let renderStart = ProcessInfo.processInfo.systemUptime
    let (image, guides) = try render(scene, structure: structure, pipeline: pipeline,
                                     queue: queue, guidesEnabled: guidesEnabled, edges: edges)
    let renderEnd = ProcessInfo.processInfo.systemUptime
    let report: [String: Any] = [
        "device": device.name,
        "reusedGeometry": reused,
        "compileMs": (buildStart - compileStart) * 1000,
        "buildMs": (renderStart - buildStart) * 1000,
        "renderMs": (renderEnd - renderStart) * 1000,
    ]
    return (image, guides, scene.imageBytes, report)
}

#if METAL_BRIDGE
@_cdecl("agentic_trace_metal")
public func agenticTraceMetal(
    _ data: UnsafePointer<UInt32>?, _ words: UInt,
    _ shader: UnsafePointer<UInt8>?, _ shaderLen: UInt,
    _ out: UnsafeMutablePointer<Float>?, _ pixels: UInt,
    _ guides: UnsafeMutablePointer<Float>?, _ edges: Bool,
    _ errorBuffer: UnsafeMutablePointer<UInt8>?, _ capacity: UInt
) -> Int32 {
    autoreleasepool {
        if capacity > 0 { errorBuffer?[0] = 0 }
        do {
            guard let data, let shader, let out, words <= UInt(Int.max / 4),
                  shaderLen <= UInt(Int.max) else { throw HostError("Invalid Metal input or output") }
            let bytes = UnsafeBufferPointer(start: shader, count: Int(shaderLen))
            guard let source = String(bytes: bytes, encoding: .utf8) else {
                throw HostError("Shader source is not valid UTF-8")
            }
            // The caller owns the scene memory for this synchronous call.
            let scene = Data(bytesNoCopy: UnsafeMutableRawPointer(mutating: data),
                             count: Int(words) * 4, deallocator: .none)
            let frame = try traceFrame(data: scene, source: source, pixels: pixels,
                                       guidesEnabled: guides != nil, edges: edges)
            withExtendedLifetime(frame) {
                memcpy(out, frame.image.contents(), Int(pixels) * 16)
                if let guides { memcpy(guides, frame.guides.contents(), Int(pixels) * 24) }
            }
            return frame.report["reusedGeometry"] as? Bool == true ? 2 : 1
        } catch {
            if let errorBuffer, capacity > 0 {
                let message = String(describing: error).utf8.prefix(Int(clamping: capacity - 1))
                for (index, byte) in message.enumerated() { errorBuffer[index] = byte }
                errorBuffer[message.count] = 0
            }
            return 0
        }
    }
}
#else
func run() throws {
    let args = CommandLine.arguments
    guard args.count == 4 else { throw HostError("Usage: \(args[0]) shaderPath inputPath outputPath") }
    let start = ProcessInfo.processInfo.systemUptime
    let data = try Data(contentsOf: URL(fileURLWithPath: args[2]), options: .mappedIfSafe)
    let shader = URL(fileURLWithPath: args[1])
    var source = try String(contentsOf: shader, encoding: .utf8)
    for name in ["sampling.h", "surface.h"] {
        let header = shader.deletingLastPathComponent().appendingPathComponent(name)
        let shared = try String(contentsOf: header, encoding: .utf8)
        source = source.replacingOccurrences(of: "#include \"\(name)\"", with: shared)
    }
    let (image, _, imageBytes, timings) = try traceFrame(data: data, source: source)
    try withExtendedLifetime(image) {
        let pixels = Data(bytesNoCopy: image.contents(), count: imageBytes, deallocator: .none)
        try pixels.write(to: URL(fileURLWithPath: args[3]), options: .atomic)
    }
    var report = timings
    report["totalMs"] = (ProcessInfo.processInfo.systemUptime - start) * 1000
    print(String(decoding: try JSONSerialization.data(withJSONObject: report), as: UTF8.self))
}

let _: Void = {
    do {
        try run()
    } catch {
        FileHandle.standardError.write(Data("\(error)\n".utf8))
        exit(1)
    }
}()
#endif
