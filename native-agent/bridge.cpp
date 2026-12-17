// Same CPU kernel and frame decoder as the standalone renderer. The bridge
// reads host-endian words and returns linear RGB sums with per-pixel counts.
#define AGENTIC3D_NO_MAIN
#include "../native/cpu.cpp"
#include <cstring>
#include <cstdio>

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

extern "C" unsigned trace_cpu(const U* data, size_t words, float* out, size_t count,
                              float* guides, size_t stride, char* error, size_t capacity) noexcept {
    try {
        if (guides && stride!=guideWidth) throw std::runtime_error("invalid guide stride");
        Packet packet{data, words};
        Scene scene;
        auto frame = load(packet, scene);
        if (packet.remaining || uint64_t(frame.width)*frame.height != count)
            throw std::runtime_error("invalid frame size");
        buildScene(scene);
        std::vector<F4> pixels(count);
        auto threads = render(scene, frame, pixels, guides);
        std::memcpy(out, pixels.data(), count*sizeof(F4));
        return threads;
    } catch (const std::exception& e) {
        std::snprintf(error, capacity, "%s", e.what());
    } catch (...) {
        std::snprintf(error, capacity, "CPU render failed");
    }
    return 0;
}
