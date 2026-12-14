import { glb } from './glb.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { local, root } from './workspace.js'
import { Store } from './store.js'
import { evaluate } from './scene.js'
import { shots, folder, snapshot } from './gallery.js'
export async function startViewer({ port = 0, dist = join(root, 'dist') } = {}) {
  const db = new DatabaseSync(join(local, 'studio.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout=5000')
    const latest = db.prepare('SELECT revision,scene FROM revisions ORDER BY revision DESC LIMIT 1')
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
        if (url === '/api/state' || url === '/api/frame') {
          const row = latest.get()
          if (!row) throw Error('Missing scene')
          const state = { revision: Number(row.revision), scene: JSON.parse(String(row.scene)) }
          res.setHeader('Content-Type', 'application/json')
          res.end(
            JSON.stringify(
              url === '/api/state'
                ? { ...state, shots: await shots(state.revision) }
                : { revision: state.revision, ...evaluate(state.scene) },
            ),
          )
          return
        }
        const model = url.match(/^\/api\/model\/(\d+)(?:\/(r\d+-[a-zA-Z0-9]+))?\.glb$/)
        if (model) {
          const row = latest.get()
          if (!row || String(row.revision) !== model[1]) {
            res.writeHead(409).end()
            return
          }
          const state = { revision: Number(row.revision), scene: JSON.parse(String(row.scene)) }
          const saved = await snapshot(state, model[2]).catch(() => null)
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
        const id = url.match(/^\/shots\/(r\d+-[a-zA-Z0-9]+)\.png$/)?.[1]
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
    server.once('close', () => db.close())
    const address = server.address()!
    if (typeof address === 'string') throw Error('Expected a TCP listener')
    return { server, origin: 'http://127.0.0.1:' + address.port }
  } catch (error) {
    db.close()
    throw error
  }
}

if (import.meta.main && !process.versions.electron) {
  // Preserve the development server's first-run project initialization.
  new Store().close()
  const { origin } = await startViewer({ port: Number(process.env.PORT ?? 4173) })
  console.log('Exploratium • ' + origin)
}
