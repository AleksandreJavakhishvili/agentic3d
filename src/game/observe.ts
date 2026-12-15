import { readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { gameScript } from '../game.js'
import { totalTicks } from '../recording.js'
import { PNG } from 'pngjs'
import { measurePixels, measureForeground } from '../metrics.js'
import { patchSchema } from '../schema.js'
import { sha256 } from '../digest.js'
import { exportDirectory } from '../workspace.js'
import { evaluate, patch } from '../scene.js'
import type { Scene } from '../types.js'
import { stillReplay, replaySnapshots } from './capture.js'
import {
  renderCheck,
  failed,
  auditTicks,
  visibilityShape,
  summarize,
  checkVisibility,
  type Sample,
} from './visibility.js'

export const observationShape = {
  changes: patchSchema.optional(),
  replay: stillReplay
    .optional()
    .describe('Defaults to spawn. Omit tick to observe the end of the inputs.'),
  watch: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(16)
    .optional()
    .describe('Object IDs to check for occlusion, default player.'),
  width: z.int().min(128).max(1920).default(960),
  height: z.int().min(128).max(1920).default(640),
}

export const auditShape = {
  ...observationShape,
  ...visibilityShape,
  width: observationShape.width.default(480),
  height: observationShape.height.default(320),
}
type ObserverOptions =
  z.output<z.ZodObject<typeof observationShape>> | z.output<z.ZodObject<typeof auditShape>>
export async function observeGame(
  { scene, revision }: { scene: Scene; revision: number },
  options: ObserverOptions,
) {
  const frame = evaluate(options.changes ? patch(scene, options.changes) : scene)
  const { game } = frame.scene
  if (!game || !('mode' in game) || game.mode !== 'sandbox') throw Error('Expected sandbox game')
  const watch = [...new Set(options.watch ?? [game.player])]
  for (const name of watch)
    if (!Object.hasOwn(frame.model.objects, name)) throw Error('Unknown entity ' + name)
  const { width, height, replay } = options
  const inputs = replay?.inputs ?? []
  const end = totalTicks(inputs)
  const criteria = 'stride' in options ? options : undefined
  const requested = replay && 'tick' in replay ? (replay.tick ?? end) : end
  if (requested > end) throw Error('Expected replay tick from 0 to ' + end)
  const ticks = criteria ? auditTicks(criteria, width, height, watch.length) : [requested]
  const [{ chromium }, script, template] = await Promise.all([
    import('playwright-core'),
    gameScript(frame, 'observe-browser'),
    readFile(new URL('./sandbox.html', import.meta.url), 'utf8'),
  ])
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  try {
    const page = await browser.newPage({ offline: true, viewport: { width, height } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    // Use the packaged game's backdrop and stage. Exclude all controls and overlays.
    await page.setContent(
      template.replace(
        '<!-- game -->',
        () =>
          `<style>body{display:block}body>:not(main),#notice{display:none}body main{width:100%;height:100%;margin:0}</style><script>${script}</script>`,
      ),
    )
    await page.evaluate(
      ({ frame, watch }) => {
        window.inspectSandbox = window.openInspector(frame, watch)
      },
      { frame, watch },
    )
    const timeline: Sample[] = []
    let selected
    for await (const sample of replaySnapshots(frame, { inputs }, ticks)) {
      const { state } = sample
      if (criteria) {
        const { ticks, transforms, hidden } = state
        const { observations: objects, renderStats } = await page.evaluate(
          ({ pose, profile }) => window.inspectSandbox(pose, false, profile),
          {
            profile: !!criteria.renderBudget,
            pose: { ticks, camera: state.camera, transforms, positions: state.positions, hidden },
          },
        )
        const failures = checkVisibility(objects, criteria)
        const entry: Sample = {
          ...renderCheck(renderStats, criteria.renderBudget),
          ...(state.camera ? { camera: state.camera } : {}),
          tick: state.ticks,
          status: state.status,
          score: state.score,
          objects,
          failures,
        }
        timeline.push(entry)
        if (failed(entry) && !selected) selected = sample
      }
      if (state.status !== 'playing' || sample.requestedTick === ticks.at(-1)) {
        selected ??= sample
        break
      }
    }
    if (!selected) throw Error('Missing observation tick')
    const { state, requestedTick, backend } = selected
    const audit = criteria ? summarize(timeline, criteria) : undefined
    const {
      mask,
      palette,
      observations: visibility,
      renderStats,
      detail,
    } = await page.evaluate((state) => window.inspectSandbox(state, true), state)
    if (!renderStats) throw Error('Missing WebGL counters for captured frame')
    const pixels = await page.screenshot()
    if (errors.length) throw Error('Game preview failed: ' + errors[0])
    const folder = await exportDirectory(revision)
    try {
      const png = join(folder, 'game.png'),
        segmentation = join(folder, 'objects.png'),
        manifest = join(folder, 'observation.json')
      const labels = Buffer.from(mask, 'base64')
      const image = PNG.sync.read(pixels)
      const ids = PNG.sync.read(labels)
      if ([image, ids].some((p) => p.width !== width || p.height !== height))
        throw Error('Unexpected game preview dimensions')
      const codes = new Uint32Array(width * height)
      for (let i = 0; i < codes.length; i++) codes[i] = ids.data.readUIntBE(i * 4, 3)
      const observations = Object.fromEntries(
        watch.map((name) => {
          const observation = visibility[name]
          const color = palette[name]
          const metrics = observation.visiblePixels
            ? measureForeground(codes, image.data, undefined, Number.parseInt(color.slice(1), 16))
            : null
          if ((metrics?.pixels ?? 0) !== observation.visiblePixels)
            throw Error('Object mask mismatch for ' + name)
          return [name, { ...observation, color, metrics }]
        }),
      )
      const result = {
        temporary: !!options.changes,
        ...(detail && { detail }),
        renderStats,
        browser: browser.version(),
        revision,
        requestedTick,
        tick: state.ticks,
        status: state.status,
        score: state.score,
        ...(state.cloth ? { cloth: state.cloth } : {}),
        backend,
        ...(state.camera ? { camera: state.camera } : {}),
        audit,
        observations,
        metrics: measurePixels(image),
        review: join(folder, 'review.html'),
        png,
        segmentation,
        manifest,
        sha256: sha256(pixels),
        segmentationSha256: sha256(labels),
      }
      // Keep paths, edits, and input history out of the shareable review.
      const review = await readFile(new URL('./observation.html', import.meta.url), 'utf8')
      const data = JSON.stringify({
        name: frame.scene.name,
        revision,
        temporary: result.temporary,
        tick: state.ticks,
        score: state.score,
        status: state.status,
        palette,
        renderStats,
        observations,
        audit,
        timeline,
        camera: pixels.toString('base64'),
        mask,
      }).replaceAll('<', '\\u003c')
      await writeFile(
        result.review,
        review.replace('<!-- data -->', () => data),
      )
      await writeFile(png, pixels)
      await writeFile(segmentation, labels)
      await writeFile(
        manifest,
        JSON.stringify(
          {
            ...result,
            timeline,
            palette,
            inputs,
            changes: options.changes,
            sceneSha256: sha256(JSON.stringify(frame.scene)),
          },
          null,
          2,
        ),
      )
      return result
    } catch (e) {
      await rm(folder, { recursive: true, force: true })
      throw e
    }
  } finally {
    await browser.close()
  }
}
