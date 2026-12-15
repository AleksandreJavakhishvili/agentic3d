import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { offlineScript } from './offline.js'

export async function productReview(bytes: Buffer) {
  const script = await offlineScript(new URL('./product-viewer.ts', import.meta.url))
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">
<title>Agentic3D · Product review</title>
<style>
*{box-sizing:border-box}body{margin:0;display:flex;height:100dvh;flex-direction:column;background:#f1f1ef;color:#202c37;font:14px system-ui}
header,footer{padding:15px 3vw;display:flex;flex-wrap:wrap;align-items:center;gap:12px}
header{border-bottom:1px solid #d7dadc}strong{letter-spacing:.04em;margin-right:auto}
main{flex:1;min-height:0}canvas{width:100%;height:100%;display:block;cursor:grab}
button,a{font:inherit;text-decoration:none;color:inherit;border-radius:20px;border:1px solid #c1c7cd;padding:7px 13px;background:white;cursor:pointer}
button[aria-pressed=true],a{background:#213244;color:white}input{accent-color:#213244;vertical-align:middle}
footer{justify-content:space-between;border-top:1px solid #d7dadc}label{white-space:nowrap}
</style>
<header><strong>Agentic3D / Product review</strong><button id="reset">Reset view</button><button id="wire" aria-pressed="false">Wireframe</button><a download="product.glb">Save GLB</a></header>
<main><canvas aria-label="Drag to orbit, scroll to zoom"></canvas></main>
<footer><output>Loading product…</output><label>Studio rotation <input type="range" min="-180" max="180" value="0"></label></footer>
<script type="application/octet-stream" id="model">${bytes.toString('base64')}</script>
<script>${script}</script></html>`
}
export async function writeAsset(asset: string, bytes: Buffer, review = false) {
  if (!review) {
    await writeFile(asset, bytes)
    return {}
  }
  const html = join(dirname(asset), 'review.html')
  const source = await productReview(bytes)
  await Promise.all([writeFile(asset, bytes), writeFile(html, source)])
  return { review: html }
}
