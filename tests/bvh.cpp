// Compare the actual accelerator to a single leaf scanning every triangle.
#define AGENTIC3D_NO_MAIN
#include "../native/cpu.cpp"
#include <random>

#ifdef _WIN32
int wmain()
#else
int main()
#endif
{
    std::mt19937 generator(71);
    auto random=[&] { return std::uniform_real_distribution<float>(-1,1)(generator); };
    auto vector=[&] { return V{random(),random(),random()}; };
    BVH tree;
    for (U i=0;i<500;++i) {
        const V a=vector()*10, e=vector(), f=vector();
        tree.tris.push_back({a,e,f,{},{},{},i});
    }
    // A large background, coincident centroids and very uneven spacing.
    tree.tris.push_back({{-500,-500,-12},{1000,0,0},{0,1000,0}});
    for (U i=0;i<70;++i) {
        const float r=float(i+1)/100;
        tree.tris.push_back({{-r,-r,1},{3*r,0,0},{0,3*r,0}});
        tree.tris.push_back({{std::ldexp(1.f,int(i)-25),0,0},{0,1,0},{0,0,1}});
    }
    tree.nodes.resize(1);
    tree.build(0,0,U(tree.tris.size()));
    // Use the same triangle order and intersection routine to isolate the
    // effect of box rejection, leaf ranges and traversal order.
    BVH brute;
    brute.tris=tree.tris;
    brute.nodes.push_back({tree.nodes[0].box,0,U(brute.tris.size()),0});
    unsigned hits=0, shadows=0;
    for (unsigned i=0;i<12000;i++) {
        Ray ray{vector()*12,unit(vector())};
        switch(i%6) {
            case 0: ray.d={0,0,-1}; break;
            case 1: ray.d={1,0,0}; break;
            case 2: ray.d={0,-1,0}; break;
        }
        Hit first, expected;
        bool hit=tree.intersect(ray,first);
        if(hit!=brute.intersect(ray,expected) || first.t!=expected.t) {
            std::cerr<<"closest hit mismatch at "<<i<<'\n';
            return 1;
        }
        hits+=hit;
        Hit limit{15*(1+random())}, other=limit;
        bool shadow=tree.intersect(ray,limit,true);
        if(shadow!=brute.intersect(ray,other,true)) {
            std::cerr<<"shadow mismatch at "<<i<<'\n';
            return 1;
        }
        shadows+=shadow;
    }
    if(hits<500 || shadows<500 || shadows>=hits) return 1;
    std::cout<<"12000 rays, "<<hits<<" hits and "<<shadows<<" shadow hits\n";
    return 0;
}
