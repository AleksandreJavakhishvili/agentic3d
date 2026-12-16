// Emit a self-contained starter for a fresh coding agent. Never write the target.
import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const studio = fileURLToPath(new URL('../', import.meta.url))
const motion = process.argv[2] === '--motion'
const args = process.argv.slice(motion ? 3 : 2)
const script = resolve(args[0] ?? 'make.ts')
const target = relative(studio, script).split(sep).join('/')
if (args.length > 1 || !/^(?:[\w.-]+\/)*[\w][\w.-]*\.ts$/.test(target) || target.startsWith('../')) {
  throw Error('Expected a .ts file inside studio using simple path components')
}
const root = target.includes('/') ? '../'.repeat(target.split('/').length - 1) : './'
if (motion) {
  const starter = readFileSync(new URL('../examples/motion-starter.ts', import.meta.url), 'utf8')
  process.stdout.write(starter.replace('../src/sdk.js', root + 'src/sdk.js'))
} else {
  const source = root + 'src/compose.js'
  console.log(`// Agentic3D starter. Run node --import tsx ${target.split('/').at(-1)} from the script directory.
// Millimetres, Z up, front -Y, vectors [x,y,z]. Rotations XYZ degrees.
import { compose } from '${source}'
const { mat, add, box, tube, bandedTube, skin, light, scene, save } = compose('Study')
// mat(uniqueId,hex,roughness=0.4,kind='matte'|'metal'|'glass',grain?) returns material ID. Native still grain: {scale:mm,pigment?,roughness?,bump?}, strengths 0..1.
const ink = mat('ink','#155467')
const gold = mat('gold','#efb35c',.22,'metal')
// Max 512 parts plus extra root primitives up to 2048 total in static assemblies.
// add('sphere'|'box'|'cone'|'cylinder',material,center,fullSize,rotation?) returns part ID. Axis Z.
add('sphere',ink,[0,0,1],[2,2,2])
box(gold,[0,0,-.1],[3,3,.2],.08) // fillet radius, then optional rotation
// tube(material,path,radius,caps?) uses 2-128 points, scalar or radius per point.
// bandedTube takes one material per span instead. Avoid tight bends and overlaps.
tube(gold,[[-.6,0,1.9],[.6,0,1.9]],.1,['round','round'])
// skin(material,paths,smoothing=0,resolution=48) fuses overlapping [x,y,z,r] strokes, max 32 segments.
// light(position,size,power,hex?,target?) power 0..1e6, white aimed at camera target by default.
light([-4,-5,7],4,600)
light([4,1,4],3,220)
// For a separate flat floor from add('box',...), pass ground:{floor:floorId} to save to move the product together.
// scene(eye,target,span) returns JSON. save writes scene.json and result.png in cwd.
// Orthographic, 1024 square, 64 samples denoised. Options include backend, width, height, samples, lens:{aperture,focusDistance} in mm.
// Choose exposure:-8..8 stops OR autoExposure:true. For a dominant floor try autoExposure:{objects:'auto',targetLuma:145} (0..255). Lower the target for dark products. Reuse returned exposure across variants.
console.log(await save([2,-9,4],[0,0,1],4,{autoExposure:true}))`)
}
