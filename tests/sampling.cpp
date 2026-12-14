// Exercise the exact shared C++/Metal sequence up to the native 1,024 sample cap.
#include <cstdint>
#include <cstdio>
using U = std::uint32_t;
#include "../native/sampling.h"

int main() {
    U checks = 0;
    for (U pixel=0; pixel<128; pixel++) {
        for (U dimension=0; dimension<16; dimension+=2) {
            for (U bits=0; bits<=10; bits++) {
                U count = 1u << bits;
                for (U width=1; width<=count; width*=2) {
                    U height = count/width;
                    bool visited[1024]{};
                    for (U i=0; i<count; i++) {
                        U x = U(progressiveSample(pixel,i,dimension)*width);
                        U y = U(progressiveSample(pixel,i,dimension+1)*height);
                        if (x>=width || y>=height || visited[y*width+x]) {
                            std::fprintf(stderr,"pixel %u pair %u sample %u grid %ux%u\n",
                                         pixel,dimension/2,i,width,height);
                            return 1;
                        }
                        visited[y*width+x] = true;
                    }
                    checks++;
                }
            }
        }
    }
    std::printf("%u dyadic coverage checks passed\n", checks);
}
