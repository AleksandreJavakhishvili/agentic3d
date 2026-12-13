import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { root, Store } from './store.js'
import { evaluate } from './scene.js'
import { shots, folder } from './gallery.js'
const store = new Store()
const port = Number(process.env.PORT ?? 4173)
createServer(async (req, res) => {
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
      const state = store.get()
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
    const id = url.match(/^\/shots\/(r\d+-[a-zA-Z0-9]+)\.png$/)?.[1]
    const asset = url.match(/^\/assets\/[\w-]+\.(js|css)$/)?.[1]
    if (!id && !asset && url !== '/') {
      res.writeHead(404).end()
      return
    }
    const file = id
      ? join(folder, id, 'render.png')
      : join(root, 'dist', url === '/' ? 'index.html' : url)
    res.setHeader(
      'Content-Type',
      id ? 'image/png' : asset === 'js' ? 'text/javascript' : asset === 'css' ? 'text/css' : 'text/html',
    )
    res.end(await readFile(file))
  } catch {
    res.writeHead(500).end()
  }
}).listen(port, '127.0.0.1', () => console.log('Exploratium • http://127.0.0.1:' + port))
