#include <metal_stdlib>
#include <metal_raytracing>
using namespace metal;
using namespace metal::raytracing;

using U = uint;
#include "sampling.h"

struct Random { uint state, pixel, index, dimension; };
float random01(thread Random& rng) {
    if (rng.dimension < 16) return progressiveSample(rng.pixel,rng.index,rng.dimension++);
    thread uint& state=rng.state;
    state = state * 747796405u + 2891336453u;
    uint w = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return float((w >> 22u) ^ w) * 2.32830643654e-10f;
}

#include "surface.h"

float3 glossy(float3 d,float3 n,float roughness,thread Random& state) {
    if(roughness<.008f) return d;
    float3 tangent=normalize(cross(d,abs(d.z)<.98f?float3(0,0,1):float3(1,0,0)));
    float a=6.2831853f*random01(state);
    float u=random01(state);
    float radius=min(1.f,roughness*roughness*sqrt(u/max(.0001f,1-u)));
    float3 sampleDir=normalize(d+radius*(tangent*cos(a)+cross(d,tangent)*sin(a)));
    return dot(d,n)*dot(sampleDir,n)>0?sampleDir:d;
}

float3 hemisphere(float3 n,float c,thread Random& seed) {
    float3 t=normalize(cross(abs(n.z)<.99f?float3(0,0,1):float3(1,0,0),n));
    float a=2*M_PI_F*random01(seed);
    return n*c+(t*cos(a)+cross(n,t)*sin(a))*sqrt(saturate(1-c*c));
}

float panelHit(ray r,device const float4 *l,float end) {
    float3 normal=cross(l[1].xyz,l[2].xyz);
    float angle=dot(r.direction,normal);
    if(angle<=.00001f) return end;
    float t=dot(l[0].xyz-r.origin,normal)/angle;
    if(t<=r.min_distance || t>=end) return end;
    float3 p=r.origin+t*r.direction-l[0].xyz;
    return abs(dot(p,l[1].xyz))<=l[0].w && abs(dot(p,l[2].xyz))<=l[1].w ? t : end;
}

float panelPdf(device const float4 *l,float3 d,float d2) {
    return d2/(4*l[0].w*l[1].w*dot(cross(l[1].xyz,l[2].xyz),d));
}

