// Standalone orthographic studio renderer. Build with clang++ -O3 -std=c++20 -pthread cpu.cpp
#include <algorithm>
#include <atomic>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <thread>
#include <vector>

// The standalone executable and Rust bridge inline different call sites.
// Keep multiply-add rounding identical so grazing rays hit the same facets.
#if defined(__clang__)
#pragma clang fp contract(off)
#elif defined(__GNUC__)
#pragma GCC optimize ("fp-contract=off")
#elif defined(_MSC_VER)
#pragma fp_contract(off)
#endif

namespace {
using U = std::uint32_t;
#include "sampling.h"
constexpr float pi = 3.14159265f, inf = std::numeric_limits<float>::infinity();
struct V {
    float x, y, z;
    float operator[](int i) const { return i == 0 ? x : i == 1 ? y : z; }
    V operator-() const { return {-x,-y,-z}; }
    V operator+(V b) const { return {x+b.x,y+b.y,z+b.z}; }
    V operator-(V b) const { return *this + -b; }
    V operator*(V b) const { return {x*b.x,y*b.y,z*b.z}; }
    V operator*(float s) const { return {x*s,y*s,z*s}; }
};
constexpr V white{1,1,1};
float dot(V a, V b) { return a.x*b.x + a.y*b.y + a.z*b.z; }
V cross(V a, V b) { return {a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x}; }
V unit(V a) { float l = dot(a,a); return l > 0 ? a*(1/std::sqrt(l)) : V{}; }
float peak(V a) { return std::max({a.x,a.y,a.z}); }
float sq(float a) { return a*a; }
V reflect(V d, V n) { return d - n*(2*dot(d,n)); }

struct F4 { V v; float w; };
static_assert(sizeof(F4)==16 && std::numeric_limits<float>::is_iec559);
struct Random {
    U state, pixel{}, index{}, dimension{16};
    float next() {
        if (dimension < 16) return progressiveSample(pixel,index,dimension++);
        state = state*747796405u + 2891336453u;
        U x = ((state >> ((state >> 28) + 4)) ^ state)*277803737u;
        return ((x ^ (x >> 22)) >> 8)*0x1p-24f;
    }
    V hemisphere(V n, float cosTheta) {
        V t = unit(cross(std::abs(n.z)<.99f ? V{0,0,1} : V{1,0,0},n));
        float angle = next()*2*pi;
        return n*cosTheta + (t*std::cos(angle)+cross(n,t)*std::sin(angle))
            * std::sqrt(std::max(0.f,1-sq(cosTheta)));
    }
};
struct Ray { V o,d; };
struct Triangle { V a,e,f,na,nb,nc; U material; };
struct Hit { float t = inf, u{}, v{}; const Triangle* tri{}; };
struct Box {
    V lo{inf,inf,inf}, hi{-inf,-inf,-inf};
    void add(V p) {
        lo = {std::min(lo.x,p.x),std::min(lo.y,p.y),std::min(lo.z,p.z)};
        hi = {std::max(hi.x,p.x),std::max(hi.y,p.y),std::max(hi.z,p.z)};
    }
    void add(const Triangle& t) { add(t.a); add(t.a+t.e); add(t.a+t.f); }
    void add(const Box& b) { add(b.lo); add(b.hi); }
    float halfArea() const { V s=hi-lo; return s.x*s.y+s.y*s.z+s.z*s.x; }
    bool intersects(Ray r, V inv, float end) const {
        float start = 0;
        for (int i=0;i<3;++i) {
            if (r.d[i]==0) {
                if (r.o[i]<lo[i] || r.o[i]>hi[i]) return false;
                continue;
            }
            float a = (lo[i]-r.o[i])*inv[i], b = (hi[i]-r.o[i])*inv[i];
            start = std::max(start,std::min(a,b));
            end = std::min(end,std::max(a,b));
        }
        // A rounded slab entry can lie just beyond a coplanar hit computed
        // with triangle arithmetic. Only relax culling, never the hit limit.
        return start<=end*(1.f+4*std::numeric_limits<float>::epsilon());
    }
};
struct BVH {
    // Split by estimated traversal cost. Large surfaces such as a backdrop
    // should not inflate the bounds of a subtree full of tiny details.
    static constexpr unsigned costDepth=32;
    struct Node { Box box; U first; U count:30, axis:2; };
    std::vector<Triangle> tris;
    std::vector<Node> nodes;
    static V center(const Triangle& t) { return t.a+(t.e+t.f)*(1.f/3); }
    void build(U index,U first,U count,unsigned depth=0) {
        Box box, centers;
        const auto begin=tris.begin()+first, end=begin+count;
        for (auto it=begin;it!=end;++it) {
            box.add(*it);
            centers.add(center(*it));
        }
        if (count<=4) {
            nodes[index]={box,first,count,0};
            return;
        }
        V span=centers.hi-centers.lo;
        U axis=span.x>span.y ? 0 : 1;
        if (span.z>span[axis]) axis=2;
        U left=0;
        // Evaluate all bucket boundaries on the longest centroid axis in
        // two passes. The constant parent area cancels from the comparison.
        if (depth<costDepth && count>=8 && span[axis]>0) {
            constexpr int bins=12;
            struct Bucket { Box bounds; U size=0; } buckets[bins];
            const float scale=bins/span[axis];
            auto bin=[&](const Triangle& t){
                float x=(center(t)[axis]-centers.lo[axis])*scale;
                return int(std::min(float(bins-1),std::max(0.f,x)));
            };
            for(auto it=begin;it!=end;++it) {
                auto& bucket=buckets[bin(*it)];
                bucket.bounds.add(*it);
                ++bucket.size;
            }
            Box prefix, suffix;
            U size=0;
            float cost[bins-1];
            for(int i=0;i<bins-1;++i) {
                if(buckets[i].size) prefix.add(buckets[i].bounds);
                size+=buckets[i].size;
                cost[i]=prefix.halfArea()*size;
            }
            float best=inf;
            int split=0;
            size=0;
            for(int i=bins-1;i>0;--i) {
                if(buckets[i].size) suffix.add(buckets[i].bounds);
                size+=buckets[i].size;
                float score=cost[i-1]+suffix.halfArea()*size;
                if(score<best) { best=score; split=i; }
            }
            left=U(std::partition(begin,end,[&](const Triangle& t){return bin(t)<split;})-begin);
        }
        // Tiny nodes, coincident centroids and deep branches use a median
        // split to guarantee progress and bound the traversal stack.
        if (!left || left==count) {
            left=count/2;
            std::nth_element(begin,begin+left,end,[&](const Triangle& a,const Triangle& b){
                return center(a)[axis]<center(b)[axis];
            });
        }
        U child=U(nodes.size());
        nodes[index]={box,child,0,axis};
        nodes.resize(child+2);
        build(child,first,left,depth+1);
        build(child+1,first+left,count-left,depth+1);
    }
    bool intersect(Ray r, Hit& h, bool shadow=false) const {
        if (nodes.empty()) return false;
        V inv{1/r.d.x,1/r.d.y,1/r.d.z};
        // Beyond costDepth only median splits remain, at most 32 more levels.
        U stack[costDepth+33], top=1;
        stack[0]=0;
        while (top) {
            const Node& node=nodes[stack[--top]];
            if (!node.box.intersects(r,inv,h.t)) continue;
            if (!node.count) {
                bool reverse=r.d[node.axis]<0;
                stack[top++]=node.first+!reverse;
                stack[top++]=node.first+reverse;
                continue;
            }
            for (size_t i=node.first;i<node.first+node.count;++i) {
                const auto& t=tris[i];
                V p=cross(r.d,t.f), s=r.o-t.a;
                float det=dot(t.e,p);
                if (det==0) continue;
                float u=dot(s,p)/det;
                if (u<0 || u>1) continue;
                V q=cross(s,t.e);
                float v=dot(r.d,q)/det;
                if (v<0 || u+v>1) continue;
                float d=dot(t.f,q)/det;
                if (d>0 && d<h.t) {
                    if (shadow) return true;
                    h={d,u,v,&t};
                }
            }
        }
        return h.tri!=nullptr;
    }
};

struct Panel {
    V pos,right,up,n,color;
    float w,h;
    float intersect(Ray r) const {
        float c=dot(n,r.d);
        if (c<=.00001f) return inf;
        float t=dot(n,pos-r.o)/c;
        if (t<=0) return inf;
        V p=r.o+r.d*t-pos;
        return std::abs(dot(p,right))<=w && std::abs(dot(p,up))<=h ? t : inf;
    }
    float pdf(V d,float distance) const {
        return sq(distance)/(4*w*h*dot(n,d));
    }
};
struct Material { V color; int kind; float roughness,ior,dispersion; float attenuationDistance=0; F4 grain{}; };
constexpr Material ground{{.95f,.94f,.92f},0,1,1.5f,0};

#include "surface.h"
float specProbability(Material m,float nv) {
    if (m.kind) return 1;
    float f=schlick(dielectricF0(m.ior),nv);
    return std::clamp(f/std::max(.001f,f+(1-f)*peak(m.color)),.1f,.9f);
}

V microNormal(Random& rng,V n,float roughness) {
    float u=rng.next();
    return rng.hemisphere(n,std::sqrt((1-u)/((1-u)+sq(sq(roughness))*u)));
}
struct Interface {
    float fresnel;
    V reflected, transmitted;
    bool totalInternal=false;
    V sample(Random& rng) const {
        return totalInternal || rng.next()<fresnel ? reflected : transmitted;
    }
};
Interface dielectric(V d,V n,float eta) {
    float c=std::clamp(-dot(d,n),0.f,1.f);
    float sin2=sq(eta)*(1-sq(c));
    if (sin2>=1) return {1,reflect(d,n),{},true};
    float ct=std::sqrt(1-sin2);
    float rs=(eta*c-ct)/(eta*c+ct), rp=(c-eta*ct)/(c+eta*ct);
    return {.5f*(sq(rs)+sq(rp)),reflect(d,n),unit(d*eta+n*(eta*c-ct))};
}

// Rust display::Guide layout: primary normal, depth in pixels, signed
// material ID (negative for specular), RGB variance of the sample mean.
constexpr size_t guideWidth=6;

struct Shading {
    std::vector<Material> materials;
    std::vector<Panel> lights;
};

struct Scene {
    BVH bvh;
    Shading shading;
    bool splitGlass=false, paired=false;
    F4 eye,right,up,forward,lens{};
    float floorHit(Ray r) const {
        if (!r.d.z) return inf;
        float t=(eye.w-r.o.z)/r.d.z;
        return t>0 ? t : inf;
    }
    bool blocked(Ray r,float end,const Panel& target) const {
        if (floorHit(r)<end) return true;
        for (auto& light:shading.lights)
            if (&light!=&target && light.intersect(r)<end) return true;
        Hit h{end};
        return bvh.intersect(r,h,true);
    }
    V trace(Ray r,Random& rng,U sample,U samples,bool& spectral,float* guide,float pixelWidth,
            int startDepth=0,int channel=-1) const {
        V sum{}, weight=white;
        float prevPdf=0;
        Absorber medium{};
        for (int depth=startDepth;depth<16;++depth) {
            Hit hit{floorHit(r)};
            const Panel* emitter=nullptr;
            if (depth>0) for (auto& light:shading.lights) {
                float t=light.intersect(r);
                if (t<hit.t) { hit.t=t; emitter=&light; }
            }
            Material m=ground;
            V g{0,0,1}, n=g;
            bool surface=bvh.intersect(r,hit);
            if (medium.reference>0 && hit.t<inf) weight=weight*transmitted(medium,hit.t);
            if (surface) {
                const auto& t=*hit.tri;
                m=shading.materials[t.material];
                g=unit(cross(t.e,t.f));
                n=unit(t.na*(1-hit.u-hit.v)+t.nb*hit.u+t.nc*hit.v);
                if (dot(n,g)<0) g=-g;
            } else if (emitter) {
                // Balance light sampling and BSDF sampling to count each path once.
                float balance=prevPdf==0 ? 1 : prevPdf/(prevPdf+emitter->pdf(r.d,hit.t));
                return sum+weight*emitter->color*balance;
            } else if (hit.t==inf) {
                if (guide && depth==0) { guide[3]=0; guide[4]=0; }
                return sum+weight*tent(r.d,forward.w)*up.w;
            }

            bool entering=dot(r.d,g)<0;
            if (!depth && !entering && m.kind==2 && m.attenuationDistance>0) {
                medium={m.color,m.attenuationDistance};
                weight=weight*transmitted(medium,hit.t);
            }
            if (!entering) { g=-g; n=-n; }
            if (dot(n,r.d)>=0) n=g;
            // Preserve resolved grain and pigment changes. Subpixel finish
            // variation can share the underlying geometry guide in previews.
            if (guide && depth==0) {
                bool textured=m.grain.v.x>0 &&
                    (m.grain.v.y>0 || m.grain.v.x>=pixelWidth || samples>16);
                float id=textured ? 0 : (hit.tri ? float(hit.tri->material+2) : 1);
                if (m.kind) id=-id;
                recordPrimary(guide,sample,n,hit.t,id);
            }
            // Recover the surface locally to avoid cancellation on distant hits.
            V p=surface ? hit.tri->a+hit.tri->e*hit.u+hit.tri->f*hit.v : r.o+r.d*hit.t;
            float eps=std::max(.0001f,1e-6f*std::max(peak(p),peak(-p)));
            if (m.grain.v.x>0) {
                auto detail=surfaceGrain(p,n,g,-r.d,m.color,m.roughness,m.grain.v,m.grain.w);
                n=detail.normal;
                m.color=detail.color;
                m.roughness=detail.roughness;
            }
            V origin=p+g*eps;
            prevPdf=0;
            if (m.kind==2) {
                float ior=m.ior;
                if (m.dispersion>0 && samples>=3) {
                    // Keep a single wavelength group through all subsequent interfaces.
                    if (channel<0) {
                        if (!depth && rng.dimension<16) {
                            auto seq=bandSequence(rng.pixel,sample);
                            rng={seq.state,seq.pixel,seq.index,seq.dimension};
                        }
                        spectral=true;
                        channel=sample%3;
                        float scale=float(samples)/(samples/3+(U(channel)<samples%3));
                        weight=weight*(channel==0 ? V{scale,0,0} : channel==1 ? V{0,scale,0} : V{0,0,scale});
                    }
                    ior=std::max(1.f,ior+(channel-1)*.5f*m.dispersion);
                }
                V h=microNormal(rng,n,m.roughness);
                if (dot(h,r.d)>=0) h=g;
                float eta=entering ? 1/ior : ior;
                auto face=dielectric(r.d,h,eta);
                V d=face.sample(rng);
                // Split only at camera-visible glass, never recursively. A
                // reflected branch stays in air and retains the selected band.
                // Keep the transmitted path on the original random sequence.
                if (splitGlass && depth==0 && entering && face.fresnel>0 && face.fresnel<1
                    && dot(face.reflected,g)>0 && dot(face.transmitted,g)<0) {
                    Random branch=rng;
                    V reflected=trace({origin,face.reflected},branch,sample,samples,spectral,
                                      nullptr,pixelWidth,1,channel);
                    sum=sum+weight*reflected*face.fresnel;
                    weight=weight*(1-face.fresnel);
                    d=face.transmitted;
                } else if ((dot(d,h)<0)!=(dot(d,g)<0)) {
                    d=dielectric(r.d,g,eta).sample(rng);
                }
                if (dot(d,g)<0) {
                    origin=p-g*eps;
                    // Reflection, including total internal reflection, keeps
                    // the current medium. Only a crossing changes it.
                    if (m.attenuationDistance>0)
                        medium=entering ? Absorber{m.color,m.attenuationDistance} : Absorber{};
                    else weight=weight*m.color;
                }
                r={origin,d};
            } else if (m.kind==1 && m.roughness<.04f) {
                V d=reflect(r.d,n);
                if (dot(d,g)<=0) d=reflect(r.d,g);
                weight=weight*conductorFresnel(m.color,-dot(r.d,n));
                r={origin,d};
            } else {
                m.roughness=std::max(.04f,m.roughness);
                float prob=specProbability(m,-dot(n,r.d));
                auto evaluate=[&](V l) {
                    return reflection(m.color,m.kind==1,n,-r.d,l,sq(sq(m.roughness)),dielectricF0(m.ior),prob);
                };
                for (auto& light:shading.lights) {
                    float x=2*rng.next()-1, y=2*rng.next()-1;
                    V delta=light.pos-origin+light.right*(x*light.w)+light.up*(y*light.h);
                    float distance=std::sqrt(dot(delta,delta));
                    if (distance<=eps) continue;
                    V l=delta*(1/distance);
                    if (dot(g,l)<=0 || dot(n,l)<=0 || dot(light.n,l)<=.00001f) continue;
                    float pdf=light.pdf(l,distance);
                    Eval bs=evaluate(l);
                    if (!blocked({origin,l},distance,light))
                        sum=sum+weight*bs.value*light.color*(1/(pdf+(depth<15 ? bs.pdf : 0)));
                }
                if (depth==15) break;
                float choice=m.kind ? 0.f : rng.next();
                bool spec=m.kind || choice<prob;
                float u=paired && !m.kind ? lobeCoordinate(choice,prob) : rng.next();
                V d=spec ? reflect(r.d,visibleNormal(n,-r.d,sq(m.roughness),u,rng.next()))
                         : rng.hemisphere(n,std::sqrt(u));
                if (dot(d,g)<=0) break;
                Eval bs=evaluate(d);
                if (bs.pdf<=0) break;
                prevPdf=bs.pdf;
                weight=weight*bs.value*(1/bs.pdf);
                r={origin,d};
            }
            if (depth>=4) {
                float survival=pathSurvival(peak(weight));
                if (survival==1) continue;
                if (rng.next()>=survival) break;
                weight=weight*(1/survival);
            }
        }
        return sum;
    }
};

struct Input {
    std::ifstream file;
    explicit Input(const std::filesystem::path& path):file(path,std::ios::binary) {
        if (!file) throw std::runtime_error("cannot open input");
    }
    void words(void* data,size_t count) {
        if (!file.read(static_cast<char*>(data),count*4))
            throw std::runtime_error("incomplete scene");
        if constexpr (std::endian::native==std::endian::big) {
            auto p=static_cast<unsigned char*>(data);
            for (size_t i=0;i<count;++i,p+=4) {
                std::swap(p[0],p[3]);
                std::swap(p[1],p[2]);
            }
        }
    }
    F4 vec() { F4 a; words(&a,4); return a; }
};
struct Frame { U width,height,samples; bool adaptive, progressive; U scramble; };

struct ShadingLayout { U nm,nl; bool textured; };

template<class Reader>
Frame loadGeometry(Reader& in,Scene& scene,ShadingLayout& layout) {
    U header[6];
    in.words(header,6);
    auto [nt,nm,nl,w,h,s]=header;
    bool adaptive=s>>31;
    layout={nm,nl,(s & 0x20000000u)!=0};
    bool progressive=progressiveSampling(s);
    scene.paired=pairedSampling(s);
    U scramble=sampleHash((s>>12)&0xffffu);
    scene.splitGlass=(s & 0x800u)!=0;
    s &= 0x7ffu;
    if (!w || !h || !s || std::uint64_t(w)*h>std::vector<F4>().max_size())
        throw std::runtime_error("invalid frame dimensions or sample count");
    scene.eye=in.vec(); scene.right=in.vec(); scene.up=in.vec(); scene.forward=in.vec();
    if (header[5]&0x10000000u) scene.lens=in.vec();
    scene.forward.v=unit(scene.forward.v);
    if (nt>4000000) throw std::runtime_error("too many triangles");
    auto& b=scene.bvh;
    b.tris.reserve(nt);
    for (U i=0;i<nt;++i) {
        F4 a=in.vec(), v=in.vec(), c=in.vec();
        if (!(a.w>=0 && a.w<nm && a.w==std::floor(a.w)))
            throw std::runtime_error("invalid material index");
        b.tris.push_back({a.v,v.v-a.v,c.v-a.v,{},{},{},U(a.w)});
    }
    for (auto& t:b.tris) {
        t.na=in.vec().v; t.nb=in.vec().v; t.nc=in.vec().v;
    }
    return {w,h,s,adaptive,progressive,scramble};
}

template<class Reader>
Shading loadShading(Reader& in,ShadingLayout layout) {
    auto [nm,nl,textured]=layout;
    Shading shading;
    for (U i=0;i<nm;++i) {
        F4 a=in.vec(), b=in.vec();
        if (a.w!=0 && a.w!=1 && a.w!=2) throw std::runtime_error("unknown material kind");
        shading.materials.push_back({a.v,int(a.w),std::clamp(b.v.x,0.f,1.f),
                                   std::max(1.f,b.v.y),b.v.z,b.w,textured ? in.vec() : F4{}});
    }
    for (U i=0;i<nl;++i) {
        F4 p=in.vec(), r=in.vec(), u=in.vec(), color=in.vec();
        V n=unit(cross(r.v,u.v));
        if (p.w>0 && r.w>0 && dot(n,n)>0)
            shading.lights.push_back({p.v,unit(r.v),unit(u.v),n,color.v,p.w,r.w});
    }
    return shading;
}

void buildScene(Scene& scene) {
    if (!scene.bvh.tris.empty()) {
        scene.bvh.nodes.resize(1);
        scene.bvh.build(0,0,U(scene.bvh.tris.size()));
    }
}

unsigned render(const Scene& scene,Frame frame,std::vector<F4>& pixels,float* guides=nullptr,bool diffuseVariance=false,bool edges=false) {
    auto [width,height,samples,adaptive,progressive,scramble]=frame;
    float scale=scene.right.w/height;
    constexpr size_t batch=64;
    std::atomic<size_t> next{};
    unsigned count=std::min<size_t>(std::max(1u,std::thread::hardware_concurrency()),
                                    (pixels.size()+batch-1)/batch);
    auto worker=[&] {
        for (;;) {
            size_t start=next.fetch_add(batch,std::memory_order_relaxed);
            if (start>=pixels.size()) return;
            for (size_t i=start;i<std::min(start+batch,pixels.size());++i) {
                float* guide=guides ? guides+i*guideWidth : nullptr;
                auto measureVariance=[&] {
                    return guide && (guide[4]<0 || (diffuseVariance && guide[4]>0));
                };
                U key=U(i)^scramble;
                Random rng{key^0x9e3779b9u,key};
                float x=float(i%width)-.5f*width, y=.5f*height-float(i/width);
                V sum{},m2{};
                U count=0;
                bool stable=false, spectral=false;
                for (U s=0;s<samples;++s) {
                    if (progressive) {
                        rng.pixel=key;
                        rng.index=s;
                        rng.dimension=0;
                        rng.state=sampleHash(key+s*0x9e3779b9u);
                    }
                    float dx=x+rng.next(), dy=y-rng.next();
                    V o=scene.eye.v+scene.right.v*(dx*scale)+scene.up.v*(dy*scale);
                    V direction=scene.forward.v;
                    if (scene.lens.v.x>0) {
                        float u=rng.next(), v=rng.next();
                        V offset=lensOffset(scene.right.v,scene.up.v,scene.lens.v.x,u,v);
                        o=o+offset;
                        direction=unit(direction*scene.lens.v.y-offset);
                    }
                    V value=scene.trace({o,direction},rng,s,samples,spectral,guide,scale);
                    count=s+1;
                    sum=sum+value;
                    if (!adaptive && !measureVariance()) continue;
                    // Welford M2 from the updated mean. Require two confident
                    // RGB checks on complete wavelength cycles and GPU batches.
                    V mean=sum*(1.f/count), delta=value-mean;
                    if (s) m2=m2+delta*delta*(float(count)/s);
                    if (edges && guide) {
                        if (finishInterior(count,samples,guide[4],spectral)) break;
                        continue;
                    }
                    // Unequal spectral weights require the full requested sequence.
                    if (!adaptive || count%24 || (spectral && samples%3)) continue;
                    V tol=white*.002f+mean*.03f;
                    bool confident=true;
                    for (int c=0;c<3;++c)
                        confident &= 9*m2[c]<=sq(tol[c])*count*s;
                    if (stable && confident) break;
                    stable=confident;
                }
                if (guide) {
                    guide[3]/=scale;
                    if (measureVariance() && count>1)
                        guide[5]=(m2.x+m2.y+m2.z)/(count*(count-1));
                }
                pixels[i]={sum*(float(samples)/count),float(count)};
            }
        }
    };
    std::vector<std::jthread> threads;
    for (unsigned i=1;i<count;++i) threads.emplace_back(worker);
    worker();
    return count; // jthread destructors join before the frame is written.
}
} // namespace

