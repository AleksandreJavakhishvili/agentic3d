// Exercise the exact shared C++/Metal sequence up to the native 1,024 sample cap.
#include <cstdint>
#include <cstdio>
using U = std::uint32_t;
#include "../native/sampling.h"

int main() {
    for (U mode=0; mode<4; mode++) {
        U flags = 0xbffff7ffu | ((mode&1u)<<11) | ((mode>>1)<<30);
        if (pairedSampling(flags)!=(mode==1) || progressiveSampling(flags)!=(mode!=0)) return 2;
    }
    // Every 8x8 cell should receive its share from each conditional distribution.
    for (U pixel=0; pixel<16; pixel++) {
        for (U k=1; k<8; k++) {
            U bins[2][64]{};
            float p=k/8.f;
            for (U i=0; i<1024; i++) {
                float choice=progressiveSample(pixel,i,4);
                U x=U(lobeCoordinate(choice,p)*8);
                U y=U(progressiveSample(pixel,i,5)*8);
                if (x>=8 || y>=8) return 3;
                bins[choice<p][y*8+x]++;
            }
            for (U j=0; j<64; j++)
                if (bins[1][j]!=2*k || bins[0][j]!=16-2*k) return 4;
        }
    }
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
