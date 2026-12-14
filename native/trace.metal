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

float3 tent(float3 d, float yaw) {
    float theta = atan2(d.y,d.x) - yaw;
    float k = cos(5*theta+.65*d.z)+.53*sin(9*theta);
    float silk = smoothstep(-.05f,.09f,k);
    float strip = smoothstep(.95f,.982f,cos(7*theta-.62));
    float horizon = smoothstep(.025f,.10f,abs(d.z+.1f));
    float wall = .018f + (.68f*silk + 2.f*strip)*horizon;
    float silkBand = smoothstep(.28f,.49f,d.z)*(1-smoothstep(.6f,.72f,d.z));
    wall=mix(wall,.32f+.17f*d.x,silkBand);
    return mix(float3(.98f,1.f,1.04f)*wall,float3(.48f),smoothstep(.71f,.88f,d.z));
}

float3 glossy(float3 d,float3 n,float roughness,thread Random& state) {
    if(roughness<.008f) return d;
    float3 tangent=normalize(cross(d,abs(d.z)<.98f?float3(0,0,1):float3(1,0,0)));
    float a=6.2831853f*random01(state);
    float u=random01(state);
    float radius=min(1.f,roughness*roughness*sqrt(u/max(.0001f,1-u)));
    float3 sampleDir=normalize(d+radius*(tangent*cos(a)+cross(d,tangent)*sin(a)));
    return dot(d,n)*dot(sampleDir,n)>0?sampleDir:d;
}

float schlick(float f0,float c) {
    float x=1-saturate(c);
    return f0+(1-f0)*x*x*x*x*x;
}

float smith(float c,float a2) {
    return 2*c/(c+sqrt(a2+(1-a2)*c*c));
}

