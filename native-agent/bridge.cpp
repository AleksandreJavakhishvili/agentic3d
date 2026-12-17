// Same CPU kernel and frame decoder as the standalone renderer. The bridge
// reads host-endian words and returns linear RGB sums with per-pixel counts.
#define AGENTIC3D_NO_MAIN
#include "../native/cpu.cpp"
#include <cstring>
#include <cstdio>
#include <utility>

namespace {
struct Packet {
    const U* data;
    size_t remaining;

    void words(void* dst, size_t count) {
        if (count > remaining) throw std::runtime_error("incomplete scene");
        std::memcpy(dst, data, sizeof(U) * count);
        data += count;
        remaining -= count;
    }
    F4 vec() { F4 value; words(&value, 4); return value; }
};
}

// count covers all variants, each occupying one contiguous frame in both outputs.
extern "C" unsigned trace_cpu(const U* data, size_t words, float* out, size_t count, size_t variants,
                              float* guides, size_t stride, bool diffuseVariance, bool splitGlass, char* error, size_t capacity) noexcept {
    try {
        constexpr size_t maxBytes = std::numeric_limits<size_t>::max();
        if (!data || words > maxBytes/sizeof(U) || !out || count > maxBytes/sizeof(F4))
            throw std::runtime_error("invalid scene or pixel buffer");
        if (!variants || variants > 8) throw std::runtime_error("invalid variant count");
        if (guides && stride!=guideWidth) throw std::runtime_error("invalid guide stride");
        if (guides && count > maxBytes/sizeof(float)/guideWidth)
            throw std::runtime_error("invalid guide buffer size");
        Packet packet{data, words};
        Scene scene;
        scene.splitGlass=splitGlass;
        ShadingLayout layout;
        auto frame = loadGeometry(packet, scene, layout);
        const size_t area = size_t(frame.width)*frame.height;
        if (count % variants || count / variants != area)
            throw std::runtime_error("invalid frame size");

        // Each material uses two or three F4s, each light four. Widen before
        // multiplying the 32-bit header counts, including on 32-bit hosts.
        const auto sectionWords = std::uint64_t(layout.nm)*(layout.textured ? 12 : 8)
                                + std::uint64_t(layout.nl)*16;
        if (packet.remaining != sectionWords*variants)
            throw std::runtime_error("invalid materials or lights size");
        std::vector<Shading> passes;
        passes.reserve(variants);
        for (size_t i=0; i<variants; ++i)
            passes.push_back(loadShading(packet, layout));
        if (packet.remaining) throw std::runtime_error("unexpected scene data");

        buildScene(scene);
        std::vector<F4> pixels;
        unsigned threads = 0;
        for (size_t i=0; i<variants; ++i) {
            scene.shading = std::move(passes[i]);
            pixels.assign(area, F4{});
            const size_t offset = i*area;
            float* segment = guides ? guides + offset*guideWidth : nullptr;
            if (segment) std::fill_n(segment, area*guideWidth, 0.f);
            threads = render(scene, frame, pixels, segment, diffuseVariance);
            std::memcpy(out + offset*4, pixels.data(), area*sizeof(F4));
        }
        return threads;
    } catch (const std::exception& e) {
        if (error) std::snprintf(error, capacity, "%s", e.what());
    } catch (...) {
        if (error) std::snprintf(error, capacity, "CPU render failed");
    }
    return 0;
}
