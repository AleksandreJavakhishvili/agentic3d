// Shared C++ / Metal. U is an unsigned 32-bit integer.
inline U sampleHash(U x) {
    x ^= x >> 16;
    x *= 0x7feb352du;
    x ^= x >> 15;
    x *= 0x846ca68bu;
    return x ^ (x >> 16);
}

inline U reverseSampleBits(U x) {
#ifdef __METAL_VERSION__
    return reverse_bits(x);
#else
    x = ((x & 0x55555555u) << 1) | ((x >> 1) & 0x55555555u);
    x = ((x & 0x33333333u) << 2) | ((x >> 2) & 0x33333333u);
    x = ((x & 0x0f0f0f0fu) << 4) | ((x >> 4) & 0x0f0f0f0fu);
    x = ((x & 0x00ff00ffu) << 8) | ((x >> 8) & 0x00ff00ffu);
    return (x << 16) | (x >> 16);
#endif
}

// A permutation on each low-bit prefix. Odd multiplication, addition
// and left xor shifts all preserve this property under unsigned wrap.
inline U scrambleDigits(U x, U seed) {
    x ^= x << 7;
    x = (x ^ seed) * 0x9e3779b9u;
    x ^= x << 3;
    return x * (seed | 1u) + (seed >> 16);
}

// Independently shuffle the index of each 2D Sobol net, then scramble
// its two coordinates. A power-of-two prefix still covers every dyadic
// rectangle of the corresponding area exactly once.
inline float progressiveSample(U pixel, U index, U dimension) {
    U key = pixel * 0x85ebca6bu + (dimension >> 1) * 0xc2b2ae35u;
    U x = reverseSampleBits(scrambleDigits(reverseSampleBits(index), sampleHash(key)));
    if (dimension & 1u) {
        // Pascal matrix modulo two, applied to the binary index.
        x ^= (x >> 1) & 0x55555555u;
        x ^= (x >> 2) & 0x33333333u;
        x ^= (x >> 4) & 0x0f0f0f0fu;
        x ^= (x >> 8) & 0x00ff00ffu;
        x ^= x >> 16;
    }
    U digits = scrambleDigits(x, sampleHash(key + 1u + (dimension & 1u)));
    return float(reverseSampleBits(digits) >> 8) * 0x1p-24f;
}

// Bound silhouette refinement by the requested maximum. Mixed coverage,
// textured hits and misses invalidate the primary ID. Spectral weights use
// the full sample count, so never truncate a detected dispersive path.
inline bool finishInterior(U count, U samples, float primary, bool spectral) {
    return count == (samples + 1u) / 2u && primary != 0.f && !spectral;
}

// At the first dispersive interface, keep subpixel and lens sampling independent
// but follow related scattering choices for R/G/B. Each band traverses its own
// contiguous progressive prefix. A new scramble separates scattering from the
// camera sequence even when both start at dimension zero.
struct BandSequence { U state, pixel, index, dimension; };
inline BandSequence bandSequence(U pixel, U sample) {
    U key=sampleHash(pixel^0xda3e39cbu), index=sample/3u;
    return BandSequence{sampleHash(key+index*0x9e3779b9u),key,index,0u};
}

// Bits 30 and 11 encode random (00), progressive (10), split (11)
// or paired (01). Both split modes also use progressive camera samples.
inline bool pairedSampling(U flags) { return (flags & 0x40000800u) == 0x800u; }
inline bool progressiveSampling(U flags) { return (flags & 0x40000800u) != 0; }

// Condition the first coordinate on the chosen BSDF lobe, keeping its
// companion coordinate for azimuth. The mixture PDF is unchanged.
// Matte probabilities are clamped to [0.1, 0.9], conductors bypass this.
inline float lobeCoordinate(float choice, float probability) {
    float u = choice < probability ? choice / probability
                                   : (choice - probability) / (1.f - probability);
    return u < 1.f ? u : 0x1.fffffep-1f;
}
