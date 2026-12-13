import { patchSchema } from './schema.js'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluate, patch } from './scene.js'
import example from '../examples/allegra.json' with { type: 'json' }
import type { Scene } from './types.js'
import type { z } from 'zod'
export const root = dirname(dirname(fileURLToPath(import.meta.url)))
export const local = process.env.EXPLORATIUM_HOME || join(root, '.local')
type Entry = { revision: number; scene: Scene }
export class Store {
  private db: DatabaseSync
  constructor(path = join(local, 'studio.sqlite')) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS revisions(revision INTEGER PRIMARY KEY,created TEXT DEFAULT CURRENT_TIMESTAMP,label TEXT NOT NULL,scene TEXT NOT NULL)`)
    if (!this.history(1).length)
      this.db
        .prepare("INSERT OR IGNORE INTO revisions(revision,label,scene) VALUES(1,'Initial scene',?)")
        .run(JSON.stringify(evaluate(example).scene))
  }
  get(revision?: number): Entry {
    const row =
      revision === undefined
        ? this.db.prepare('SELECT * FROM revisions ORDER BY revision DESC LIMIT 1').get()
        : this.db.prepare('SELECT * FROM revisions WHERE revision=?').get(revision)
    if (!row) throw Error('Unknown revision ' + revision)
    return { revision: Number(row.revision), scene: JSON.parse(String(row.scene)) }
  }
  history(limit = 30) {
    return this.db
      .prepare('SELECT revision,created,label FROM revisions ORDER BY revision DESC LIMIT ?')
      .all(limit)
  }
  commit(base: number, label: string, input: unknown) {
    const { scene } = evaluate(input)
    const row = this.db
      .prepare(
        'INSERT INTO revisions(label,scene) SELECT ?,? WHERE (SELECT max(revision) FROM revisions)=?',
      )
      .run(label, JSON.stringify(scene), base)
    if (!row.changes) throw Error('Revision conflict. Inspect the latest revision before editing.')
    return { revision: Number(row.lastInsertRowid), scene }
  }
  edit(base: number, label: string, changes: z.infer<typeof patchSchema>) {
    return this.commit(base, label, patch(this.get(base).scene, changes))
  }
  close() {
    this.db.close()
  }
}
