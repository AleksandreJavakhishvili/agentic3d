// Reproduce the paired playback video with Chrome and ffmpeg.
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const support = process.argv.includes('--support')
const balance = support || process.argv.includes('--balance')
const walk = balance || process.argv.includes('--walk')
const trial = process.argv.includes('--trial')
const prefix = trial || walk ? '' : process.argv.includes('--revision') ? 'revision/' : ''
const paths = support
  ? ['balanced.glb', 'dense.glb']
  : balance
    ? ['balanced.glb', 'tall.glb']
    : walk
      ? ['walk.glb', 'walk.glb']
      : trial
        ? ['a1/result.glb', 'b1/result.glb']
        : ['agentic3d/result.glb', 'blender/result.glb']
const data = paths.map((path) =>
  readFileSync(new URL(prefix + path, import.meta.url)).toString('base64'),
)
async function margins() {
  const { auditGlbSupport } = await import('../../src/sdk.js')
  const { fullBody, supportCheck } = await import('./loads.mjs')
  return Promise.all(
    data.map(async (file) => {
      const { timeline } = await auditGlbSupport(
        Buffer.from(file, 'base64'),
        supportCheck(fullBody, 240),
      )
      return timeline.map((r) => r.marginMm)
    }),
  )
}
const folder = mkdtempSync(join(tmpdir(), 'sway-'))
const { outputFiles } = await build({
  stdin: {
    contents: `
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
Object.assign(window,{T,GLTFLoader})`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
})
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: support ? 724 : 604 } })
  await page.setContent(
    `<style>body{background:#132433;margin:0;color:#fff;font:600 20px system-ui;display:flex}section{width:540px;text-align:center}header{line-height:64px}canvas{display:block}</style><section><header>${support ? '48 fps · 2 mm planning margin' : balance ? '60 + 60 mm links' : walk ? 'Four steps · Front' : trial ? 'Custom calculations' : 'Agentic3D'}</header></section><section><header>${support ? '240 fps · 6 mm planning margin' : balance ? '70 + 80 mm links' : walk ? 'Side' : trial ? 'Agentic3D helper' : 'Blender'}</header></section>`,
  )
  await page.addScriptTag({ content: outputFiles[0].text })
  await page.evaluate(
    async ({ files, walk, balance, series }) => {
      const { T, GLTFLoader } = window
      const shots = []
      for (const [i, file] of files.entries()) {
        const { scene, animations } = await new GLTFLoader().parseAsync(
          Uint8Array.from(atob(file), (c) => c.charCodeAt(0)).buffer,
          '',
        )
        const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
        renderer.setSize(540, 540)
        renderer.shadowMap.enabled = true
        renderer.shadowMap.type = T.PCFShadowMap
        document.querySelectorAll('section')[i].append(renderer.domElement)
        const camera = new T.OrthographicCamera(-0.232, 0.232, 0.232, -0.232, 0.01, 5)
        camera.position.set(0.48, 0.42, 1.1)
        if (walk) camera.position.set(i ? 1.2 : 0.32, 0.36, i ? 0.08 : 1.2)
        if (balance) camera.position.set(0.67, 0.39, 1.2)
        camera.lookAt(0, balance ? 0.208 : 0.186, walk ? 0.08 : 0)
        const mixer = new T.AnimationMixer(scene)
        mixer.clipAction(animations[0]).play()
        scene.traverse((o) => {
          if (o.isMesh) o.castShadow = true
        })
        const key = new T.DirectionalLight(0xfff5e9, 2.1)
        key.position.set(-0.52, 0.96, 0.48)
        key.castShadow = true
        Object.assign(key.shadow.camera, {
          left: -0.48,
          right: 0.48,
          top: 0.48,
          bottom: -0.48,
          near: 0.01,
          far: 3,
        })
        key.shadow.mapSize.set(1024, 1024)
        key.shadow.normalBias = 0.0004
        const rim = new T.DirectionalLight(0xc5eaff, 1.9)
        rim.position.set(0.6, 0.6, -1)
        const floor = new T.Mesh(
          new T.PlaneGeometry(20, 20),
          new T.MeshStandardMaterial({ color: 0xb7c2cb }),
        )
        floor.rotation.x = -Math.PI / 2
        floor.receiveShadow = true
        scene.add(key, rim, floor, new T.HemisphereLight(0xfffaff, 0xa8bfd0, 1.52))
        const graph = document.createElement('canvas')
        if (series) {
          graph.width = 540
          graph.height = 120
          renderer.domElement.after(graph)
        }
        shots.push((t) => {
          if (series) {
            const ctx = graph.getContext('2d'),
              values = series[i]
            ctx.clearRect(0, 0, 540, 120)
            ctx.font = '500 16px system-ui'
            ctx.fillStyle = '#fff'
            ctx.fillText('Support margin · 240 Hz', 26, 28)
            const min = Math.min(...values)
            ctx.fillStyle = min < 2 ? '#ff9983' : '#7fe1c9'
            ctx.fillText('Minimum  ' + min.toFixed(1) + ' mm', 336, 28)
            const x = (j) => 26 + (488 * (j + 1)) / 480,
              y = (v) => 68 - v * 0.76
            ctx.fillStyle = '#688090'
            ctx.fillRect(26, y(2), 488, 1)
            for (const [j, v] of values.entries()) {
              ctx.fillStyle = v < 2 ? '#ff8875' : '#7fe1c9'
              ctx.fillRect(x(j), Math.min(y(2), y(v)), 1.2, Math.max(1, Math.abs(y(2) - y(v))))
            }
            ctx.fillStyle = '#fff'
            ctx.fillRect(26 + 244 * t, 38, 2, 77)
          }
          mixer.setTime(t)
          renderer.render(scene, camera)
        })
      }
      window.show = (t) => shots.forEach((shot) => shot(t))
    },
    { files: data, walk, balance, series: support ? await margins() : null },
  )
  for (let i = 0; i < 48; i++) {
    await page.evaluate((t) => window.show(t), i / 24)
    const png = await page.screenshot({ path: join(folder, i + '.png') })
    if (i === (walk ? 18 : 12))
      writeFileSync(
        new URL(
          support
            ? 'support.png'
            : balance
              ? 'balance.png'
              : walk
                ? 'walk.png'
                : trial
                  ? 'trial.png'
                  : prefix + 'preview.png',
          import.meta.url,
        ),
        png,
      )
  }
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-framerate',
    '24',
    '-i',
    join(folder, '%d.png'),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-crf',
    '16',
    '-movflags',
    '+faststart',
    process.argv.slice(2).find((s) => !s.startsWith('--')) ?? 'sway.mp4',
  ])
} finally {
  await browser.close()
  rmSync(folder, { recursive: true, force: true })
}
