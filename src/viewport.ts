import { panelShadows } from './panel-shadows.js'
import type { Pose } from './clip.js'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'
import { panels, updatePanel, viewportExposure } from './optics.js'
import type { Frame, Material } from './types.js'

// Vertical silk panels, black flags and a warm floor in a Z-up studio.
// Three prefilters this panorama for rough metals. Gems sample it directly.
function studioMap() {
  const width = 1024,
    height = width / 2
  const pixels = new Uint16Array(width * height * 4)
  const half = THREE.DataUtils.toHalfFloat
  const smooth = THREE.MathUtils.smoothstep
  let offset = 0
  for (let j = 0; j < height; j++) {
    const latitude = Math.PI * ((j + 0.5) / height - 0.5)
    const y = Math.sin(latitude),
      radius = Math.cos(latitude)
    for (let i = 0; i < width; i++) {
      const longitude = 2 * Math.PI * ((i + 0.5) / width - 0.5)
      const x = radius * Math.cos(longitude),
        z = radius * Math.sin(longitude)
      const angle = Math.atan2(y, x)
      const flags = Math.cos(5 * angle + 0.7 * z) + 0.55 * Math.sin(9 * angle)
      const silk = smooth(flags, -0.25, 0.06) * (0.9 + 0.48 * Math.sin(3 * angle + z))
      const strip = smooth(Math.cos(7 * angle - 0.6), 0.945, 0.99)
      const floor = 1 - smooth(z, -0.54, -0.32)
      const ceiling = smooth(z, 0.72, 0.81)
      const overhead = smooth(z, 0.37, 0.58) * (1 - smooth(z, 0.58, 0.66)) * (1 + 0.82 * x)
      const wall = (0.025 + silk + 4 * strip) * smooth(Math.abs(z + 0.08), 0.025, 0.095)
      const light =
        wall * (1 - floor - ceiling) + floor * (0.69 + 0.47 * x) + ceiling * (2 + x) + overhead
      pixels[offset++] = half(light * (1 + 0.04 * floor))
      pixels[offset++] = half(light)
      pixels[offset++] = half(light * (1.04 - 0.11 * floor))
      pixels[offset++] = half(1)
    }
  }
  const map = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType)
  map.mapping = THREE.EquirectangularReflectionMapping
  map.wrapS = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}

// Store each triangle as an origin and two edges, shared by all instances of a cut.
function facets(geometry: THREE.BufferGeometry) {
  const positions = geometry.getAttribute('position')
  const index = geometry.index
  const count = (index?.count ?? positions.count) / 3
  const data = new Float32Array(count * 12)
  const origin = new THREE.Vector3(),
    vertex = new THREE.Vector3()
  for (let i = 0; i < count * 3; i++) {
    vertex.fromBufferAttribute(positions, index?.getX(i) ?? i)
    if (i % 3 === 0) origin.copy(vertex)
    else vertex.sub(origin)
    vertex.toArray(data, i * 4)
  }
  const texture = new THREE.DataTexture(data, 3, count, THREE.RGBAFormat, THREE.FloatType)
  texture.needsUpdate = true
  return texture
}

function lighting(scene: THREE.Scene, frame: Frame) {
  const yaw = THREE.MathUtils.degToRad(frame.scene.environment?.yaw ?? 0)
  scene.environmentRotation.z = yaw
  scene.environmentIntensity = frame.scene.environment?.strength ?? 1
  const emitters = panels(frame.scene).map((light) => {
    const panel = new THREE.RectAreaLight()
    updatePanel(panel, light)
    scene.add(panel)
    return {
      panel,
      center: panel.position,
      right: new THREE.Vector4(...light.right.toArray(), light.size / 2),
      up: new THREE.Vector4(...light.up.toArray(), light.height / 2),
      emission: light.radiance,
    }
  })
  return {
    emitters: { value: emitters },
    // Match Three's inverse environment rotation when sampling in world space.
    worldToStudio: { value: new THREE.Matrix3().makeRotation(-yaw) },
    strength: { value: scene.environmentIntensity },
  }
}

