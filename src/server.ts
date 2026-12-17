import { previewClip } from './motion.js'
import { previewDuration, previewFps } from './clip.js'
import { glb } from './glb.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { compareRevisions } from './revisions.js'
import { once } from 'node:events'
import { local, root } from './workspace.js'
import { sha256 } from './digest.js'
import { Store, UnknownRevision } from './store.js'
import { evaluate } from './scene.js'
import { shots, folder, snapshot, savedShot, renderIdPattern } from './gallery.js'
export async function startViewer({ port = 0, dist = join(root, 'dist') } = {}) {
  const store = new Store(join(local, 'studio.sqlite'), true)
  try {
    const server = createServer(async (req, res) => {
      const port = req.socket.localPort
      const url = req.url || ''
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'",
      )
      if (
        req.method !== 'GET' ||
        !['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host ?? '')
      ) {
        res.writeHead(403).end()
        return
      }
      try {
        if (url === '/api/state') {
          const revision = store.head()
          const images = await shots(revision, store)
          // Revisions and completed shot files are immutable. Avoid loading large
          // scene buffers on a poll when neither changed.
          const tag =
            '"' + revision + '-' + sha256(JSON.stringify(images.map((image) => image.id))) + '"'
          res.setHeader('ETag', tag)
          if (req.headers['if-none-match'] === tag) {
            res.writeHead(304).end()
            return
          }
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ...store.get(revision), shots: images }))
          return
        }
        if (url === '/api/frame') {
          const state = store.get()
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ revision: state.revision, ...evaluate(state.scene) }))
          return
        }
        if (url === '/api/history') {
          const entries = store.history(500)
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ revision: entries[0].revision, entries }))
          return
        }
        const comparison = url.match(/^\/api\/diff\/([1-9]\d*)\/([1-9]\d*)\/(\d+)$/)
        if (comparison) {
          const [base, revision, offset] = comparison.slice(1).map(Number)
          if (![base, revision, offset].every(Number.isSafeInteger)) {
            res.writeHead(400).end()
            return
          }
          try {
            const report = compareRevisions(store, base, revision, { offset, limit: 30 })
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(report))
          } catch (error) {
            if (!(error instanceof UnknownRevision)) throw error
            res.writeHead(404).end()
          }
          return
        }
        const motion = url.match(/^\/api\/motion\/([1-9]\d*)\.(json|glb)$/)
        if (motion) {
          const { revision, scene } = store.get()
          if (String(revision) !== motion[1]) return void res.writeHead(409).end()
          if (!scene.animation && !scene.physics) return void res.writeHead(404).end()
          try {
            if (motion[2] === 'glb') {
              const bytes = await glb(evaluate(scene), {
                motion: { duration: previewDuration(scene), fps: previewFps },
              })
              res.setHeader('Content-Type', 'model/gltf-binary')
              res.setHeader('Content-Disposition', 'attachment')
              res.end(bytes)
            } else {
              const clip = await previewClip(scene, () => res.destroyed)
              if (!clip) return
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify(clip))
            }
          } catch (error) {
            res.writeHead(422, { 'Content-Type': 'text/plain' }).end(String(error))
          }
          return
        }
        const model = url.match(/^\/api\/model\/(\d+)(?:\/([^/]+))?\.glb$/)
        if (model) {
          const state = store.get()
          if (String(state.revision) !== model[1]) {
            res.writeHead(409).end()
            return
          }
          const saved = await snapshot(store, state, model[2]).catch(() => null)
          if (!saved) {
            res.writeHead(404).end()
            return
          }
          const bytes = await glb(evaluate(saved.scene), { aspect: saved.aspect })
          res.setHeader('Content-Type', 'model/gltf-binary')
          res.setHeader('Content-Disposition', 'attachment')
          res.end(bytes)
          return
        }
        const id = url.match(/^\/shots\/([^/]+)\.png$/)?.[1]
        if (id) {
          const revision = Number(renderIdPattern.exec(id)?.[1])
          if (
            !Number.isSafeInteger(revision) ||
            !(await savedShot(store, revision, id).catch(() => null))
          ) {
            res.writeHead(404).end()
            return
          }
        }
        const asset = url.match(/^\/assets\/[\w-]+\.(js|css)$/)?.[1]
        if (!id && !asset && url !== '/') {
          res.writeHead(404).end()
          return
        }
        const file = id ? join(folder, id, 'render.png') : join(dist, url === '/' ? 'index.html' : url)
        res.setHeader(
          'Content-Type',
          id
            ? 'image/png'
            : asset === 'js'
              ? 'text/javascript'
              : asset === 'css'
                ? 'text/css'
                : 'text/html',
        )
        res.end(await readFile(file))
      } catch {
        res.writeHead(500).end()
      }
    })
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    server.once('close', () => store.close())
    const address = server.address()!
    if (typeof address === 'string') throw Error('Expected a TCP listener')
    return { server, origin: 'http://127.0.0.1:' + address.port }
  } catch (error) {
    store.close()
    throw error
  }
}

if (import.meta.main && !process.versions.electron) {
  // Preserve the development server's first-run project initialization.
  new Store().close()
  const { origin } = await startViewer({ port: Number(process.env.PORT ?? 4173) })
  console.log('Agentic3D • ' + origin)
}
