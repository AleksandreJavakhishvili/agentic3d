#include <metal_stdlib>
#include <metal_raytracing>
using namespace metal;
using namespace metal::raytracing;

float random01(thread uint& state) {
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

float3 glossy(float3 d,float3 n,float roughness,thread uint& state) {
    if(roughness<.008f) return d;
    float3 tangent=normalize(cross(d,abs(d.z)<.98f?float3(0,0,1):float3(1,0,0)));
    float a=6.2831853f*random01(state);
    float u=random01(state);
    float radius=min(1.f,roughness*roughness*sqrt(u/max(.0001f,1-u)));
    float3 sampleDir=normalize(d+radius*(tangent*cos(a)+cross(d,tangent)*sin(a)));
    return dot(d,n)*dot(sampleDir,n)>0?sampleDir:d;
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
    uint2 gid [[thread_position_in_grid]]) {
    if(gid.x>=config.x || gid.y>=config.y) return;
    uint idx=gid.y*config.x+gid.x;
    float3 sum=0;
    intersector<triangle_data> nearest,shadow;
    shadow.accept_any_intersection(true);
    float env=camera[2].w;
    float eps=max(.000003f,camera[1].w*.000005f);
    float floorZ=camera[0].w-eps;
    for(uint s=batch.x;s<batch.x+batch.y;s++){
        uint seed=idx*3458249u+s*1013904223u+127u;
        float2 pixel=float2(gid)+float2(random01(seed),random01(seed))-float2(config.xy)*.5f;
        ray r;
        r.origin=camera[0].xyz+(camera[1].xyz*pixel.x-camera[2].xyz*pixel.y)*camera[1].w/float(config.y);
        r.direction=camera[3].xyz;
        r.min_distance=eps;
        r.max_distance=1e8f;
        float3 throughput=1;
        bool spectral=false;
        for(uint depth=0;depth<22;depth++){
            auto hit=nearest.intersect(r,acceleration);
            bool missed=hit.type==intersection_type::none;
            float distance=missed?1e8f:hit.distance;
            float floorT=r.direction.z<-.00001f?(floorZ-r.origin.z)/r.direction.z:1e9f;
            bool floorHit=floorT>0&&floorT<distance;
            if(floorHit)distance=floorT;
            // Visible luminous panels in reflected and transmitted rays.
            float3 emission=0;
            if(depth>0)for(uint j=0;j<config.w;j++){
                device const float4 *l=lights+4*j;
                float3 front=cross(l[2].xyz,l[1].xyz);
                float angle=dot(r.direction,front);
                if(angle>=-.00001f)continue;
                float t=dot(l[0].xyz-r.origin,front)/angle;
                if(t<=eps||t>=distance)continue;
                float3 p=r.origin+t*r.direction-l[0].xyz;
                if(abs(dot(p,l[1].xyz))<=l[0].w && abs(dot(p,l[2].xyz))<=l[1].w){
                    emission=l[3].xyz;
                    distance=t;
                }
            }
            if(any(emission>0)){sum+=throughput*emission;break;}
            if(missed&&!floorHit){sum+=throughput*tent(r.direction,camera[3].w)*env;break;}
            float3 p=r.origin+distance*r.direction;
            float3 n=float3(0,0,1);
            float4 material=float4(.95f,.94f,.92f,0);
            float4 properties=0;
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
                float3 diffuse=env*float3(.17f,.17f,.175f);
                for(uint j=0;j<config.w;j++){
                    device const float4 *l=lights+4*j;
                    float3 delta=l[0].xyz-p+l[1].xyz*l[0].w*(2*random01(seed)-1)+l[2].xyz*l[1].w*(2*random01(seed)-1);
                    float d2=max(dot(delta,delta),1e-8f);
                    ray vis;
                    vis.origin=p;
                    vis.direction=delta*rsqrt(d2);
                    vis.min_distance=eps;
                    vis.max_distance=sqrt(d2)-eps;
                    float weight=saturate(dot(n,vis.direction))*saturate(dot(cross(l[1].xyz,l[2].xyz),vis.direction));
                    if(weight<=0||vis.max_distance<=eps)continue;
                    if(shadow.intersect(vis,acceleration).type==intersection_type::none)
                        diffuse+=l[3].xyz*(weight*4*l[0].w*l[1].w/(M_PI_F*d2));
                }
                if(floorHit && depth>0)diffuse*=.3f;
                sum+=throughput*material.xyz*diffuse;
                break;
            }
            if(material.w<1.5f){
                throughput*=mix(material.xyz,float3(1),powr(1-saturate(-dot(n,r.direction)),5.f));
                r.direction=glossy(reflect(r.direction,n),n,properties.x,seed);
            }else{
                float ior=properties.y;
                // Three-band dispersion, stratified so neutral tones stay neutral.
                if(properties.z>0 && config.z>=3){
                    uint channel=s%3;
                    ior+=properties.z*(float(channel)-1)*.5f;
                    if(!spectral){
                        float weight=float(config.z)/float((config.z+2-channel)/3);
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
        }
    }
    output[idx]+=float4(sum,0);
}
