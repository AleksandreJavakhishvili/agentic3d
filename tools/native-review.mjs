// Regenerate the embedded browser viewer with node --import tsx tools/native-review.mjs
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { productReview } from '../src/product-review.ts'

const dest = new URL('../native-agent/src/scene/glb/review.html.gz', import.meta.url)
const license = readFileSync(new URL('../node_modules/three/LICENSE', import.meta.url), 'utf8')
const marker = 'AGENTIC3D_GLB_PAYLOAD'
const html = (await productReview(Buffer.alloc(0)))
  .replace('id="model"></script>', 'id="model">' + marker + '</script>')
  .replace('</html>', '<!--\n' + license + '\n-->\n</html>')
assert.equal(html.split(marker).length, 2)
assert.ok(html.includes(license))
if (process.argv.includes('--check')) {
  assert.equal(gunzipSync(readFileSync(dest)).toString() === html, true, 'Rebuild native review page')
} else {
  writeFileSync(dest, gzipSync(html, { level: 9 }))
}
