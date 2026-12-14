import * as T from 'three'

// The sky and ocean share one world-space sun direction.
export function coast(world: T.Scene) {
  const time = { value: 0 }
  const sun = { value: new T.Vector3(0.29, 1, 0.116).normalize() }
  const sky = new T.Mesh(
    new T.SphereGeometry(450, 48, 32),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: { sun },
      vertexShader: `varying vec3 v; void main(){v=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `uniform vec3 sun;varying vec3 v;
 void main(){
 vec3 d=normalize(v);
 float z=max(0.,d.z),dist=length(d-sun);
 vec3 c=mix(vec3(1.,.65,.45),vec3(.94,.39,.44),smoothstep(0.,.20,z));
 c=mix(c,vec3(.22,.25,.55),smoothstep(.12,.52,z));
 c=mix(c,vec3(.035,.09,.26),smoothstep(.47,.97,z));
 c+=vec3(.30,.22,.05)*exp(-5.*dist);
 c=mix(c,vec3(1.,.97,.69),1.-smoothstep(.087,.089,dist));
 gl_FragColor=vec4(c,1.);
 }`,
    }),
  )
  sky.renderOrder = -3
  world.add(sky)
  const sea = new T.Mesh(
    new T.PlaneGeometry(900, 900),
    new T.ShaderMaterial({
      uniforms: { time, sun },
      vertexShader: `varying vec3 p; void main(){p=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
      fragmentShader: `uniform float time;uniform vec3 sun;varying vec3 p;
 float hash(vec2 q){return fract(sin(dot(q,vec2(127.1,311.7)))*43758.5453);}
 void main(){
 vec3 d=normalize(p-cameraPosition);
 vec2 q=p.xy*vec2(.59,2.9);
 q.x+=8.*hash(vec2(floor(q.y),1.))+sin(q.y*.71+time*.31);
 float wave=hash(floor(q+vec2(time*.48,0.)));
 wave=.5+(wave-.5)*(1.-smoothstep(20.,110.,length(p-cameraPosition)));
 float n=sin(p.y*.8+time*1.4+p.x*.17)+sin(p.x*.56-p.y*.28+time);
 vec3 c=mix(vec3(.036,.23,.36),vec3(.09,.67,.71),clamp(.44+.095*n+.11*wave,0.,1.));
 float range=length(p-cameraPosition);
 float line=abs(d.x-sun.x+.035*n+.11*(wave-.5));
 float sparkle=smoothstep(.77,.96,wave);
 c+=vec3(.27,.28,.23)*sparkle;
 c=mix(c,vec3(1.,.64,.41),.7*smoothstep(12.,160.,range));
 c=mix(c,vec3(1.,.89,.55),exp(-line*7.)*(.19+.7*wave));
 c+=vec3(.63,.46,.26)*sparkle*exp(-line*3.);
 c=mix(c,vec3(1.,.68,.52),smoothstep(95.,245.,range));
 gl_FragColor=vec4(c,1.);}`,
    }),
  )
  world.add(sea)
  world.fog = new T.FogExp2(0xffac89, 0.0082)
  const hemi = new T.HemisphereLight(0xffebff, 0xb4e5ff, 1.95)
  const key = new T.DirectionalLight(0xffdeb1, 2.24)
  key.position.set(-20, -45, 60)
  world.add(hemi, key)
  const cloud = new T.InstancedMesh(
    new T.DodecahedronGeometry(1),
    new T.MeshBasicMaterial({ color: 0xffccac, fog: false }),
    64,
  )
  const m = new T.Matrix4()
  for (let i = 0; i < 64; i++) {
    const a = Math.floor(i / 4) * 0.43 - 3.2,
      j = i % 4
    m.makeScale(24 + j * 3, 23, 3 + 6 * Math.sin(j)).setPosition(
      Math.sin(a) * 315 + 20 * j,
      Math.cos(a) * 315,
      40 + 21 * Math.cos(i - j),
    )
    cloud.setMatrixAt(i, m)
  }
  world.add(cloud)
  return (p: T.Vector3, t: number) => {
    sky.position.copy(p)
    cloud.position.copy(p)
    sea.position.set(p.x, p.y, 0)
    time.value = t
  }
}
