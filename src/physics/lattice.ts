import { fixedBatch } from './rigid-runtime.js'
type XYZ = [number, number, number]
export type LatticeNode = { position: XYZ; massKg: number; velocity?: XYZ }
export type LatticeLink = {
  a: number
  b: number
  stiffness: number
  yieldStrain?: number
  flowPerSecond?: number
  breakStrain?: number
  restM?: number
}
export type LatticeSpec = {
  nodes: LatticeNode[]
  links: LatticeLink[]
  iterations?: number
  dampingPerSecond?: number
  gravity?: XYZ
}
const header = 8,
  nodeSize = 13,
  linkSize = 10
function vector(v: XYZ) {
  if (v.length !== 3 || !v.every(Number.isFinite)) throw Error('Expected finite XYZ')
  return v
}
// A mass of zero prescribes motion. All state stays in the native/WASM
// packet. Calling snapshot copies only the public geometry and link state.
export function lattice(spec: LatticeSpec, module?: WebAssembly.Module) {
  const { nodes, links, iterations = 8, dampingPerSecond = 0, gravity = [0, 0, 0] } = spec
  if (
    !nodes.length ||
    nodes.length > 65536 ||
    links.length > 262144 ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > 64 ||
    !Number.isFinite(dampingPerSecond) ||
    dampingPerSecond < 0
  )
    throw Error('Invalid lattice size or integration settings')
  const nodeCount = nodes.length,
    linkCount = links.length
  const edgeStart = header + nodeCount * nodeSize
  const batch = fixedBatch('lattice_v1', edgeStart + linkSize * links.length, module)
  const { packet } = batch
  packet.set([nodes.length, links.length, iterations, 0, dampingPerSecond, ...vector(gravity)])
  function index(id: number) {
    if (!Number.isInteger(id) || id < 0 || id >= nodeCount) throw Error('Invalid node index')
    return header + id * nodeSize
  }
  nodes.forEach(({ position, velocity = [0, 0, 0], massKg }, i) => {
    const inv = massKg === 0 ? 0 : 1 / massKg
    if (!Number.isFinite(massKg) || !Number.isFinite(inv) || massKg < 0) throw Error('Invalid node mass')
    packet.set([...vector(position), ...vector(velocity), inv, ...position], index(i))
  })
  links.forEach(
    (
      { a, b, stiffness, yieldStrain = 1, flowPerSecond = 0, breakStrain = Number.MAX_VALUE, restM },
      i,
    ) => {
      const x = index(a),
        y = index(b)
      const rest =
        restM ??
        Math.sqrt(
          (packet[x] - packet[y]) ** 2 +
            (packet[x + 1] - packet[y + 1]) ** 2 +
            (packet[x + 2] - packet[y + 2]) ** 2,
        )
      if (
        a === b ||
        ![rest, stiffness, yieldStrain, flowPerSecond, breakStrain].every(Number.isFinite) ||
        rest <= 0 ||
        stiffness <= 0 ||
        yieldStrain < 0 ||
        flowPerSecond < 0 ||
        breakStrain <= 0
      )
        throw Error('Invalid lattice link ' + i)
      packet.set(
        [a, b, rest, stiffness, yieldStrain, flowPerSecond, breakStrain],
        edgeStart + i * linkSize,
      )
    },
  )
  return {
    pin(id: number, position: XYZ) {
      const at = index(id)
      if (batch.packet[at + 6] !== 0) throw Error('Only zero-mass nodes can be prescribed')
      batch.packet.set(vector(position), at + 7)
    },
    step(dt: number) {
      if (!(dt > 0 && dt <= 1)) throw Error('Invalid lattice time step')
      batch.packet[3] = dt
      const broken = batch.run()
      if (broken < 0) throw Error('Invalid lattice state')
      return broken
    },
    snapshot() {
      const p = batch.packet
      return {
        nodes: Array.from({ length: nodeCount }, (_, i) => {
          const at = index(i)
          return {
            position: [p[at], p[at + 1], p[at + 2]] as XYZ,
            velocity: [p[at + 3], p[at + 4], p[at + 5]] as XYZ,
          }
        }),
        links: Array.from({ length: linkCount }, (_, i) => {
          const at = edgeStart + i * linkSize
          return { a: p[at], b: p[at + 1], restM: p[at + 2], strain: p[at + 9], broken: !!p[at + 8] }
        }),
      }
    },
  }
}

type LinkMaterial = Omit<LatticeLink, 'a' | 'b'>
// Parameterized patch in row-major order. Adjacent links resist extension,
// diagonals resist shear and optional second neighbors resist folding.
export function latticePanel(
  columns: number,
  rows: number,
  node: (u: number, v: number, rim: boolean) => LatticeNode,
  materials: { axial: LinkMaterial; diagonal?: LinkMaterial; second?: LinkMaterial },
) {
  if (
    !Number.isInteger(columns) ||
    !Number.isInteger(rows) ||
    columns < 2 ||
    rows < 2 ||
    columns * rows > 65536
  )
    throw Error('Invalid panel dimensions')
  const nodes: LatticeNode[] = [],
    links: LatticeLink[] = [],
    triangles: number[] = []
  function link(a: number, b: number, material: LinkMaterial) {
    links.push({ ...material, a, b })
  }
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < columns; x++) {
      const i = nodes.length
      nodes.push(
        node(
          x / (columns - 1),
          y / (rows - 1),
          x === 0 || x === columns - 1 || y === 0 || y === rows - 1,
        ),
      )
      if (x) link(i, i - 1, materials.axial)
      if (y) link(i, i - columns, materials.axial)
      if (materials.second) {
        if (x > 1) link(i, i - 2, materials.second)
        if (y > 1) link(i, i - 2 * columns, materials.second)
      }
      if (x && y) {
        if (materials.diagonal) {
          link(i, i - 1 - columns, materials.diagonal)
          link(i - 1, i - columns, materials.diagonal)
        }
        triangles.push(i - 1 - columns, i - columns, i, i - 1 - columns, i, i - 1)
      }
    }
  if (links.length > 262144) throw Error('Too many panel links')
  return { nodes, links, triangles }
}