// xyz = BSDF times cosine, w = full mixture density in solid angle.
float4 matte(float3 color,float3 n,float3 v,float3 l,float a2,float f0,float prob) {
    float nv=dot(n,v), nl=dot(n,l);
    if(nv<=0 || nl<=0) return 0;
    float3 h=normalize(v+l);
    float nh=saturate(dot(n,h)), vh=saturate(dot(v,h));
    if(vh<=0 || nh<=0) return 0;
    float denom=(1-nh*nh)+a2*nh*nh;
    float D=a2/(M_PI_F*denom*denom);
    float spec=schlick(f0,vh)*D*smith(nv,a2)*smith(nl,a2)/(4*nv);
    float diffuse=(1-schlick(f0,nv))*(1-schlick(f0,nl))*nl/M_PI_F;
    return float4(color*diffuse+spec,prob*D*nh/(4*vh)+(1-prob)*nl/M_PI_F);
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
    uint2 gid [[thread_position_in_grid]]) {
    if(gid.x>=config.x || gid.y>=config.y) return;
    uint idx=gid.y*config.x+gid.x;
    bool adaptive=(config.z>>31)!=0;
    bool progressive=(config.z&0x40000000u)!=0;
    uint samples=config.z&0xfffu;
    uint pixelKey=idx^sampleHash((config.z>>12)&0xffffu);
    float4 pixelSum=output[idx];
    float4 stats=0;
    if(adaptive){
        stats=statistics[idx];
        if(stats.w==2) return; // Already scaled on convergence.
    }
    uint count=batch.x;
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
        r.min_distance=eps;
        r.max_distance=1e8f;
        float3 throughput=1, sum=0;
        float prevPdf=0;
        bool spectral=false;
        for(uint depth=0;depth<22;depth++){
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
            if(emitter>=0){
                device const float4 *l=lights+4*emitter;
                float balance=prevPdf>0 ? prevPdf/(prevPdf+panelPdf(l,r.direction,distance*distance)) : 1;
                sum+=throughput*l[3].xyz*balance;
                break;
            }
            prevPdf=0;
            if(missed&&!floorHit){sum+=throughput*tent(r.direction,camera[3].w)*env;break;}
            float3 p=r.origin+distance*r.direction;
            float3 n=float3(0,0,1);
            float4 material=float4(.95f,.94f,.92f,0);
            float4 properties=float4(1,1.5f,0,0);
            bool entering=true;
            if(!floorHit){
                uint i=hit.primitive_id*3;
                float2 uv=hit.triangle_barycentric_coord;
                n=normalize(normals[i].xyz*(1-uv.x-uv.y)+normals[i+1].xyz*uv.x+normals[i+2].xyz*uv.y);
                entering=dot(n,r.direction)<0;
                if(!entering)n=-n;
                uint m=2*uint(vertices[i].w);
                material=materials[m];
                properties=materials[m+1];
            }
            if(material.w<.5f){
                float rough=max(.04f,properties.x);
                float a2=rough*rough*rough*rough;
                float f0=(properties.y-1)/(properties.y+1);
                f0*=f0;
                float3 v=-r.direction;
                float f=schlick(f0,dot(n,v));
                float albedo=max(material.x,max(material.y,material.z));
                float prob=clamp(f/max(.001f,f+(1-f)*albedo),.1f,.9f);
                for(uint j=0;j<config.w;j++){
                    device const float4 *l=lights+4*j;
                    float3 delta=l[0].xyz-p+l[1].xyz*l[0].w*(2*random01(seed)-1)+l[2].xyz*l[1].w*(2*random01(seed)-1);
                    float d2=dot(delta,delta);
                    if(d2<=4*eps*eps) continue;
                    ray vis;
                    vis.origin=p;
                    vis.direction=delta*rsqrt(d2);
                    vis.min_distance=eps;
                    vis.max_distance=sqrt(d2)-eps;
                    if(dot(n,vis.direction)<=0 || dot(cross(l[1].xyz,l[2].xyz),vis.direction)<=.00001f) continue;
                    if(delta.z<0 && p.z+delta.z<floorZ) continue;
                    if(shadow.intersect(vis,acceleration).type!=intersection_type::none) continue;
                    bool blocked=false;
                    for(uint k=0;k<config.w;k++)
                        if(k!=j && panelHit(vis,lights+4*k,vis.max_distance)<vis.max_distance){blocked=true;break;}
                    if(blocked) continue;
                    float4 bs=matte(material.xyz,n,v,vis.direction,a2,f0,prob);
                    float pdf=panelPdf(l,vis.direction,d2);
                    sum+=throughput*bs.xyz*l[3].xyz/(pdf+(depth<21 ? bs.w : 0));
                }
                if(depth==21) break;
                bool spec=random01(seed)<prob;
                float u=min(random01(seed),0x1.fffffep-1f);
                float c=spec?sqrt((1-u)/((1-u)+a2*u)):sqrt(u);
                float3 d=hemisphere(n,c,seed);
                if(spec) d=reflect(r.direction,d);
                float4 bs=matte(material.xyz,n,v,d,a2,f0,prob);
                if(bs.w<=0) break;
                prevPdf=bs.w;
                throughput*=bs.xyz/bs.w;
                r.direction=d;
            }else if(material.w<1.5f){
                throughput*=mix(material.xyz,float3(1),powr(1-saturate(-dot(n,r.direction)),5.f));
                r.direction=glossy(reflect(r.direction,n),n,properties.x,seed);
            }else{
                float ior=properties.y;
                // Three-band dispersion, stratified so neutral tones stay neutral.
                if(properties.z>0 && samples>=3){
                    uint channel=s%3;
                    ior+=properties.z*(float(channel)-1)*.5f;
                    if(!spectral){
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
                if(cosSq<=0 || random01(seed)<F)r.direction=reflect(r.direction,n);
                else {
                    r.direction=normalize(eta*r.direction+(eta*cosIn-sqrt(cosSq))*n);
                    throughput*=material.xyz;
                }
                r.direction=glossy(r.direction,n,properties.x,seed);
            }
            r.origin=p;
            if(depth>=4){
                float survival=clamp(max(throughput.x,max(throughput.y,throughput.z)),.05f,.95f);
                if(random01(seed)>=survival) break;
                throughput/=survival;
            }
        }
        count=s+1;
        pixelSum.xyz+=sum;
        if(!adaptive) continue;
        // RGB Welford M2 across dispatches. Negative w requires the full
        // sequence because spectral channels have unequal sample weights.
        if(spectral && samples%3!=0) stats.w=-1;
        float3 mean=pixelSum.xyz/float(count), delta=sum-mean;
        if(s) stats.xyz+=delta*delta*(float(count)/float(s));
        if(count%24!=0 || stats.w<0) continue;
        float3 tol=.002f+.03f*mean;
        bool confident=all(9*stats.xyz<=tol*tol*float(count)*float(s));
        if(confident && stats.w>0){
            stats.w=2;
            pixelSum.xyz*=float(samples)/float(count);
            break;
        }
        stats.w=confident?1.f:0.f;
    }
    if(adaptive) statistics[idx]=stats;
    output[idx]=float4(pixelSum.xyz,float(count));
}
