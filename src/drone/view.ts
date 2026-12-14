import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'

const tau = Math.PI * 2
const up = new T.Vector3(0, 0, 1)
type Paint = CanvasRenderingContext2D

function texture(w: number, h: number, draw: (p: Paint) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  draw(canvas.getContext('2d')!)
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 4
  return map
}

function turf(random: () => number) {
  const map = texture(1024, 1024, (p) => {
    p.fillStyle = '#88b856'
    p.fillRect(0, 0, 1024, 1024)
    p.fillStyle = '#45773c24'
    for (let i = 0; i < 4; i++) p.fillRect(i * 256, 0, 128, 1024)
    for (let i = 0; i < 110000; i++) {
      p.fillStyle = i % 2 ? '#31582838' : '#fff6a333'
      p.fillRect(random() * 1024, random() * 1024, 1 + random() * 2, 1 + random() * 5)
    }
    for (let i = 0; i < 300; i++) {
      const x = random() * 1024,
        y = random() * 1024
      p.fillStyle = i % 3 ? '#ffe998' : '#fffee1'
      for (let j = 0; j < 4; j++) p.fillRect(x + random() * 14, y + random() * 14, 2, 2)
    }
  })
  map.wrapS = map.wrapT = T.RepeatWrapping
  return map
}

function landingPad() {
  return texture(512, 512, (p) => {
    p.translate(256, 256)
    p.fillStyle = '#253d4b'
    p.beginPath()
    p.arc(0, 0, 254, 0, tau)
    p.fill()
    p.strokeStyle = '#ffaf32'
    p.lineWidth = 25
    p.beginPath()
    p.arc(0, 0, 230, 0, tau)
    p.stroke()
    p.strokeStyle = '#fffbea'
    p.lineWidth = 6
    p.beginPath()
    p.arc(0, 0, 181, 0, tau)
    p.stroke()
    p.fillStyle = '#fffbea'
    for (let i = 0; i < 4; i++) {
      p.fillRect(-10, 156, 20, 48)
      p.rotate(tau / 4)
    }
    p.fillRect(-82, -102, 38, 204)
    p.fillRect(44, -102, 38, 204)
    p.fillRect(-52, -19, 104, 38)
  })
}

// Printed skins keep even the corner rails inside the collision volume.
function panel(width: number, height: number, index: number) {
  const density = Math.min(180, 512 / Math.max(width, height))
  const w = Math.max(32, Math.round(width * density)),
    h = Math.max(32, Math.round(height * density))
  const s = Math.min(w, h)
  const rail = Math.min(s * 0.12, density * 0.09)
  const accent = ['#f57528', '#168a99', '#386bb5'][index % 3]
  const map = texture(w, h, (p) => {
    p.fillStyle = '#23384b'
    p.fillRect(0, 0, w, h)
    p.fillStyle = accent
    p.fillRect(rail, rail, w - 2 * rail, h - 2 * rail)
    const n = Math.ceil(width / 0.24)
    for (let i = 1; i < n; i++) {
      const x = rail + ((w - 2 * rail) * i) / n
      p.fillStyle = '#12293640'
      p.fillRect(x - 2, rail, 3, h - 2 * rail)
      p.fillStyle = '#ffffff45'
      p.fillRect(x + 1, rail, 2, h - 2 * rail)
    }
    p.fillStyle = '#fff9e6'
    for (const y of [rail, h - 2 * rail]) {
      p.fillRect(rail, y, w - 2 * rail, rail)
      for (let x = rail * 2; x < w - 3 * rail; x += 3 * rail) {
        p.beginPath()
        p.moveTo(x, y)
        p.lineTo(x - rail, y + rail)
        p.lineTo(x, y + rail)
        p.lineTo(x + rail, y)
        p.fillStyle = '#243848'
        p.fill()
      }
    }
    for (const x of [rail / 2, w - rail / 2]) {
      for (let j = 0; j <= height * 4; j++) {
        const y = h - (j * density) / 4
        p.fillStyle = j % 4 ? '#aec2c8' : '#fff9e6'
        p.fillRect(x - rail * 0.32, y - 3, rail * 0.64, j % 4 ? 3 : 7)
      }
    }
    if (s < 70) return
    p.translate(w / 2, h / 2)
    p.fillStyle = '#fff9e6'
    p.beginPath()
    p.arc(0, 0, s * 0.213, 0, tau)
    p.fill()
    p.fillStyle = '#243848'
    p.font = '900 ' + s * 0.215 + 'px sans-serif'
    p.textAlign = 'center'
    p.textBaseline = 'middle'
    p.fillText(String(index + 1).padStart(2, '0'), 0, s * 0.013, s * 0.33)
  })
  return new T.MeshStandardMaterial({ map })
}

