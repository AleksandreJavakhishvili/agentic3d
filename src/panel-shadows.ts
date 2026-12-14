import * as T from 'three'
import type { Scene } from './types.js'

type Light = Scene['lights'][string]

// Each zero-intensity spot supplies a perspective depth map and shadow coordinates.
// Apply its visibility only to the corresponding LTC panel, before summing lights.
// The two lists preserve insertion order within their respective light types.
function shadowChunk(indices: number[]) {
  const source = T.ShaderChunk.lights_fragment_begin
  const read = 'rectAreaLight = rectAreaLights[ i ];'
  if (!source.includes(read)) throw Error('Unsupported Three.js rectangular light shader')
  const checks = indices
    .map(
      (panel, map) => `
 #if ( UNROLLED_LOOP_INDEX == ${panel} )
   spotLightShadow = spotLightShadows[ ${map} ];
   if ( receiveShadow && vSpotLightCoord[ ${map} ].w > 0.0 )
     rectAreaLight.color *= getShadow( spotShadowMap[ ${map} ], spotLightShadow.shadowMapSize,
       spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius,
       vSpotLightCoord[ ${map} ] );
 #endif`,
    )
    .join('\n')
  return source.replace(
    read,
    read + '\n#if defined( USE_SHADOWMAP ) && NUM_SPOT_LIGHT_SHADOWS > 0\n' + checks + '\n#endif\n',
  )
}

function positionMap(spot: T.SpotLight, light: Light) {
  spot.position.fromArray(light.position)
  spot.target.position.fromArray(light.target ?? [0, 0, 0])
  const distance = spot.position.distanceTo(spot.target.position)
  // A track can cross the panel target between valid keys. Avoid a singular projection.
  spot.shadow.intensity = distance > 0 ? (light.previewShadow?.strength ?? 0.8) : 0
  if (distance === 0) return
  spot.distance = distance * 20
  spot.shadow.camera.near = distance * 0.025
  spot.shadow.normalBias = distance * 0.0004
  spot.shadow.camera.updateProjectionMatrix()
}

export function panelShadows(
  renderer: T.WebGLRenderer,
  world: T.Scene,
  scene: Scene,
  meshes: Iterable<T.Mesh>,
) {
  const selected = Object.entries(scene.lights).flatMap(([name, light], index) => {
    const options = light.previewShadow
    if (!options) return []
    const spot = new T.SpotLight(0xffffff, 0, 0, Math.PI / 3)
    spot.castShadow = true
    const size = options.resolution ?? 1024
    spot.shadow.mapSize.set(size, size)
    spot.shadow.radius = options.radius ?? 2
    spot.shadow.bias = -0.000015
    positionMap(spot, light)
    world.add(spot, spot.target)
    return [{ name, index, spot }]
  })
  if (!selected.length) return
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const indices = selected.map((item) => item.index)
  const chunk = shadowChunk(indices)
  const key = 'panel-shadows/' + indices.join(',')
  for (const mesh of meshes) {
    if (!(mesh.material instanceof T.MeshStandardMaterial)) continue
    mesh.castShadow = mesh.receiveShadow = true
    mesh.material.customProgramCacheKey = () => key
    mesh.material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_begin>', chunk)
    }
  }
  return {
    update(shot: Pick<Scene, 'lights'>) {
      for (const { spot, name } of selected) positionMap(spot, shot.lights[name])
    },
    dispose() {
      for (const { spot } of selected) {
        world.remove(spot, spot.target)
        spot.dispose()
      }
    },
  }
}
