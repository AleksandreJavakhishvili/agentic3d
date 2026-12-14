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
        return start<=end;
    }
};
struct BVH {
    struct Node { Box box; size_t first, count; int axis; };
    std::vector<Triangle> tris;
    std::vector<Node> nodes;
    void build(size_t index, size_t first, size_t count) {
        Box box, centers;
        auto center = [](const Triangle& t){ return t.a+(t.e+t.f)*(1.f/3); };
        for (size_t i=first;i<first+count;++i) {
            const auto& t = tris[i];
            box.add(t.a); box.add(t.a+t.e); box.add(t.a+t.f);
            centers.add(center(t));
        }
        if (count<=4) {
            nodes[index] = {box,first,count,0};
            return;
        }
        V span = centers.hi-centers.lo;
        int axis = span.x>span.y ? 0 : 1;
        if (span.z>span[axis]) axis=2;
        auto begin = tris.begin()+first;
        std::nth_element(begin,begin+count/2,begin+count,[&](const Triangle& a,const Triangle& b){
            return center(a)[axis]<center(b)[axis];
        });
        size_t child = nodes.size();
        nodes[index] = {box,child,0,axis};
        nodes.resize(child+2);
        build(child,first,count/2);
        build(child+1,first+count/2,count-count/2);
    }
    bool intersect(Ray r, Hit& h, bool shadow=false) const {
        if (nodes.empty()) return false;
        V inv{1/r.d.x,1/r.d.y,1/r.d.z};
        size_t stack[40]{}, top=1; // Median splits, at most 32 levels for uint32 counts.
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
        if (c==0) return inf;
        float t=dot(n,pos-r.o)/c;
        if (t<=0) return inf;
        V p=r.o+r.d*t-pos;
        return std::abs(dot(p,right))<=w && std::abs(dot(p,up))<=h ? t : inf;
    }
    float pdf(V d,float distance) const {
        return sq(distance)/(4*w*h*std::abs(dot(n,d)));
    }
};
struct Material { V color; int kind; float roughness,ior,dispersion; };
constexpr Material ground{{.84f,.815f,.775f},0,1,1.5f,0};

float schlick(float f0,float c) {
    float x=1-std::clamp(c,0.f,1.f);
    return f0+(1-f0)*sq(sq(x))*x;
}
float dielectricF0(float ior) { return sq((ior-1)/(ior+1)); }
float specProbability(Material m,float nv) {
    if (m.kind) return 1;
    float f=schlick(dielectricF0(m.ior),nv);
    return std::clamp(f/std::max(.001f,f+(1-f)*peak(m.color)),.1f,.9f);
}

// Return BSDF times projected cosine and density in solid angle.
struct Eval { V value; float pdf; };
Eval evaluate(Material m,V n,V view,V l,float prob) {
    float nl=dot(n,l), nv=dot(n,view);
    if (nl<=0 || nv<=0) return {};
    V h=unit(view+l);
    float nh=std::min(1.f,dot(n,h)), vh=std::min(1.f,dot(view,h));
    if (vh<=0 || nh<=0) return {};
    float a2=sq(sq(m.roughness));
    float D=a2/(pi*sq((1-sq(nh))+a2*sq(nh)));
    auto smith=[a2](float c){ return 2*c/(c+std::sqrt(a2+(1-a2)*sq(c))); };
    float spec=D*smith(nv)*smith(nl)/(4*nv), pdf=D*nh/(4*vh);
    if (m.kind) return {(m.color+(white-m.color)*schlick(0,vh))*spec,pdf};
    // Light reaching the diffuse substrate crosses the dielectric twice.
    float f0=dielectricF0(m.ior);
    float diffuse=(1-schlick(f0,nv))*(1-schlick(f0,nl))*nl/pi;
    return {m.color*diffuse+white*(schlick(f0,vh)*spec),prob*pdf+(1-prob)*nl/pi};
}
V microNormal(Random& rng,V n,float roughness) {
    float u=rng.next();
    return rng.hemisphere(n,std::sqrt((1-u)/((1-u)+sq(sq(roughness))*u)));
}
V dielectric(Random& rng,V d,V n,float eta) {
    float c=std::clamp(-dot(d,n),0.f,1.f);
    float sin2=sq(eta)*(1-sq(c));
    if (sin2>=1) return reflect(d,n);
    float ct=std::sqrt(1-sin2);
    float rs=(eta*c-ct)/(eta*c+ct), rp=(c-eta*ct)/(c+eta*ct);
    if (rng.next()<.5f*(sq(rs)+sq(rp))) return reflect(d,n);
    return unit(d*eta+n*(eta*c-ct));
}