function landscape(scene: T.Scene, radius: number, random: () => number) {
  const sky = new T.Mesh(
    new T.SphereGeometry(1, 48, 24),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      vertexShader: `varying vec3 dir;
      void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec3 dir;
      void main(){
        vec3 d=normalize(dir);
        float sun=max(0.,dot(d,normalize(vec3(-.6,-.4,1.))));
        vec3 sky=mix(vec3(.78,.91,1.),vec3(.055,.36,.82),pow(clamp(d.z*1.55,0.,1.),.55));
        gl_FragColor=vec4(sky+vec3(1.,.87,.6)*(.38*pow(sun,14.)+2.*pow(sun,1600.)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }),
  )
  sky.renderOrder = -10
  scene.add(sky)

  // Concentric ridges share a flat inner boundary with the flying field.
  for (let layer = 0; layer < 2; layer++) {
    const geo = new T.PlaneGeometry(1, 1, 192, 20)
    const pos = geo.attributes.position
    for (let j = 0; j <= 20; j++)
      for (let i = 0; i <= 192; i++) {
        const a = (-tau * i) / 192,
          t = j / 20
        const r = radius + 12 + layer * 56 + t * 112
        const peak =
          14 +
          layer * 19 +
          6 * Math.sin(5 * a + layer * 2) +
          4 * Math.cos(9 * a + layer) +
          2 * Math.sin(19 * a + t * 3)
        pos.setXYZ(
          j * 193 + i,
          r * Math.cos(a),
          r * Math.sin(a),
          peak * Math.sin(Math.PI * t) ** 2 - 0.15,
        )
      }
    geo.computeVertexNormals()
    scene.add(new T.Mesh(geo, new T.MeshLambertMaterial({ color: layer ? 0x508580 : 0x73a448 })))
  }

  const matrix = new T.Matrix4(),
    tint = new T.Color()
  function batch(geo: T.BufferGeometry, count: number, cloud = false) {
    const mesh = new T.InstancedMesh(geo, new T.MeshLambertMaterial({ fog: !cloud }), count)
    mesh.castShadow = !cloud
    mesh.receiveShadow = !cloud
    scene.add(mesh)
    let i = 0
    return (x: number, y: number, z: number, w: number, d: number, h: number, color: number) => {
      matrix.makeScale(w, d, h).setPosition(x, y, z)
      mesh.setMatrixAt(i, matrix)
      mesh.setColorAt(i++, tint.setHex(color))
    }
  }
  const count = Math.ceil(radius * 5)
  const trunk = batch(new T.CylinderGeometry(0.65, 1, 1, 8).rotateX(Math.PI / 2), count)
  const leaf = batch(new T.DodecahedronGeometry(1, 0), count * 4)
  for (let i = 0; i < count; i++) {
    const a = random() * tau,
      r = radius + random() * 17
    const x = r * Math.cos(a),
      y = r * Math.sin(a),
      h = 3 + random() * 6
    trunk(x, y, h * 0.23, h * 0.036, h * 0.036, h * 0.5, 0x74513b)
    const color = [0x377e50, 0x679936, 0x509441, 0x87aa39][i % 4]
    for (let j = 0; j < 4; j++) {
      const b = j * 2.094 + a,
        offset = j === 3 ? 0 : h * 0.14
      leaf(
        x + offset * Math.cos(b),
        y + offset * Math.sin(b),
        h * (j === 3 ? 0.77 : 0.55),
        h * 0.22,
        h * 0.22,
        h * 0.28,
        color,
      )
    }
  }
  const puff = batch(new T.IcosahedronGeometry(1, 1), 24 * 7, true)
  for (let i = 0; i < 24; i++) {
    const a = (i * tau) / 24,
      r = radius + 100 + random() * 85,
      z = 26 + random() * 64
    for (let j = -3; j <= 3; j++) {
      const h = 3 + random() * (4 - Math.abs(j)) * 3
      puff(r * Math.cos(a) + j * 6, r * Math.sin(a) + random() * 8, z + h * 0.45, 9, 8, h, 0xfffefa)
    }
  }
  return sky
}

function quadcopter() {
  const body = new T.Group()
  const shell = new T.MeshStandardMaterial({ color: 0xf9f6ed, roughness: 0.32 })
  const carbon = new T.MeshStandardMaterial({ color: 0x24303d })
  const orange = new T.MeshStandardMaterial({ color: 0xff5b11 })
  const glass = new T.MeshStandardMaterial({ color: 0x14334b, roughness: 0.12, metalness: 0.4 })
  const rear = new T.MeshBasicMaterial({ color: 0x44ffcc })
  const front = new T.MeshBasicMaterial({ color: 0xff4333 })
  function part(
    geo: T.BufferGeometry,
    mat: T.Material,
    x: number,
    y: number,
    z: number,
    parent: T.Object3D = body,
  ) {
    const mesh = new T.Mesh(geo, mat)
    mesh.position.set(x, y, z)
    mesh.castShadow = true
    parent.add(mesh)
    return mesh
  }
  function round(
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
    r: number,
    mat: T.Material,
  ) {
    return part(new RoundedBoxGeometry(w, d, h, 2, r), mat, x, y, z)
  }
  function drum(x: number, y: number, z: number, r: number, h: number, mat: T.Material) {
    return part(new T.CylinderGeometry(r, r, h, 20).rotateX(Math.PI / 2), mat, x, y, z)
  }
  round(0, 0, 0, 0.114, 0.205, 0.065, 0.025, carbon)
  round(0, 0.004, 0.029, 0.123, 0.209, 0.052, 0.024, shell)
  round(0, -0.01, 0.05, 0.084, 0.15, 0.017, 0.008, orange)
  for (let i = 0; i < 5; i++) round(0, -0.055 + 0.009 * i, 0.058, 0.051, 0.004, 0.003, 0.001, carbon)
  round(0, -0.103, 0.006, 0.081, 0.008, 0.027, 0.004, carbon)
  for (let i = -2; i <= 2; i++) round(i * 0.012, -0.108, 0.006, 0.008, 0.002, 0.005, 0.001, rear)
  round(0, 0.091, -0.036, 0.076, 0.058, 0.058, 0.014, carbon)
  drum(0, 0.121, -0.036, 0.022, 0.015, glass).rotation.x = -Math.PI / 2
  const rotors: T.Group[] = []
  const blur = new T.MeshBasicMaterial({
    color: 0x172737,
    transparent: true,
    opacity: 0.13,
    side: T.DoubleSide,
    depthWrite: false,
  })
  for (const y of [1, -1])
    for (const x of [-1, 1]) {
      const X = x * 0.115,
        Y = y * 0.109
      round(0.068 * x, 0.068 * y, 0, 0.146, 0.028, 0.023, 0.008, carbon).rotation.z = x * y * 0.73
      round(0.072 * x, 0.072 * y, 0.011, 0.13, 0.022, 0.009, 0.004, shell).rotation.z = x * y * 0.73
      round(X * 0.86, Y * 0.88, -0.036, 0.014, 0.017, 0.075, 0.005, carbon).rotation.y = -x * 0.2
      round(X * 0.92, Y * 0.88, -0.074, 0.019, 0.036, 0.012, 0.005, carbon)
      drum(X, Y, 0.014, 0.023, 0.039, carbon)
      drum(X, Y, 0.018, 0.024, 0.006, y > 0 ? front : rear)
      drum(X, Y, 0.035, 0.019, 0.012, orange)
      drum(X, Y, 0.048, 0.009, 0.014, carbon)
      const rotor = new T.Group()
      rotor.position.set(X, Y, 0.045)
      body.add(rotor)
      rotors.push(rotor)
      for (const side of [-1, 1]) {
        const blade = part(new T.SphereGeometry(1, 12, 6), carbon, side * 0.043, side * 0.003, 0, rotor)
        blade.scale.set(0.042, 0.009, 0.0017)
        blade.rotation.z = 0.08
        part(new T.BoxGeometry(0.007, 0.01, 0.002), orange, side * 0.078, side * 0.006, 0, rotor)
      }
      const disk = part(new T.CircleGeometry(0.085, 40), blur, X, Y, 0.044)
      disk.castShadow = false
    }
  let tick = 0
  function animate(state: Float64Array) {
    body.position.fromArray(state)
    body.quaternion.fromArray(state, 6).normalize()
    const dt = (state[18] - tick) / 120
    tick = state[18]
    let total = 0
    rotors.forEach((rotor, i) => {
      const speed = Math.sqrt(Math.max(0, state[13 + i]))
      rotor.rotation.z = (rotor.rotation.z + dt * speed * 67 * (i === 0 || i === 3 ? 1 : -1)) % tau
      total += speed
    })
    blur.opacity = Math.min(0.16, total * 0.03)
  }
  return { body, animate }
}

export function createView(
  canvas: HTMLCanvasElement,
  boxes: number[][],
): (state: Float64Array, fpv: boolean) => void {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: false })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  const scene = new T.Scene()
  const bounds = boxes.map(([x, y, z, w, d, h]) =>
    new T.Box3().setFromCenterAndSize(new T.Vector3(x, y, z), new T.Vector3(w, d, h)),
  )
  const radius = Math.max(
    48,
    ...boxes.map(([x, y, , w, d]) => Math.hypot(Math.abs(x) + w / 2, Math.abs(y) + d / 2) + 18),
  )
  const far = radius * 3 + 600
  const camera = new T.PerspectiveCamera(54, 1, 0.025, far)
  camera.up.copy(up)
  scene.fog = new T.FogExp2(0xe1f2fc, 1.15 / (radius + 115))
  const hemi = new T.HemisphereLight(0xe4f3ff, 0xffe4c3, 1.72)
  hemi.position.copy(up)
  const sun = new T.DirectionalLight(0xfff2d9, 2.15)
  sun.position.set(-42, -28, 70)
  sun.castShadow = true
  const span = Math.min(80, radius)
  Object.assign(sun.shadow.camera, {
    left: -span,
    right: span,
    top: span,
    bottom: -span,
    near: 0.1,
    far: 200,
  })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.normalBias = 0.018
  sun.shadow.bias = -0.00015
  sun.shadow.radius = 2
  scene.add(hemi, sun)
  let seed = 423
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const sky = landscape(scene, radius, random)
  sky.scale.setScalar(far * 0.92)
  const grass = turf(random)
  grass.repeat.setScalar(far / 16)
  const ground = new T.Mesh(new T.PlaneGeometry(far, far), new T.MeshLambertMaterial({ map: grass }))
  ground.receiveShadow = true
  scene.add(ground)
  const pad = new T.MeshLambertMaterial({ map: landingPad(), alphaTest: 0.5 })
  const plane = new T.PlaneGeometry()
  function decal(x: number, y: number, w: number, d: number, material: T.Material) {
    const mesh = new T.Mesh(plane, material)
    mesh.position.set(x, y, 0.003)
    mesh.scale.set(w, d, 1)
    mesh.receiveShadow = true
    scene.add(mesh)
    return mesh
  }
  for (const [x, y] of [
    [0, 0],
    [-9, 12],
    [9, 12],
    [0, 25],
  ]) {
    if (!bounds.some((b) => b.distanceToPoint(new T.Vector3(x, y, 0)) < 1.9)) decal(x, y, 3.4, 3.4, pad)
  }
  const shade = new T.MeshBasicMaterial({
    map: texture(128, 128, (p) => {
      const g = p.createRadialGradient(64, 64, 0, 64, 64, 64)
      g.addColorStop(0, '#112236')
      g.addColorStop(1, '#11223600')
      p.fillStyle = g
      p.fillRect(0, 0, 128, 128)
    }),
    transparent: true,
    depthWrite: false,
  })
  const shadow = decal(0, 0, 1, 1, shade)
  boxes.forEach(([x, y, z, w, d, h], i) => {
    const side = panel(d, h, i),
      face = w === d ? side : panel(w, h, i),
      top = d === h ? face : panel(w, d, i)
    // Three's box side UVs use Y up. Rotate the geometry so signs read upright in Z up.
    const mesh = new T.Mesh(new T.BoxGeometry(w, h, d).rotateX(Math.PI / 2), [
      side,
      side,
      top,
      top,
      face,
      face,
    ])
    mesh.position.set(x, y, z)
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
  })
  const { body, animate } = quadcopter()
  scene.add(body)
  const forward = new T.Vector3(),
    target = new T.Vector3(),
    hit = new T.Vector3()
  const boom = new T.Ray()
  const blockers = bounds.map((b) => b.clone().expandByScalar(0.075))
  const mount = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2 - 0.105)
  const size = new T.Vector2()
  return (state, fpv) => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3600000 / (w * h)))
    renderer.getSize(size)
    if (size.x !== w || size.y !== h || renderer.getPixelRatio() !== ratio)
      renderer.setDrawingBufferSize(w, h, ratio)
    const fov = (fpv ? 72 : 54) + Math.max(0, 1 - w / h) * 30
    if (camera.aspect !== w / h || camera.fov !== fov) {
      camera.aspect = w / h
      camera.fov = fov
      camera.updateProjectionMatrix()
    }
    animate(state)
    const pos = body.position
    body.visible = !fpv
    if (fpv) {
      camera.position.set(0, 0.13, -0.036).applyQuaternion(body.quaternion).add(pos)
      camera.quaternion.copy(body.quaternion).multiply(mount)
    } else {
      forward.set(0, 1, 0).applyQuaternion(body.quaternion)
      forward.z = 0
      forward.normalize()
      boom.origin.copy(pos)
      boom.direction.copy(forward).negate().addScaledVector(up, 0.335).normalize()
      let length = 1.72
      for (const b of blockers) {
        if (boom.intersectBox(b, hit)) length = Math.min(length, hit.distanceTo(pos))
      }
      camera.position.copy(pos).addScaledVector(boom.direction, length)
      body.visible = length > 0.34
      target.copy(pos).addScaledVector(forward, length * 0.96)
      camera.lookAt(target)
    }
    // Fade the contact shadow at platform edges so it cannot hang in midair.
    let floor = 0
    let clearance = Infinity
    for (const b of bounds) {
      if (b.max.z > pos.z || b.max.z <= floor) continue
      const edge = Math.min(pos.x - b.min.x, b.max.x - pos.x, pos.y - b.min.y, b.max.y - pos.y)
      if (edge >= 0) {
        floor = b.max.z
        clearance = edge
      }
    }
    const altitude = pos.z - floor
    const diameter = 0.57 + 0.25 * altitude
    shadow.position.set(pos.x, pos.y, floor + 0.007)
    shadow.scale.setScalar(Math.min(diameter, clearance * 2))
    shade.opacity = (0.55 * Math.min(1, (clearance * 2) / diameter)) / (1 + altitude * 1.4)
    sky.position.copy(camera.position)
    renderer.render(scene, camera)
  }
}