function diamond(
  material: Material,
  cut: THREE.DataTexture,
  studio: THREE.Texture,
  lights: ReturnType<typeof lighting>,
) {
  return new THREE.ShaderMaterial({
    defines: { PANEL_COUNT: lights.emitters.value.length },
    uniforms: {
      ...lights,
      cut: { value: cut },
      studio: { value: studio },
      tint: { value: new THREE.Color(material.color) },
      ior: { value: material.ior ?? 2.417 },
      blur: { value: material.roughness * 7 },
    },
    vertexShader: `
      varying vec3 localPoint;
      varying vec3 worldPoint;
      void main() {
        localPoint = position;
        worldPoint = (modelMatrix * vec4(position, 1.)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      #include <common>
      uniform sampler2D cut, studio;
      uniform vec3 tint;
      uniform float ior, blur;
      uniform mat4 modelMatrix;
      varying vec3 localPoint, worldPoint;

      uniform mat3 worldToStudio;
      uniform float strength;
      #if PANEL_COUNT > 0
        struct Panel {
          vec3 center;
          vec4 right;
          vec4 up;
          vec3 emission;
        };
        uniform Panel emitters[PANEL_COUNT];
      #endif

      vec3 radiance(vec3 origin, vec3 d) {
        #if PANEL_COUNT > 0
          float nearest = 1e10;
          vec3 light = vec3(0.);
          for (int i = 0; i < PANEL_COUNT; ++i) {
            Panel panel = emitters[i];
            vec3 normal = cross(panel.up.xyz, panel.right.xyz);
            float angle = dot(d, normal);
            if (angle >= -1e-5) continue;
            vec3 offset = origin - panel.center;
            float t = -dot(offset, normal) / angle;
            if (t <= .0001 || t >= nearest) continue;
            vec3 hit = offset + t*d;
            if (abs(dot(hit, panel.right.xyz)) > panel.right.w ||
                abs(dot(hit, panel.up.xyz)) > panel.up.w) continue;
            nearest = t;
            light = panel.emission;
          }
          if (nearest < 1e10) return light;
        #endif
        return strength * textureLod(studio, equirectUv(normalize(worldToStudio*d)), blur).rgb;
      }

      // Moller-Trumbore intersection in mesh coordinates, refraction in world space.
      vec3 nextFace(inout vec3 p, vec3 d) {
        float nearest = 1e10;
        vec3 normal = vec3(0.);
        for (int i = 0; i < textureSize(cut, 0).y; ++i) {
          vec3 a = texelFetch(cut, ivec2(0,i), 0).xyz;
          vec3 b = texelFetch(cut, ivec2(1,i), 0).xyz;
          vec3 c = texelFetch(cut, ivec2(2,i), 0).xyz;
          vec3 h = cross(d,c);
          float det = dot(b,h);
          if (abs(det) < 1e-9) continue;
          vec3 s = p-a;
          float u = dot(s,h)/det;
          if (u < 0. || u > 1.) continue;
          vec3 q = cross(s,b);
          float v = dot(d,q)/det;
          float t = dot(c,q)/det;
          if (v >= 0. && u+v <= 1. && t > .0001 && t < nearest) {
            nearest = t;
            normal = cross(b,c);
          }
        }
        if (nearest < 1e10) p += nearest*d;
        return normal;
      }

      void main() {
        vec3 ray = -vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z);
        vec3 n = normalize(cross(dFdx(worldPoint), dFdy(worldPoint)));
        vec3 surface = radiance(worldPoint, reflect(ray,n));
        float f0 = pow((ior-1.)/(ior+1.), 2.);
        float fresnel = f0 + (1.-f0)*pow(clamp(1.+dot(ray,n),0.,1.),5.);
        vec3 p = localPoint;
        mat3 toLocal = inverse(mat3(modelMatrix));
        ray = refract(ray,n,1./ior);
        for (int bounce = 0; bounce < 5; ++bounce) {
          vec3 facet = nextFace(p, toLocal*ray);
          if (dot(facet,facet) == 0.) break;
          n = normalize(transpose(toLocal)*facet);
          if (dot(n,ray) > 0.) n = -n;
          vec3 outgoing = refract(ray,n,ior);
          if (dot(outgoing,outgoing) > 0.) {
            ray = outgoing;
            break;
          }
          ray = reflect(ray,n);
        }
        vec3 exitPoint = (modelMatrix * vec4(p, 1.)).xyz;
        gl_FragColor = vec4(mix(tint*radiance(exitPoint, ray), surface, fresnel), 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
}

// Bake once. Two mip levels give a tight contact edge and a broader penumbra.
function contactShadow(renderer: THREE.WebGLRenderer, scene: THREE.Scene, bounds: THREE.Box3) {
  const center = bounds.getCenter(new THREE.Vector3())
  const size = bounds.getSize(new THREE.Vector3())
  const r = Math.max(size.x, size.y, 0.01) * 0.75
  const top = new THREE.OrthographicCamera(-r, r, r, -r, 0, size.z + 2)
  top.position.set(center.x, center.y, bounds.max.z + 1)
  const mask = new THREE.WebGLRenderTarget(512, 512, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  })
  const white = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false })
  scene.overrideMaterial = white
  renderer.setRenderTarget(mask)
  renderer.render(scene, top)
  renderer.setRenderTarget(null)
  scene.overrideMaterial = null
  white.dispose()

  const plane = new THREE.PlaneGeometry(2 * r, 2 * r)
  const shade = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { mask: { value: mask.texture } },
    vertexShader: `
      varying vec2 coord;
      void main(){
        coord = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 coord;
      uniform sampler2D mask;
      void main(){
        float opacity = .22*textureLod(mask,coord,2.8).r
                      + .19*textureLod(mask,coord,4.6).r;
        gl_FragColor = vec4(.18,.14,.11,opacity);
      }`,
  })
  const shadow = new THREE.Mesh(plane, shade)
  shadow.position.set(center.x, center.y, bounds.min.z - 0.001)
  scene.add(shadow)
  return {
    shadow,
    dispose() {
      plane.dispose()
      shade.dispose()
      mask.dispose()
    },
  }
}

export function viewport(host: HTMLElement, frame: Frame) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = viewportExposure(frame.scene.exposure)
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;width:100%;height:100%'
  host.appendChild(canvas)

  const scene = new THREE.Scene()
  let view = frame.scene.camera
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.0001, 20000)
  camera.up.set(0, 0, 1)
  camera.position.fromArray(view.eye)
  const controls = new OrbitControls(camera, canvas)
  controls.target.fromArray(view.target)
  controls.update()
  controls.saveState()
  camera.updateMatrixWorld()

  const studio = studioMap()
  if (!('LTC_FLOAT_1' in THREE.UniformsLib)) RectAreaLightUniformsLib.init()
  const lights = lighting(scene, frame)
  const geometries = new Map<string, THREE.BufferGeometry>()
  const materials = new Map<string, THREE.Material>()
  const cuts = new Map<string, THREE.DataTexture>()
  const bounds = new THREE.Box3()
  const point = new THREE.Vector3()
  let fitting = false
  const meshes = new Map<string, THREE.Mesh>()
  for (const [name, instance] of Object.entries(frame.model.objects)) {
    const source = frame.model.meshes[instance.mesh]
    let geometry = geometries.get(instance.mesh)
    if (!geometry) {
      geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(source.positions, 3))
      if (source.indices.length) geometry.setIndex(source.indices)
      if (source.normals?.length)
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(source.normals, 3))
      else geometry.computeVertexNormals()
      geometries.set(instance.mesh, geometry)
    }
    const spec = frame.scene.materials[instance.material]
    const key = spec.kind === 'glass' ? instance.material + '/' + instance.mesh : instance.material
    let material = materials.get(key)
    if (!material) {
      // Bound per-pixel tracing work for dense, non-faceted meshes.
      const triangles = (geometry.index?.count ?? geometry.getAttribute('position').count) / 3
      if (spec.kind === 'glass' && triangles <= 512) {
        const cut = cuts.get(instance.mesh) ?? facets(geometry)
        cuts.set(instance.mesh, cut)
        material = diamond(spec, cut, studio, lights)
      } else {
        material = new THREE.MeshPhysicalMaterial({
          color: spec.color,
          roughness: spec.roughness,
          metalness: spec.kind === 'metal' ? 1 : 0,
          transmission: spec.kind === 'glass' ? 1 : 0,
          ior: spec.ior ?? 1.5,
        })
      }
      materials.set(key, material)
    }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.matrixAutoUpdate = false
    mesh.matrix.fromArray(instance.matrix)
    meshes.set(name, mesh)
    scene.add(mesh)
    const positions = geometry.getAttribute('position')
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrix)
      bounds.expandByPoint(point)
    }
  }

  const contact = bounds.isEmpty() ? undefined : contactShadow(renderer, scene, bounds)
  const shadows = panelShadows(renderer, scene, frame.scene, meshes.values())
  // Orbit and zoom change only the viewer camera. Keep the light maps until the next pose.
  if (shadows) {
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = true
  }
  scene.environment = studio
  renderer.setClearColor(0xedece9)
  const sphere = bounds.getBoundingSphere(new THREE.Sphere())
  const draw = () => renderer.render(scene, camera)
  const project = () => {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h) return
    const aspect = w / h
    // Background geometry can extend far outside the intended composition.
    // Maintain a square safe area on portrait screens.
    const half = fitting ? sphere.radius * 1.06 : view.span / 2
    camera.top = half / Math.min(1, aspect)
    camera.bottom = -camera.top
    camera.right = camera.top * aspect
    camera.left = -camera.right
    camera.updateProjectionMatrix()
    draw()
  }
  const resize = () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    project()
  }
  let follow = true
  controls.addEventListener('start', () => {
    follow = false
  })
  controls.addEventListener('change', draw)
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()
  return {
    pose(names: string[], sample?: Pose) {
      if (contact) contact.shadow.visible = !sample
      names.forEach((name, i) => {
        const mesh = meshes.get(name)!
        if (frame.scene.fibers?.[name]?.compressAgainst) {
          const geometry = mesh.geometry
          const position = geometry.getAttribute('position') as THREE.BufferAttribute
          position.set(
            sample?.positions?.[name] ?? frame.model.meshes[frame.model.objects[name].mesh].positions,
          )
          position.needsUpdate = true
          geometry.computeVertexNormals()
          geometry.computeBoundingSphere()
        }
        mesh.matrix.fromArray(sample ? sample.matrices[i] : frame.model.objects[name].matrix)
        mesh.matrixWorldNeedsUpdate = true
      })
      const shot = sample ?? frame.scene
      renderer.toneMappingExposure = viewportExposure(shot.exposure)
      if (shadows) {
        shadows.update(shot)
        renderer.shadowMap.needsUpdate = true
      }
      panels(shot).forEach((light, i) => {
        const e = lights.emitters.value[i]
        updatePanel(e.panel, light)
        e.emission.copy(light.radiance)
        e.right.set(...light.right.toArray(), light.size / 2)
        e.up.set(...light.up.toArray(), light.height / 2)
      })
      view = shot.camera
      if (follow) {
        camera.position.fromArray(view.eye)
        controls.target.fromArray(view.target)
        camera.lookAt(controls.target)
        project()
      } else draw()
    },
    reset() {
      follow = true
      fitting = false
      controls.reset()
      camera.position.fromArray(view.eye)
      controls.target.fromArray(view.target)
      controls.update()
      camera.far = 20000
      resize()
    },
    fit() {
      if (!(sphere.radius > 0)) return
      follow = false
      fitting = true
      const axis = camera.position.clone().sub(controls.target).normalize()
      controls.target.copy(sphere.center)
      camera.position.copy(sphere.center).addScaledVector(axis, 2 * sphere.radius + 1)
      camera.zoom = 1
      camera.far = 4 * sphere.radius + 2
      controls.update()
      resize()
    },
    dispose() {
      observer.disconnect()
      controls.removeEventListener('change', draw)
      controls.dispose()
      shadows?.dispose()
      contact?.dispose()
      for (const resource of [...geometries.values(), ...materials.values(), ...cuts.values(), studio])
        resource.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}
