// Shared CPU and Metal scattering. V is a three-channel vector.
#ifdef __METAL_VERSION__
using V = float3;
inline V unit(V v) { return normalize(v); }
#else
using std::atan2;
using std::clamp;
using std::abs;
using std::cos;
using std::sin;
using std::sqrt;
using std::pow;
inline float saturate(float x) { return std::clamp(x,0.f,1.f); }
inline float smoothstep(float a,float b,float x) {
    float u=saturate((x-a)/(b-a));
    return u*u*(3-2*u);
}
#endif

// Grain smaller than the pixel footprint cannot be resolved. Keep pigment
// changes protected at every scale, including subpixel color transitions.
inline bool resolvedGrain(float scale, float pigment, float pixelWidth) {
    return pigment > 0 || scale >= pixelWidth;
}

// A guide normally stores normal, depth, signed material and variance.
// When two matte materials share a pixel, reuse the invalidated normal
// for both IDs and the first material's sample count. Negative depth
// distinguishes this case from a miss, texture or unsupported mixture.
#ifdef __METAL_VERSION__
inline void recordPrimary(device float *g, U index, V n, float depth, float id) {
#else
inline void recordPrimary(float *g, U index, V n, float depth, float id) {
#endif
    if (!index) {
        g[0]=n.x; g[1]=n.y; g[2]=n.z; g[3]=depth; g[4]=id;
    } else if (g[3]<0) {
        if (id==g[0]) g[2]+=1;
        else if (id!=g[1]) g[3]=0;
    } else if (g[4]!=id) {
        if (g[4]>0 && id>0) {
            g[0]=g[4]; g[1]=id; g[2]=float(index); g[3]=-1;
        }
        g[4]=0;
    } else if (id>0 && dot(n,V{g[0],g[1],g[2]})<.95f) {
        g[4]=0;
    }
}

// Beer-Lambert transmittance for a segment inside a homogeneous solid.
// Keep reference RGB and distance separate to avoid rounding to white for
// weak absorption or underflow to black for sub-millimetre reference lengths.
struct Absorber {
    V color;
    float reference;
};
inline V transmitted(Absorber medium,float distance) {
    float t=distance/medium.reference;
    return V{pow(medium.color.x,t),pow(medium.color.y,t),pow(medium.color.z,t)};
}

// Avoid amplifying noise on bright multi-bounce paths. Below 1/8 throughput,
// roulette restores the peak surviving weight to 1/8 (or less for dim tails).
// Both integrators also enforce a finite bounce limit.
inline float pathSurvival(float peakWeight) {
    return clamp(8.f*peakWeight,.05f,1.f);
}

inline float schlick(float f0,float c) {
    float x=1-saturate(c);
    return f0+(1-f0)*x*x*x*x*x;
}
inline float dielectricF0(float ior) {
    float f=(ior-1)/(ior+1);
    return f*f;
}
inline V conductorFresnel(V color,float cosine) {
    return color+(V{1,1,1}-color)*schlick(0,cosine);
}
inline float smith(float c,float a2) {
    return 2*c/(c+sqrt(a2+(1-a2)*c*c));
}

// Sample the GGX normals visible from the viewing direction. Stretch
// into a hemisphere, project a disk onto it, and undo the stretch.
inline V visibleNormal(V n,V view,float alpha,float u,float v) {
    float nv=saturate(dot(n,view));
    V stretched=unit(view*alpha+n*((1-alpha)*nv));
    float z=saturate(dot(stretched,n));
    V side=abs(z)<.99999f ? unit(cross(n,stretched))
                          : unit(cross(abs(stretched.z)<.99f?V{0,0,1}:V{1,0,0},stretched));
    float radius=sqrt(u), angle=6.28318530718f*v;
    float x=radius*cos(angle), y=radius*sin(angle);
    float blend=.5f*(1+z);
    y=(1-blend)*sqrt(saturate(1-x*x))+blend*y;
    V h=side*x+cross(stretched,side)*y+stretched*sqrt(saturate(1-x*x-y*y));
    float height=dot(n,h);
    return unit((h-n*height)*alpha+n*saturate(height));
}

// BSDF times incident cosine and mixture density in solid angle.
// The panel estimator and the sampled continuation must use the same PDF.
struct Eval { V value; float pdf; };
inline Eval reflection(V color,bool conductor,V n,V view,V l,float a2,float f0,float prob) {
    const float invPi=0.31830988618f;
    float nv=dot(n,view), nl=dot(n,l);
    if(nv<=0 || nl<=0) return {V{0,0,0},0};
    V h=unit(view+l);
    float nh=saturate(dot(n,h)), vh=saturate(dot(view,h));
    if(vh<=0 || nh<=0) return {V{0,0,0},0};
    float denom=(1-nh*nh)+a2*nh*nh;
    float D=invPi*a2/(denom*denom);
    // The visible-normal distribution cancels the reflection Jacobian.
    float pdf=D*smith(nv,a2)/(4*nv);
    float spec=pdf*smith(nl,a2);
    if(conductor) return {conductorFresnel(color,vh)*spec,pdf};
    float diffuse=(1-schlick(f0,nv))*(1-schlick(f0,nl))*nl*invPi;
    return {color*diffuse+V{1,1,1}*(schlick(f0,vh)*spec),prob*pdf+(1-prob)*nl*invPi};
}

inline V tent(V d,float yaw) {
    float theta=atan2(d.y,d.x)-yaw;
    float k=cos(5*theta+.65f*d.z)+.53f*sin(9*theta);
    float silk=smoothstep(-.05f,.09f,k);
    float strip=smoothstep(.95f,.982f,cos(7*theta-.62f));
    float horizon=smoothstep(.025f,.10f,abs(d.z+.1f));
    float wall=.018f+(.68f*silk+2.f*strip)*horizon;
    float band=smoothstep(.28f,.49f,d.z)*(1-smoothstep(.6f,.72f,d.z));
    wall=wall*(1-band)+(.32f+.17f*cos(theta)*sqrt(saturate(1-d.z*d.z)))*band;
    float sky=smoothstep(.71f,.88f,d.z);
    return V{.98f,1.f,1.04f}*(wall*(1-sky))+V{.48f,.48f,.48f}*sky;
}

// Cubic value noise and its analytic gradient in lattice coordinates.
// The shader never consumes path RNG dimensions or changes the geometric normal.
#ifndef __METAL_VERSION__
using std::floor;
#endif
struct GrainField { float value; V gradient; };
inline float grainCorner(U key) {
    return float(sampleHash(key)>>8)*(2.f/16777216.f)-1.f;
}
inline GrainField grainField(V p) {
    V cell={floor(p.x),floor(p.y),floor(p.z)};
    V t=p-cell;
    V u=t*t*(V{3,3,3}-t*2.f);
    V du=t*(V{1,1,1}-t)*6.f;
    const U X=0x8da6b343u,Y=0xd8163841u,Z=0xcb1ab31fu;
    U k=U(int(cell.x))*X+U(int(cell.y))*Y+U(int(cell.z))*Z;
    float a=grainCorner(k), b=grainCorner(k+X), c=grainCorner(k+Y), d=grainCorner(k+X+Y);
    float e=grainCorner(k+Z), f=grainCorner(k+Z+X), g=grainCorner(k+Z+Y), h=grainCorner(k+Z+X+Y);
    float ab=a+(b-a)*u.x, cd=c+(d-c)*u.x, ef=e+(f-e)*u.x, gh=g+(h-g)*u.x;
    float bottom=ab+(cd-ab)*u.y, top=ef+(gh-ef)*u.y;
    float dx=(b-a)*(1-u.y)+(d-c)*u.y, dx1=(f-e)*(1-u.y)+(h-g)*u.y;
    V slope={dx+(dx1-dx)*u.z,(cd-ab)*(1-u.z)+(gh-ef)*u.z,top-bottom};
    return {bottom+(top-bottom)*u.z,slope*du};
}

struct GrainSurface { V normal,color; float roughness; };
inline GrainSurface surfaceGrain(V p,V n,V geometry,V view,V color,float roughness,V settings,float bump) {
    V q=p*(1.f/settings.x);
    GrainField fine=grainField(q);
    float broad=grainField(q*.18f+V{12,33,7}).value;
    float gain=1.f+settings.y*(.65f*fine.value+.35f*broad);
    V tint=color*gain;
    float finish=saturate(roughness+settings.z*(.5f*broad-.5f*fine.value));
    if(bump>0){
        V tangent=fine.gradient-n*dot(n,fine.gradient);
        V candidate=unit(n-tangent*bump);
        if(dot(candidate,geometry)>0 && dot(candidate,view)>0) n=candidate;
    }
    return {n,V{saturate(tint.x),saturate(tint.y),saturate(tint.z)},finish};
}

// Sample a circular entrance pupil around the orthographic chief ray.
// All samples for one image point meet on the plane perpendicular to forward.
inline V lensOffset(V right,V up,float radius,float u,float v) {
    float angle=6.28318530718f*v;
    return (right*cos(angle)+up*sin(angle))*(radius*sqrt(u));
}
