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
inline float saturate(float x) { return std::clamp(x,0.f,1.f); }
inline float smoothstep(float a,float b,float x) {
    float u=saturate((x-a)/(b-a));
    return u*u*(3-2*u);
}
#endif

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
