// Camera and light use coordinates relative to the camera target. Row scales map
// millimetres to clip space, with depth centered at the camera target.
struct Shot {
    right: vec4f, up: vec4f, forward: vec4f,
    light_right: vec4f, light_up: vec4f, light_forward: vec4f,
    radiance: vec4f,
}
@group(0) @binding(0) var<uniform> shot: Shot;
@group(0) @binding(1) var shadow: texture_depth_2d;
@group(0) @binding(2) var compare: sampler_comparison;

struct Mesh {
    @location(0) p: vec3f, @location(1) n: vec3f,
    @location(2) x: vec4f, @location(3) y: vec4f, @location(4) z: vec4f,
    @location(5) origin: vec4f, @location(6) material: vec4f,
}
fn position(m: Mesh) -> vec3f {
    return m.origin.xyz + m.x.xyz*(m.x.w*m.p.x) + m.y.xyz*(m.y.w*m.p.y) + m.z.xyz*(m.z.w*m.p.z);
}
fn project(p: vec3f, x: vec4f, y: vec4f, z: vec4f) -> vec4f {
    return vec4f(dot(p,x.xyz)*x.w, dot(p,y.xyz)*y.w, 0.5+dot(p,z.xyz)*z.w, 1.);
}
@vertex fn depth(m: Mesh) -> @builtin(position) vec4f {
    return project(position(m), shot.light_right, shot.light_up, shot.light_forward);
}
struct Surface {
    @builtin(position) screen: vec4f,
    @location(0) normal: vec3f,
    @location(1) light: vec3f,
    @location(2) material: vec4f,
    @location(3) specular: f32,
}
@vertex fn surface(m: Mesh) -> Surface {
    var s: Surface;
    let p=position(m);
    s.screen=project(p, shot.right, shot.up, shot.forward);
    s.light=project(p, shot.light_right, shot.light_up, shot.light_forward).xyz;
    let n = m.x.xyz*(m.n.x/m.x.w) + m.y.xyz*(m.n.y/m.y.w) + m.z.xyz*(m.n.z/m.z.w);
    s.normal=n*inverseSqrt(max(dot(n,n),1e-30));
    s.material=m.material;
    s.specular=m.origin.w;
    return s;
}
@fragment fn shade(s: Surface) -> @location(0) vec4f {
    let n=s.normal*inverseSqrt(max(dot(s.normal,s.normal),1e-20));
    let diffuse=max(-dot(n,shot.light_forward.xyz),0.);
    let h=-shot.forward.xyz-shot.light_forward.xyz;
    let half_vector=h*inverseSqrt(max(dot(h,h),1e-20));
    let spec=pow(max(dot(n,half_vector),0.),8.+80.*(1.-s.material.w))*s.specular;
    let lit=s.material.rgb*(0.28+0.1*n.z+0.83*diffuse*shot.radiance.rgb)+vec3f(spec);
    let uv=s.light.xy*vec2f(0.5,-0.5)+vec2f(0.5);
    var visibility=1.;
    if all(uv>vec2f(0.002)) && all(uv<vec2f(0.998)) {
        var sum=0.;
        let texel=1./vec2f(textureDimensions(shadow));
        for(var i=-1;i<=1;i++){
            for(var j=-1;j<=1;j++){
                sum+=textureSampleCompareLevel(shadow,compare,uv+vec2f(f32(i),f32(j))*texel,s.light.z);
            }
        }
        visibility=mix(0.595,1.,sum/9.);
    }
    let rgb=clamp(lit*shot.radiance.w,vec3f(0.),vec3f(1.));
    let srgb=select(1.055*pow(rgb,vec3f(1./2.4))-0.055,12.92*rgb,rgb<=vec3f(0.0031308));
    return vec4f(srgb*visibility,1.);
}