struct Scene {
    BVH bvh;
    std::vector<Material> materials;
    std::vector<Panel> lights;
    F4 eye,right,up,forward;
    V environment(V d) const {
        float yaw=std::atan2(d.y,d.x)-forward.w;
        float stripe=std::cos(4*yaw)>0 ? .9f : .015f;
        float sky=std::clamp((d.z-.25f)*2,0.f,1.f);
        return white*(up.w*(stripe+(.5f-stripe)*sky));
    }
    float floorHit(Ray r) const {
        if (!r.d.z) return inf;
        float t=(eye.w-r.o.z)/r.d.z;
        return t>0 ? t : inf;
    }
    bool blocked(Ray r,float end,const Panel& target) const {
        if (floorHit(r)<end) return true;
        for (auto& light:lights)
            if (&light!=&target && light.intersect(r)<end) return true;
        Hit h{end};
        return bvh.intersect(r,h,true);
    }
    V trace(Ray r,Random& rng,U sample,U samples,bool& spectral) const {
        V sum{}, weight=white;
        float prevPdf=0;
        int channel=-1;
        for (int depth=0;depth<16;++depth) {
            Hit hit{floorHit(r)};
            const Panel* emitter=nullptr;
            for (auto& light:lights) {
                float t=light.intersect(r);
                if (t<hit.t) { hit.t=t; emitter=&light; }
            }
            Material m=ground;
            V g{0,0,1}, n=g;
            if (bvh.intersect(r,hit)) {
                const auto& t=*hit.tri;
                m=materials[t.material];
                g=unit(cross(t.e,t.f));
                n=unit(t.na*(1-hit.u-hit.v)+t.nb*hit.u+t.nc*hit.v);
                if (dot(n,g)<0) g=-g;
            } else if (emitter) {
                // Balance light sampling and BSDF sampling to count each path once.
                float balance=prevPdf==0 ? 1 : prevPdf/(prevPdf+emitter->pdf(r.d,hit.t));
                return sum+weight*emitter->color*balance;
            } else if (hit.t==inf) return sum+weight*environment(r.d);

            bool entering=dot(r.d,g)<0;
            if (!entering) { g=-g; n=-n; }
            if (dot(n,r.d)>=0) n=g;
            V p=r.o+r.d*hit.t;
            float eps=std::max(.0001f,1e-6f*std::max(peak(p),peak(-p)));
            V origin=p+g*eps;
            prevPdf=0;
            if (m.kind==2) {
                float ior=m.ior;
                if (m.dispersion>0 && samples>=3) {
                    // Keep a single wavelength group through all subsequent interfaces.
                    if (channel<0) {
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
                V d=dielectric(rng,r.d,h,eta);
                if ((dot(d,h)<0)!=(dot(d,g)<0)) d=dielectric(rng,r.d,g,eta);
                if (dot(d,g)<0) {
                    origin=p-g*eps;
                    weight=weight*m.color;
                }
                r={origin,d};
            } else if (m.kind==1 && m.roughness<.04f) {
                V d=reflect(r.d,n);
                if (dot(d,g)<=0) d=reflect(r.d,g);
                float f=1+dot(r.d,n);
                weight=weight*(m.color+(white-m.color)*(sq(sq(f))*f));
                r={origin,d};
            } else {
                m.roughness=std::max(.04f,m.roughness);
                float prob=specProbability(m,-dot(n,r.d));
                for (auto& light:lights) {
                    float x=2*rng.next()-1, y=2*rng.next()-1;
                    V delta=light.pos-origin+light.right*(x*light.w)+light.up*(y*light.h);
                    float distance=std::sqrt(dot(delta,delta));
                    if (distance<=eps) continue;
                    V l=delta*(1/distance);
                    if (dot(g,l)<=0 || dot(n,l)<=0) continue;
                    float pdf=light.pdf(l,distance);
                    Eval bs=evaluate(m,n,-r.d,l,prob);
                    if (!blocked({origin,l},distance,light))
                        sum=sum+weight*bs.value*light.color*(1/(pdf+(depth<15 ? bs.pdf : 0)));
                }
                if (depth==15) break;
                bool spec=m.kind || rng.next()<prob;
                V d=spec ? reflect(r.d,microNormal(rng,n,m.roughness))
                         : rng.hemisphere(n,std::sqrt(rng.next()));
                if (dot(d,g)<=0) break;
                Eval bs=evaluate(m,n,-r.d,d,prob);
                if (bs.pdf<=0) break;
                prevPdf=bs.pdf;
                weight=weight*bs.value*(1/bs.pdf);
                r={origin,d};
            }
            if (depth>=4) {
                float survival=std::clamp(peak(weight),.05f,.95f);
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

Frame load(Input& in,Scene& scene) {
    U header[6];
    in.words(header,6);
    auto [nt,nm,nl,w,h,s]=header;
    bool adaptive=s>>31;
    bool progressive=(s & 0x40000000u)!=0;
    U scramble=sampleHash((s>>12)&0xffffu);
    s &= 0xfffu;
    if (!w || !h || !s || std::uint64_t(w)*h>std::vector<F4>().max_size())
        throw std::runtime_error("invalid frame dimensions or sample count");
    scene.eye=in.vec(); scene.right=in.vec(); scene.up=in.vec(); scene.forward=in.vec();
    scene.forward.v=unit(scene.forward.v);
    auto& b=scene.bvh;
    for (U i=0;i<nt;++i) {
        F4 a=in.vec(), v=in.vec(), c=in.vec();
        if (!(a.w>=0 && a.w<nm && a.w==std::floor(a.w)))
            throw std::runtime_error("invalid material index");
        b.tris.push_back({a.v,v.v-a.v,c.v-a.v,{},{},{},U(a.w)});
    }
    for (auto& t:b.tris) {
        t.na=in.vec().v; t.nb=in.vec().v; t.nc=in.vec().v;
    }
    for (U i=0;i<nm;++i) {
        F4 a=in.vec(), b=in.vec();
        if (a.w!=0 && a.w!=1 && a.w!=2) throw std::runtime_error("unknown material kind");
        scene.materials.push_back({a.v,int(a.w),std::clamp(b.v.x,0.f,1.f),
                                   std::max(1.f,b.v.y),b.v.z});
    }
    for (U i=0;i<nl;++i) {
        F4 p=in.vec(), r=in.vec(), u=in.vec(), color=in.vec();
        V n=unit(cross(r.v,u.v));
        if (p.w>0 && r.w>0 && dot(n,n)>0)
            scene.lights.push_back({p.v,unit(r.v),unit(u.v),n,color.v,p.w,r.w});
    }
    return {w,h,s,adaptive,progressive,scramble};
}

unsigned render(const Scene& scene,Frame frame,std::vector<F4>& pixels) {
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
                U key=U(i)^scramble;
                Random rng{key^0x9e3779b9u,key};
                float x=float(i%width)-.5f*width, y=.5f*height-float(i/width);
                V sum{},m2{};
                U count=0;
                bool stable=false, spectral=false;
                for (U s=0;s<samples;++s) {
                    if (progressive) {
                        rng.index=s;
                        rng.dimension=0;
                        rng.state=sampleHash(key+s*0x9e3779b9u);
                    }
                    float dx=x+rng.next(), dy=y-rng.next();
                    V o=scene.eye.v+scene.right.v*(dx*scale)+scene.up.v*(dy*scale);
                    V value=scene.trace({o,scene.forward.v},rng,s,samples,spectral);
                    count=s+1;
                    sum=sum+value;
                    if (!adaptive) continue;
                    // Welford M2 from the updated mean. Require two confident
                    // RGB checks on complete wavelength cycles and GPU batches.
                    V mean=sum*(1.f/count), delta=value-mean;
                    if (s) m2=m2+delta*delta*(float(count)/s);
                    // Unequal spectral weights require the full requested sequence.
                    if (count%24 || (spectral && samples%3)) continue;
                    V tol=white*.002f+mean*.03f;
                    bool confident=true;
                    for (int c=0;c<3;++c)
                        confident &= 9*m2[c]<=sq(tol[c])*count*s;
                    if (stable && confident) break;
                    stable=confident;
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
    Frame frame=load(in,scene);
    auto buildStart=Clock::now();
    if (!scene.bvh.tris.empty()) {
        scene.bvh.nodes.resize(1);
        scene.bvh.build(0,0,scene.bvh.tris.size());
    }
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
              << ",\"compileMs\":0,\"buildMs\":" << Millis(built-buildStart).count()
              << ",\"renderMs\":" << Millis(done-ready).count()
              << ",\"totalMs\":" << Millis(Clock::now()-start).count() << "}\n";
    return 0;
} catch (const std::exception& e) {
    std::cerr << "cpu: " << e.what() << '\n';
    return 1;
}
