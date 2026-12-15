import * as THREE from 'three'

/** Static scenery in metres. The host owns lighting, atmosphere and collisions. */
export function yard(scene: THREE.Scene) {
  const root = new THREE.Group()
  root.name = 'Range 72'
  scene.add(root)
  let seed = 7213
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  function canvas(w: number, h: number) {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    return c.getContext('2d')!
  }
  function texture(ctx: CanvasRenderingContext2D) {
    const t = new THREE.CanvasTexture(ctx.canvas)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 8
    return t
  }
  function pavement(width: number, length: number, z: number, m: THREE.Material) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, length), m)
    mesh.position.set(0, 48, z)
    mesh.receiveShadow = true
    root.add(mesh)
  }
  // Tileable aggregate, with progressively coarser patches of binder.
  const grit = canvas(1024, 1024)
  const pixels = grit.createImageData(1024, 1024)
  const values = new Float32Array(1024 * 1024)
  for (const n of [4, 16, 64, 256, 512, 1024]) {
    const grid = Float32Array.from({ length: n * n }, () => random() - 0.5)
    const at = (x: number, y: number) => grid[(x % n) + (y % n) * n]
    for (let i = 0; i < values.length; i++) {
      const u = ((i % 1024) * n) / 1024,
        v = ((i >> 10) * n) / 1024
      const x = Math.floor(u),
        y = Math.floor(v),
        a = u - x,
        b = v - y
      values[i] +=
        ((at(x, y) * (1 - a) + at(x + 1, y) * a) * (1 - b) +
          (at(x, y + 1) * (1 - a) + at(x + 1, y + 1) * a) * b) *
        (n < 256 ? 10 : n === 1024 ? 56 : 24)
    }
  }
  values.forEach((value, i) => {
    const k = 80 + value + (random() < 0.035 ? 50 : 0)
    pixels.data.set([k, k + 3, k + 6, 255], i * 4)
  })
  grit.putImageData(pixels, 0, 0)
  const asphalt = texture(grit)
  asphalt.wrapS = asphalt.wrapT = THREE.RepeatWrapping
  asphalt.repeat.set(40, 40)
  pavement(320, 320, 0, new THREE.MeshStandardMaterial({ map: asphalt, roughness: 0.87 }))

  // One decal sheet. Canvas coordinates run in metres, looking down the track.
  const p = canvas(1024, 4096)
  p.setTransform(32, 0, 0, -32, 512, 3584)
  const white = '#fff9e8',
    orange = '#ff6218',
    ink = '#202d38',
    steel = '#768695',
    silver = '#bfccd1'
  function stripe(x: number, y: number, w: number, h: number, color = white) {
    p.fillStyle = color
    p.fillRect(x - w / 2, y, w, h)
  }
  for (const s of [-1, 1]) {
    stripe(s * 12.4, -16, 0.24, 128, orange)
    stripe(s * 11.86, -16, 0.15, 128)
    for (let y = -16; y < 112; y += 2) {
      stripe(s * 4, y, 0.16, 1.36)
      stripe(s * 11.58, y, y % 10 === 0 ? 0.9 : 0.4, 0.1)
      if (y >= 58 && y < 80) stripe(s * 4.25, y, 0.12, 1.36, orange)
    }
    const shade = p.createLinearGradient(s * 11.9, 0, s * 13.4, 0)
    shade.addColorStop(0, '#10172700')
    shade.addColorStop(1, '#101727ab')
    p.fillStyle = shade
    p.fillRect(11.9 * s, -16, 1.5 * s, 128)
  }
  for (const x of [-8, 0, 8]) {
    for (const y of [7, 29, 51]) {
      p.fillStyle = white
      p.beginPath()
      p.moveTo(x - 1, y)
      p.lineTo(x, y + 2.3)
      p.lineTo(x + 1, y)
      p.lineTo(x + 0.55, y)
      p.lineTo(x, y + 1.25)
      p.lineTo(x - 0.55, y)
      p.fill()
    }
    p.save()
    p.translate(x, 18)
    p.scale(1, -2)
    p.font = '900 1.65px Arial'
    p.textAlign = 'center'
    p.fillText('0' + (2 + x / 8), 0, 0)
    p.restore()
    for (const y of [2.8, 71.8, 72.25]) stripe(x, y, 7.6, 0.18, y === 2.8 ? white : orange)
    for (let j = 0; j < 14; j++) {
      const start = -16 + random() * 78,
        end = start + 10 + random() * 38
      const offset = x + (random() - 0.5) * 1.5,
        drift = (random() - 0.5) * 2
      p.strokeStyle = 'rgba(13,17,22,' + (0.04 + random() * 0.13) + ')'
      for (const side of [-0.82, 0.82]) {
        for (const tread of [-0.09, 0, 0.09]) {
          p.lineWidth = 0.078
          p.beginPath()
          p.moveTo(offset + side + tread, start)
          p.quadraticCurveTo(
            offset + side + tread,
            (start + end) / 2,
            offset + side + tread + drift,
            end,
          )
          p.stroke()
        }
      }
    }
  }
  p.globalCompositeOperation = 'destination-out'
  p.fillStyle = '#0006'
  for (let i = 0; i < 75000; i++) p.fillRect(random() * 26 - 13, random() * 128 - 16, 0.042, 0.085)
  pavement(
    32,
    128,
    0.004,
    new THREE.MeshStandardMaterial({
      map: texture(p),
      transparent: true,
      depthWrite: false,
      roughness: 0.8,
    }),
  )

  // Collect transforms before allocating the two static instance buffers.
  const blocks: [THREE.Matrix4, string][] = []
  const rounds: typeof blocks = []
  const V = THREE.Vector3
  function box(
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    h: number,
    color: string,
    rx = 0,
    ry = 0,
    rz = 0,
  ) {
    blocks.push([
      new THREE.Matrix4().compose(
        new V(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
        new V(w, d, h),
      ),
      color,
    ])
  }
  function drum(x: number, y: number, z: number, r: number, h: number, color: string) {
    rounds.push([
      new THREE.Matrix4()
        .makeRotationX(Math.PI / 2)
        .scale(new V(r, h, r))
        .setPosition(x, y, z),
      color,
    ])
  }

  // Shared sign atlas. Face normals point toward the approach or across the track.
  const atlas = canvas(2048, 2048)
  const positions: number[] = [],
    uv: number[] = [],
    indices: number[] = []
  let row = 0
  function sign(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    title: string,
    side = 0,
    bg = ink,
  ) {
    const top = row * 128
    atlas.fillStyle = bg
    atlas.fillRect(0, top, 2048, 128)
    atlas.fillStyle = bg === ink ? orange : white
    for (let j = 0; j < 3; j++) {
      const a = 48 + j * 65
      atlas.beginPath()
      atlas.moveTo(a, top + 111)
      atlas.lineTo(a + 48, top + 17)
      atlas.lineTo(a + 98, top + 17)
      atlas.lineTo(a + 50, top + 111)
      atlas.fill()
    }
    atlas.fillStyle = white
    atlas.font = '900 96px Arial'
    atlas.save()
    atlas.translate(330, top + 98)
    atlas.scale(1660 / atlas.measureText(title).width, 1)
    atlas.fillText(title, 0, 0)
    atlas.restore()
    const i = positions.length / 3
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      positions.push(x + (side ? 0 : (a * w) / 2), y - (side * a * w) / 2, z + (b * h) / 2)
      uv.push((a + 1) / 2, 1 - (row + 0.5 - b * 0.48) / 16)
    }
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3)
    row++
  }
  for (const s of [-1, 1]) {
    // Folded steel rail, posts and high visibility end tabs.
    for (const z of [0.44, 0.88]) {
      for (const pitch of [-1, 1])
        box(s * 13.09, 48, z + 0.072 * pitch, 0.07, 156, 0.17, silver, 0, pitch * s * 0.48)
    }
    for (let y = -29; y <= 125; y += 3) {
      box(s * 13.28, y, 0.58, 0.18, 0.18, 1.16, steel)
      box(s * 13.28, y, 0.07, 0.46, 0.42, 0.14, ink)
      box(s * 13.14, y, 1.07, 0.25, 0.22, 0.16, orange)
    }
    for (let y = -10; y <= 110; y += 20) {
      const x = s * 16
      drum(x, y, 4.8, 0.105, 9.6, steel)
      drum(x, y, 0.75, 0.29, 1.5, orange)
      drum(x, y, 1, 0.3, 0.22, white)
      box(x, y, 9.48, 0.22, 2.8, 0.16, ink)
      for (let j = -1; j <= 1; j++) {
        box(x, y + j, 9.85, 0.3, 0.92, 0.62, ink, 0, -s * 0.4)
        box(x - s * 0.15, y + j, 9.78, 0.025, 0.82, 0.5, white, 0, -s * 0.4)
      }
      for (let k = 0; k < 3; k++)
        box(s * 14.4, y, 1.24 + k * 0.78, 1.5, 0.12, 0.8, k === 1 ? white : orange)
      box(s * 14.4, y, 0.55, 0.15, 0.15, 1.1, ink)
    }
    for (let y = -20; y < 125; y += 4) {
      box(s * 19, y, 1.6, 0.11, 0.11, 3.2, steel)
    }
    for (const z of [0.45, 2.7, 3.05]) box(s * 19, 52, z, 0.07, 148, 0.07, steel)
    for (let y = 60; y <= 84; y += 2) {
      box(s * 14.5, y, 0.49, 1, 1.96, 0.98, y % 4 ? white : orange)
      box(s * 14.5, y, 0.16, 1.35, 1.96, 0.32, '#bdbbb1')
    }
  }
  // Glazed timing suite on pilotis, with a cantilevered roof and sun louvers.
  for (const y of [15, 24, 33, 42]) {
    box(-25, y, 3, 6, 0.72, 6, '#c5c4bb')
    box(-21.95, y, 3, 0.18, 0.75, 6, orange)
  }
  box(-26, 28.5, 5.5, 12, 32, 0.9, orange)
  box(-26, 28.5, 7.7, 11, 31, 3.6, '#274858')
  for (let y = 13; y <= 44; y += 1.55) box(-20.44, y, 7.7, 0.22, 0.095, 3.6, silver)
  for (let x = -31; x <= -21; x += 1.5) box(x, 12.94, 7.7, 0.1, 0.16, 3.6, steel)
  for (const z of [8.65, 9, 9.35]) box(-20.15, 28.5, z, 0.9, 32, 0.09, white)
  box(-26, 28.5, 9.77, 13, 34, 0.55, white)
  box(-26, 28.5, 10.12, 12.7, 33.7, 0.15, ink)
  sign(-26, 12.44, 5.47, 10, 0.84, 'CONTROL   /   01')
  sign(-19.95, 28, 5.47, 14, 0.86, 'VEHICLE   DYNAMICS', -1)
  for (const y of [17, 20, 38]) {
    drum(-26, y, 12, 0.08, 4, ink)
    drum(-26, y, 14, 0.095, 0.42, orange)
  }
  // Service hangars with roller shutters and exposed steel frames.
  for (const [s, y, bays] of [
    [1, 3, 5],
    [-1, 66, 4],
    [1, 91, 3],
  ]) {
    const mid = y + 4 * bays
    box(s * 32, mid, 4, 20, bays * 8, 8, '#d9d8cf')
    box(s * 32, mid, 8.1, 21, bays * 8 + 1, 0.32, ink)
    box(s * 32, y - 0.08, 6.55, 20, 0.16, 1.6, orange)
    sign(
      s * 32,
      y - 0.18,
      6.55,
      14,
      1.35,
      'TEST   HALL    0' + (y === 3 ? 1 : y === 66 ? 2 : 3),
      0,
      orange,
    )
    for (let j = 0; j < bays; j++) {
      const cy = y + j * 8 + 4
      box(s * 21.87, cy, 2.7, 0.3, 6, 5.4, ink)
      for (let k = 0; k < 15; k++)
        box(s * 21.68, cy, 0.18 + k * 0.34, 0.12, 5.6, 0.313, k === 10 ? '#284456' : steel)
      box(s * 21.5, cy, 5.6, 1.6, 6.6, 0.18, orange)
      box(s * 21.94, cy, 6.8, 0.2, 7.7, 1.1, '#385265')
      box(s * 21.76, cy - 3.95, 4, 0.52, 0.26, 8, white)
      for (const d of [-3.2, 3.2]) drum(s * 20.75, cy + d, 0.6, 0.12, 1.2, orange)
    }
  }
  // Backstop and identification panels beyond the runoff.
  box(0, 119, 3, 52, 2, 6, '#a9afb0')
  box(0, 118, 5.8, 52, 0.3, 0.4, orange)
  for (let x = -24; x <= 24; x += 4) box(x, 117.8, 3, 0.3, 0.5, 6, white)
  sign(0, 117.4, 4, 23, 2.7, 'IMPACT   RANGE    /    72')
  for (const s of [-1, 1]) {
    sign(s * 18, 117.4, 4, 9, 2.7, '72', 0, orange)
    for (const y of [32, 52, 72]) {
      box(s * 15, y, 2, 0.18, 0.18, 4, ink)
      sign(s * 15, y - 0.12, 3.6, 3.1, 1.65, y === 72 ? '00' : String(72 - y), 0, orange)
    }
    for (let j = 0; j < 3; j++) {
      const x = s * (31 + 6 * j),
        h = 14 + 2 * j
      drum(x, 59, h / 2, 2.75, h, '#dad9ce')
      for (const z of [2, h - 4, h - 0.3]) drum(x, 59, z, 2.8, 0.38, steel)
      drum(x, 59, h - 2, 2.79, 1.7, orange)
      drum(x, 59, h + 0.45, 0.86, 0.9, ink)
    }
  }
  const panels = new THREE.BufferGeometry()
  panels.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  panels.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  panels.setIndex(indices)
  root.add(
    new THREE.Mesh(panels, new THREE.MeshBasicMaterial({ map: texture(atlas), side: THREE.DoubleSide })),
  )
  const metal = new THREE.MeshStandardMaterial({ roughness: 0.61, metalness: 0.15 })
  function batch(g: THREE.BufferGeometry, parts: typeof blocks) {
    const mesh = new THREE.InstancedMesh(g, metal, parts.length)
    parts.forEach(([matrix, color], i) => {
      mesh.setMatrixAt(i, matrix)
      mesh.setColorAt(i, new THREE.Color(color))
    })
    mesh.castShadow = mesh.receiveShadow = true
    root.add(mesh)
  }
  batch(new THREE.BoxGeometry(), blocks)
  batch(new THREE.CylinderGeometry(1, 1, 1, 20), rounds)

  // Two overlapping ridgelines with radial folds and sun-bleached rock faces.
  const rock: number[] = [],
    colors: number[] = []
  for (let layer = 0; layer < 2; layer++) {
    const rows: THREE.Vector3[][] = []
    for (let i = 0; i < 220; i++) {
      const a = (i * Math.PI) / 110
      const peak = layer ? 38 : 17
      const h =
        peak *
        (1 +
          0.27 * Math.sin(7 * a + layer) +
          0.18 * Math.cos(15 * a) +
          0.11 * Math.sin(37 * a) +
          0.21 * random())
      const r = 127 + layer * 48 + random() * 15
      rows.push(
        Array.from({ length: 6 }, (_, j) => {
          const d = r + j * 12 + random() * 9
          return new V(Math.sin(a) * d, 48 + Math.cos(a) * d, j ? (h * j) / 5 + random() * 4 : -5)
        }),
      )
    }
    const base = new THREE.Color(layer ? '#a9bac5' : '#998e80')
    rows.forEach((a, i) => {
      const b = rows[(i + 1) % rows.length]
      for (let j = 0; j < 5; j++) {
        const tint = base.clone().multiplyScalar(0.84 + random() * 0.27)
        for (const v of [a[j], a[j + 1], b[j], b[j], a[j + 1], b[j + 1]]) {
          rock.push(v.x, v.y, v.z)
          colors.push(tint.r, tint.g, tint.b)
        }
      }
    })
  }
  const terrain = new THREE.BufferGeometry()
  terrain.setAttribute('position', new THREE.Float32BufferAttribute(rock, 3))
  terrain.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  terrain.computeVertexNormals()
  root.add(
    new THREE.Mesh(
      terrain,
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    ),
  )
}