kernel void trace(
    primitive_acceleration_structure acceleration [[buffer(0)]],
    device const float4 *vertices [[buffer(1)]],
    device const float4 *normals [[buffer(2)]],
    device const float4 *materials [[buffer(3)]],
    device const float4 *lights [[buffer(4)]],
    constant float4 *camera [[buffer(5)]],
    constant uint4 &config [[buffer(6)]],
    device float4 *output [[buffer(7)]],
    constant uint2 &batch [[buffer(8)]],
    device float4 *statistics [[buffer(9)]],
    constant uint &guided [[buffer(10)]],
    device float *guides [[buffer(11)]],
    uint2 gid [[thread_position_in_grid]]) {
    if(gid.x>=config.x || gid.y>=config.y) return;
    uint idx=gid.y*config.x+gid.x;
    bool edges=guided==2;
    bool adaptive=(config.z>>31)!=0;
    bool textured=(config.z&0x20000000u)!=0;
    bool progressive=progressiveSampling(config.z);
    bool paired=pairedSampling(config.z);
    bool splitGlass=(config.z&0x800u)!=0;
    uint samples=config.z&0x7ffu;
    uint pixelKey=idx^sampleHash((config.z>>12)&0xffffu);
    float4 pixelSum=output[idx];
    float4 stats=0;
    if(adaptive || guided){
        stats=statistics[idx];
        if(stats.w==2) return; // Already scaled on convergence.
    }
    uint count=batch.x;
    float pixelWidth=camera[1].w/float(config.y);
    device float *guide=guides+(guided?6*idx:0);
    intersector<triangle_data> nearest,shadow;
    shadow.accept_any_intersection(true);
    float env=camera[2].w;
    float eps=max(.000003f,camera[1].w*.000005f);
    float floorZ=camera[0].w-eps;
    for(uint s=batch.x;s<min(samples,batch.x+batch.y);s++){
        Random seed={pixelKey*3458249u+s*1013904223u+127u,pixelKey,s,progressive?0u:16u};
        float2 pixel=float2(gid)+float2(random01(seed),random01(seed))-float2(config.xy)*.5f;
        ray r;
        r.origin=camera[0].xyz+(camera[1].xyz*pixel.x-camera[2].xyz*pixel.y)*camera[1].w/float(config.y);
        r.direction=camera[3].xyz;
        if(config.z&0x10000000u){
            float u=random01(seed), v=random01(seed);
            float3 offset=lensOffset(camera[1].xyz,camera[2].xyz,camera[4].x,u,v);
            r.origin+=offset;
            r.direction=unit(r.direction*camera[4].y-offset);
        }
        r.min_distance=eps;
        r.max_distance=1e8f;
        float3 throughput=1, sum=0;
        float prevPdf=0;
        bool spectral=false;
        Absorber medium{};
        // Metal kernels cannot recurse. Save just the reflected continuation
        // of the camera hit, then accumulate both paths into one observation.
        bool pending=false, savedSpectral=false;
        float3 savedDirection=0, savedOrigin=0, savedWeight=0;
        Random savedSeed=seed;
        for(uint branch=0;branch<2;branch++){
            if(branch){
                if(!pending) break;
                r.origin=savedOrigin;
                r.direction=savedDirection;
                throughput=savedWeight;
                seed=savedSeed;
                spectral=savedSpectral;
                medium=Absorber{};
                prevPdf=0;
            }
            for(uint depth=branch;depth<22;depth++){
                auto hit=nearest.intersect(r,acceleration);
                bool missed=hit.type==intersection_type::none;
                float distance=missed?1e8f:hit.distance;
                float floorT=r.direction.z<-.00001f?(floorZ-r.origin.z)/r.direction.z:1e9f;
                bool floorHit=floorT>0&&floorT<distance;
                if(floorHit)distance=floorT;
                // Visible luminous panels in reflected and transmitted rays.
                int emitter=-1;
                if(depth>0)for(uint j=0;j<config.w;j++){
                    float t=panelHit(r,lights+4*j,distance);
                    if(t<distance){emitter=int(j);distance=t;}
                }
                if(medium.reference>0 && distance<1e8f) throughput*=transmitted(medium,distance);
                if(emitter>=0){
                    device const float4 *l=lights+4*emitter;
                    float balance=prevPdf>0 ? prevPdf/(prevPdf+panelPdf(l,r.direction,distance*distance)) : 1;
                    sum+=throughput*l[3].xyz*balance;
                    break;
                }
                prevPdf=0;
                if(missed&&!floorHit){
                    if(guided && depth==0) { guide[3]=0; guide[4]=0; }
                    sum+=throughput*tent(r.direction,camera[3].w)*env;
                    break;
                }
                float3 p=r.origin+distance*r.direction;
                float3 n=float3(0,0,1), geometric=n;
                float4 material=float4(.95f,.94f,.92f,0);
                float4 properties=float4(1,1.5f,0,0);
                bool entering=true;
                float materialId=1;
                float3 guideNormal=n;
                if(!floorHit){
                    uint i=hit.primitive_id*3;
                    float2 uv=hit.triangle_barycentric_coord;
                    // Match CPU surface reconstruction on distant triangles.
                    float3 a=vertices[i].xyz;
                    float3 ab=vertices[i+1].xyz-a, ac=vertices[i+2].xyz-a;
                    p=a+ab*uv.x+ac*uv.y;
                    n=normalize(normals[i].xyz*(1-uv.x-uv.y)+normals[i+1].xyz*uv.x+normals[i+2].xyz*uv.y);
                    entering=dot(n,r.direction)<0;
                    if(!entering)n=-n;
                    uint m=(textured?3u:2u)*uint(vertices[i].w);
                    material=materials[m];
                    properties=materials[m+1];
                    if(material.w<1.5f){
                        geometric=normalize(cross(ab,ac));
                        if(dot(geometric,r.direction)>0) geometric=-geometric;
                        if(dot(n,geometric)<0) n=geometric;
                    } else geometric=n;
                    guideNormal=n;
                    materialId=(vertices[i].w+2)*(material.w>0?-1:1);
                    if(textured && materials[m+2].x>0){
                        float4 grain=materials[m+2];
                        if(grain.y>0 || grain.x>=pixelWidth || samples>16) materialId=0;
                        auto detail=surfaceGrain(p,n,geometric,-r.direction,material.xyz,properties.x,grain.xyz,grain.w);
                        n=detail.normal;
                        material.xyz=detail.color;
                        properties.x=detail.roughness;
                    }
                }
                // Rust display::Guide uses signed material IDs and depth in pixels.
                if(guided && depth==0){
                    recordPrimary(guide,s,guideNormal,distance/pixelWidth,materialId);
                }
                bool conductor=material.w==1.f;
                if(material.w<.5f || (conductor && properties.x>=.04f)){
                    float rough=max(.04f,properties.x);
                    float a2=rough*rough*rough*rough;
                    float f0=dielectricF0(properties.y);
                    float3 v=-r.direction;
                    float f=schlick(f0,dot(n,v));
                    float albedo=max(material.x,max(material.y,material.z));
                    float prob=conductor?1.f:clamp(f/max(.001f,f+(1-f)*albedo),.1f,.9f);
                    for(uint j=0;j<config.w;j++){
                        device const float4 *l=lights+4*j;
                        if(l[0].w==0) continue; // Padding for shorter lighting variants.
                        float3 delta=l[0].xyz-p+l[1].xyz*l[0].w*(2*random01(seed)-1)+l[2].xyz*l[1].w*(2*random01(seed)-1);
                        float d2=dot(delta,delta);
                        if(d2<=4*eps*eps) continue;
                        ray vis;
                        vis.origin=p;
                        vis.direction=delta*rsqrt(d2);
                        vis.min_distance=eps;
                        vis.max_distance=sqrt(d2)-eps;
                        if(dot(geometric,vis.direction)<=0 || dot(n,vis.direction)<=0 || dot(cross(l[1].xyz,l[2].xyz),vis.direction)<=.00001f) continue;
                        if(delta.z<0 && p.z+delta.z<floorZ) continue;
                        if(shadow.intersect(vis,acceleration).type!=intersection_type::none) continue;
                        bool blocked=false;
                        for(uint k=0;k<config.w;k++)
                            if(k!=j && panelHit(vis,lights+4*k,vis.max_distance)<vis.max_distance){blocked=true;break;}
                        if(blocked) continue;
                        Eval bs=reflection(material.xyz,conductor,n,v,vis.direction,a2,f0,prob);
                        float pdf=panelPdf(l,vis.direction,d2);
                        sum+=throughput*bs.value*l[3].xyz/(pdf+(depth<21 ? bs.pdf : 0));
                    }
                    if(depth==21) break;
                    float choice=conductor ? 0.f : random01(seed);
                    bool spec=conductor || choice<prob;
                    float u=paired && !conductor ? lobeCoordinate(choice,prob) : min(random01(seed),0x1.fffffep-1f);
                    float3 d=spec ? reflect(r.direction,visibleNormal(n,v,rough*rough,u,random01(seed)))
                                  : hemisphere(n,sqrt(u),seed);
                    if(dot(d,geometric)<=0) break;
                    Eval bs=reflection(material.xyz,conductor,n,v,d,a2,f0,prob);
                    if(bs.pdf<=0) break;
                    prevPdf=bs.pdf;
                    throughput*=bs.value/bs.pdf;
                    r.direction=d;
                }else if(material.w<1.5f){
                    throughput*=conductorFresnel(material.xyz,-dot(n,r.direction));
                    float3 d=reflect(r.direction,n);
                    r.direction=dot(d,geometric)>0 ? d : reflect(r.direction,geometric);
                }else{
                    if(depth==0 && !entering && properties.w>0){
                        medium=Absorber{material.xyz,properties.w};
                        throughput*=transmitted(medium,distance);
                    }
                    float ior=properties.y;
                    // Three-band dispersion, stratified so neutral tones stay neutral.
                    if(properties.z>0 && samples>=3){
                        uint channel=s%3;
                        ior+=properties.z*(float(channel)-1)*.5f;
                        if(!spectral){
                            if(depth==0 && progressive){
                                auto seq=bandSequence(pixelKey,s);
                                seed=Random{seq.state,seq.pixel,seq.index,seq.dimension};
                            }
                            float weight=float(samples)/float((samples+2-channel)/3);
                            float value=throughput[channel]*weight;
                            throughput=0;throughput[channel]=value;spectral=true;
                        }
                    }
                    float eta=entering?1/ior:ior;
                    float cosIn=saturate(-dot(n,r.direction));
                    float cosSq=1-eta*eta*(1-cosIn*cosIn);
                    float F=1;
                    if(cosSq>0){
                        float cosOut=sqrt(cosSq);
                        float rs=(eta*cosIn-cosOut)/(eta*cosIn+cosOut);
                        float rp=(cosIn-eta*cosOut)/(cosIn+eta*cosOut);
                        F=.5f*(rs*rs+rp*rp);
                    }
                    bool reflected=cosSq<=0 || random01(seed)<F;
                    if(splitGlass && depth==0 && entering && F>0 && F<1 && cosSq>0){
                        savedSeed=seed;
                        savedDirection=glossy(reflect(r.direction,n),n,properties.x,savedSeed);
                        savedOrigin=p;
                        savedWeight=throughput*F;
                        savedSpectral=spectral;
                        pending=true;
                        throughput*=1-F;
                        reflected=false;
                    }
                    if(reflected)r.direction=reflect(r.direction,n);
                    else {
                        r.direction=normalize(eta*r.direction+(eta*cosIn-sqrt(cosSq))*n);
                        if(properties.w>0)
                            medium=entering ? Absorber{material.xyz,properties.w} : Absorber{};
                        else throughput*=material.xyz;
                    }
                    r.direction=glossy(r.direction,n,properties.x,seed);
                }
                r.origin=p;
                if(depth>=4){
                    float survival=pathSurvival(max(throughput.x,max(throughput.y,throughput.z)));
                    if(survival==1) continue;
                    if(random01(seed)>=survival) break;
                    throughput/=survival;
                }
            }
            // A dispersive hit on either path requires complete RGB cycles.
            if(pending && spectral && (edges || samples%3!=0) && adaptive) stats.w=-1;
        }
        count=s+1;
        pixelSum.xyz+=sum;
        if(!adaptive && !guided) continue;
        // RGB Welford M2 across dispatches. Negative w requires the full
        // sequence because spectral channels have unequal sample weights.
        if(spectral && (edges || samples%3!=0)) stats.w=-1;
        float3 mean=pixelSum.xyz/float(count), delta=sum-mean;
        if(s) stats.xyz+=delta*delta*(float(count)/float(s));
        if(edges){
            if(finishInterior(count,samples,guide[4],stats.w<0)){
                stats.w=2;
                pixelSum.xyz*=float(samples)/float(count);
                break;
            }
            continue;
        }
        if(!adaptive || count%24!=0 || stats.w<0) continue;
        float3 tol=.002f+.03f*mean;
        bool confident=all(9*stats.xyz<=tol*tol*float(count)*float(s));
        if(confident && stats.w>0){
            stats.w=2;
            pixelSum.xyz*=float(samples)/float(count);
            break;
        }
        stats.w=confident?1.f:0.f;
    }
    if(adaptive || guided) statistics[idx]=stats;
    if(guided) guide[5]=count>1 ? (stats.x+stats.y+stats.z)/float(count*(count-1)) : 0;
    output[idx]=float4(pixelSum.xyz,float(count));
}
