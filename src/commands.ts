import { join } from 'node:path'
import { shots, folder } from './gallery.js'
import { inventory } from './inspect.js'
import { exportProject } from './export.js'
import { patchSchema, sceneSchema } from './schema.js'
import { z } from 'zod'
import { evaluate, patch, describeGenerators } from './scene.js'
import { render } from './render.js'
import type { Store } from './store.js'

const revision = z.number().int().positive()
const write = {
  base: revision.describe('Current revision from inspect'),
  label: z.string().trim().min(1).max(120),
}
function command<S extends z.ZodRawShape>(
  description: string,
  shape: S,
  fn: (store: Store, args: z.output<z.ZodObject<S>>) => unknown,
) {
  const schema = z.strictObject(shape)
  return {
    description,
    schema,
    run: async (store: Store, args: unknown) => fn(store, schema.parse(args)),
  }
}
export const commands = {
  renders: command(
    'List completed renders with paths, exposure metrics and optional exact scene snapshots.',
    { revision: revision.optional(), includeScene: z.boolean().default(false) },
    async (store, args) => {
      const { revision } = store.get(args.revision)
      return (await shots(revision)).map(({ scene, ...s }) => ({
        ...s,
        scene: args.includeScene ? scene : undefined,
        png: join(folder, s.id, 'render.png'),
        blend: s.blend ? join(folder, s.id, 'scene.blend') : undefined,
      }))
    },
  ),
  objects: command(
    'Inspect instances, world transforms and bounding boxes in millimetres.',
    {
      revision: revision.optional(),
      material: z.string().optional(),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(100).default(20),
    },
    (store, args) => {
      const record = store.get(args.revision)
      return {
        revision: record.revision,
        ...inventory(evaluate(record.scene).model, args.offset, args.limit, args.material),
      }
    },
  ),
  export: command(
    'Save editable JSON and portable binary glTF in metres, Y up.',
    { revision: revision.optional() },
    (store, args) => {
      const record = store.get(args.revision)
      return exportProject(evaluate(record.scene), record.revision)
    },
  ),
  inspect: command(
    'Read a portable scene, its revision and instance counts.',
    { revision: revision.optional() },
    (store, args) => {
      const record = store.get(args.revision)
      const { model } = evaluate(record.scene)
      const instances = Object.values(model.objects)
      return {
        ...record,
        objects: instances.length,
        triangles: instances.reduce((n, o) => n + model.meshes[o.mesh].indices.length / 3, 0),
      }
    },
  ),
  generators: command('List available procedural generators and parameter limits.', {}, () =>
    describeGenerators(),
  ),
  history: command(
    'List recent scene revisions, newest first.',
    { limit: z.number().int().min(1).max(500).default(30) },
    (store, args) => store.history(args.limit),
  ),
  edit: command(
    'Commit a partial scene change atomically. Named materials and lights merge field by field.',
    { ...write, changes: patchSchema },
    (store, a) => store.edit(a.base, a.label, a.changes),
  ),
  replace: command(
    'Load a complete scene as a new revision.',
    { ...write, scene: sceneSchema },
    (store, a) => store.commit(a.base, a.label, a.scene),
  ),
  restore: command(
    'Copy an earlier revision into a new revision without erasing history.',
    { ...write, revision },
    (store, a) => store.commit(a.base, a.label, store.get(a.revision).scene),
  ),
  render: command(
    'Render Cycles PNG and report whole-image exposure metrics. Optional changes are temporary. Request blend for a Blender file.',
    {
      label: z.string().trim().min(1).max(64).default('Studio render'),
      revision: revision.optional(),
      changes: patchSchema.optional(),
      width: z.number().int().min(64).max(4096).default(800),
      height: z.number().int().min(64).max(4096).default(600),
      samples: z.number().int().min(1).max(512).default(16),
      blend: z.boolean().default(false),
    },
    (store, a) => {
      const record = store.get(a.revision)
      return render(
        evaluate(a.changes ? patch(record.scene, a.changes) : record.scene),
        record.revision,
        a,
      )
    },
  ),
}
export function execute(store: Store, name: string, input: unknown) {
  if (!Object.hasOwn(commands, name)) throw Error('Unknown command ' + name)
  return commands[name as keyof typeof commands].run(store, input)
}