#ifndef AGENTIC3D_NO_MAIN
#ifdef _WIN32
// Keep Unicode paths intact when the Windows temp directory contains non-ASCII names.
int wmain(int argc,wchar_t** argv)
#else
int main(int argc,char** argv)
#endif
try {
    if (argc!=3) throw std::runtime_error("usage: cpu inputPath outputPath");
    using Clock=std::chrono::steady_clock;
    auto start=Clock::now();
    Scene scene;
    Input in(argv[1]);
    ShadingLayout layout;
    Frame frame=loadGeometry(in,scene,layout);
    scene.shading=loadShading(in,layout);
    auto buildStart=Clock::now();
    buildScene(scene);
    auto built=Clock::now();
    std::vector<F4> pixels(size_t(frame.width)*frame.height);
    auto ready=Clock::now();
    unsigned threads=render(scene,frame,pixels);
    auto done=Clock::now();
    std::ofstream out(std::filesystem::path{argv[2]},std::ios::binary);
    if constexpr (std::endian::native==std::endian::big) {
        auto bytes=reinterpret_cast<unsigned char*>(pixels.data());
        for (size_t i=0;i<pixels.size()*sizeof(F4);i+=4)
            std::reverse(bytes+i,bytes+i+4);
    }
    out.write(reinterpret_cast<const char*>(pixels.data()),pixels.size()*sizeof(F4));
    out.close();
    if (!out) throw std::runtime_error("cannot write output");
    using Millis=std::chrono::duration<double,std::milli>;
    std::cout << "{\"device\":\"CPU\",\"threads\":" << threads
              << ",\"bvhNodes\":" << scene.bvh.nodes.size()
              << ",\"compileMs\":0,\"buildMs\":" << Millis(built-buildStart).count()
              << ",\"renderMs\":" << Millis(done-ready).count()
              << ",\"totalMs\":" << Millis(Clock::now()-start).count() << "}\n";
    return 0;
} catch (const std::exception& e) {
    std::cerr << "cpu: " << e.what() << '\n';
    return 1;
}
#endif
