// A glass interface between red and green panels has a closed-form pixel value.
#define AGENTIC3D_NO_MAIN
#include "../native/cpu.cpp"

#ifdef _WIN32
int wmain()
#else
int main()
#endif
{
    const V n{0,0,1};
    Scene scene;
    scene.splitGlass=true;
    scene.eye.w=-3;
    scene.bvh.tris.push_back({{-2,-2,0},{6,0,0},{0,6,0},n,n,n,0});
    scene.shading.materials.push_back({white,2,0,1.5f,0});
    scene.shading.lights={
        {{0,0,2},{1,0,0},{0,1,0},n,{1,0,0},4,4},
        {{0,0,-2},{1,0,0},{0,1,0},-n,{0,1,0},4,4}
    };
    buildScene(scene);
    for (float ior:{1.f,1.5f,2.417f}) {
        scene.shading.materials[0].ior=ior;
        float f=sq((ior-1)/(ior+1));
        for (U i=1;i<=64;i++) {
            Random rng{i};
            bool spectral=false;
            V rgb=scene.trace({n,-n},rng,0,1,spectral,nullptr,1);
            if (std::abs(rgb.x-f)>1e-6f || std::abs(rgb.y-(1-f))>1e-6f || rgb.z!=0)
                return 1;
        }
    }
    // One RGB cycle must use each band's own IOR and apply its weight once.
    scene.shading.materials[0].ior=1.5f;
    scene.shading.materials[0].dispersion=.04f;
    scene.shading.lights[0].color=white;
    scene.shading.lights[1].color={};
    for (U i=0;i<3;i++) {
        Random rng{i+1};
        bool spectral=false;
        V rgb=scene.trace({n,-n},rng,i,3,spectral,nullptr,1);
        float ior=1.5f+(int(i)-1)*.02f;
        float expected=3*sq((ior-1)/(ior+1));
        if (!spectral || std::abs(rgb[i]-expected)>1e-6f || rgb[(i+1)%3] || rgb[(i+2)%3])
            return 4;
    }
    // Internal reflection returns all energy and consumes no random draw.
    Random rng{7};
    auto tir=dielectric({.8f,0,-.6f},n,1.5f);
    if (!tir.totalInternal || tir.sample(rng).z!=.6f || rng.state!=7) return 2;
    auto bent=dielectric({.6f,0,-.8f},n,1.f/1.5f);
    if (std::abs(bent.transmitted.x-.4f)>1e-6f || bent.transmitted.z>=0) return 3;
    std::cout<<"192 Fresnel checks, RGB dispersion, internal reflection and refraction passed\n";
}
