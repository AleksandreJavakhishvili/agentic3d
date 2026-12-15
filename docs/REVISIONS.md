# Reviewing work from multiple agents

Each workspace has one linear sequence of immutable revisions. Use `history` to find earlier revision numbers. Open **Scene → Revision history** in the browser or desktop viewer to compare the saved head with one of the last 499 earlier revisions. This compares authored scenes. Temporary renders and their lighting overrides stay in the gallery.

## Read selected fields

Use `select` with `inspect`, `edit`, `replace` or `restore` to bound the reply. Omit it to receive the full scene as usual. The same option works through CLI, MCP and SDK. A write returns fields from the accepted revision, including defaults and normalized values. This avoids a second read that might see another agent's edits.

```ts
const select = ['/exposure', '/camera/eye/2']
const current = await studio.call('inspect', { select })
const exposure = current.fields['/exposure']
if ('value' in exposure && typeof exposure.value === 'number') {
  const saved = await studio.call('edit', {
    base: current.revision, label: 'Lighten',
    changes: { exposure: exposure.value + 0.25 }, select,
  })
  console.log(saved.revision, saved.fields)
}
```

Use up to 32 nonempty JSON Pointers, each up to 240 characters. A path from `diff` works directly. Escape a literal slash as `~1` and a tilde as `~0`. Array indices start at zero. Names are case sensitive. Each unique key in `fields` holds one of the following.

- `{value: ...}` holds the requested data, including null.
- `{missing: true}` indicates an absent path. A missing path is a valid result, including after a deletion.
- `{bytes, sha256}` describes a value above 512 UTF-8 bytes of compact JSON. Select a deeper path or omit selection when you need the whole value.

Pass `select: []` to get the revision and an empty fields object. Inspection also returns object and triangle counts. Invalid pointer syntax fails before writing. Selection only controls the reply. The engine still evaluates the scene, enforces the revision guard and stores the complete project.

## Inspect a change

```sh
npm run -s x history '{"limit":10}'
npm run -s x diff '{"base":1,"revision":2}'
```

Omit `revision` to compare with the current head. Pin both numbers when paging. The response includes `base`, `revision`, `total`, `offset` and `changes`. Defaults are offset zero and limit 30, with up to 100 entries per page.

Each entry has a JSON Pointer path, kind and the relevant before or after values. For example, a panel power change appears under `/lights/key/power`. Object keys sort lexically. Added or removed subtrees and arrays each count as one change, except for equal-sized heightfield grids. Their changed samples appear in row order as individual paths such as `/shapes/basin/heights/1/3` for column 3, row 1. A value whose compact JSON representation exceeds 512 UTF-8 bytes is represented by its byte count and SHA-256 digest. Use `inspect` on the pinned revision for full geometry.

## Review a patch before retrying

Pass the revision that the author actually used as `base`. Supply the original edit patch unchanged.

```sh
npm run -s x review_edit '{"base":1,"changes":{"lights":{"key":{"power":2000}}}}'
```

`review_edit` validates the patch on its original base, checks for overlapping writes, and evaluates the patch against the latest saved scene. It never writes a revision. An invalid original patch is a tool error. An invalid replay returns `canApply: false` and an error, for instance when another agent removed a required parent. An overlapping edit reports up to 100 conflicting paths and a complete count. The proposed diff is relative to the latest scene, even if the replay would overwrite someone else's change.

- On existing parts, instances, lights and materials, separate fields can change independently. Adding or deleting an entire item checks ownership of the whole item.
- Named assets, shapes and prefabs are compared as units. Recomputing normals checks the source asset. Camera fields, environment fields and generator parameters are checked individually.
- [Height edits](MODELING.md#shape-definitions) check only the samples explicitly written, even in overlapping rectangles. A resize or change of shape kind conflicts at the shape path. A full shape replacement retains the whole-shape check. Review changes to part dimensions, pose and triangle diagonals separately because they affect how unchanged samples appear in world space.
- Other arrays and replacement configurations such as physics, animation, game and drone are atomic. A `solver` patch updates only the requested backend, substep count or velocity motor integration settings but still checks the entire `/physics` path for conflicts. A generator change requires fresh review.
- A field already set to the requested value is compatible. A patch explicitly writing the original value can conflict with a newer value.

Review the proposed effects even when `canApply` is true. Compatible edits to different fields can interact visually or physically. The following SDK pattern assumes the patch has been reviewed and authorized.

```ts
const changes = { lights: { key: { power: 2000 } } }
const review = await studio.call('review_edit', { base: authoredRevision, changes })
if (review.canApply && review.total > 0) {
  await studio.call('edit', { base: review.revision, label: 'Adjust key power', changes })
}
```

The write still compares its base atomically. If another write wins during review, repeat the review from the author's original base. To undo a saved change, `restore` copies a prior snapshot to a new revision. It also requires the current base and replaces the entire scene, including unrelated changes.

## Viewer polling

The read-only server uses the saved revision and completed shot IDs to identify unchanged responses. A conditional poll for the same state receives HTTP 304. A new saved revision or a new completed render invalidates that response. Revision history loads only when the disclosure opens. **Fit all** includes distant backdrops. **Reset view** restores the authored camera with a square safe area on narrow screens.

## Compare saved images

The CLI, SDK and MCP expose `compare_renders`. Each `render` returns a `revision` and `renderId`. For an older image use the `id` from `renders` at the corresponding revision. Temporary renders can share the same revision.

```ts
const { revision } = await studio.call('inspect', {})
const settings = { revision, width: 512, height: 512, samples: 32 }
const first = await studio.call('render', { ...settings, label: 'Original' })
const second = await studio.call('render', {
  ...settings, label: 'Rebuilt normals', normalPolicy: 'repair',
})
const review = await studio.call('compare_renders', {
  first: { revision, renderId: first.renderId },
  second: { revision, renderId: second.renderId },
  tolerance: 2,
})
console.log(review.path, review.metrics)
```

Open the returned HTML offline to compare the original images side by side, move a wipe across the frame or amplify absolute RGB differences fourfold. Reveal labels after choosing. SHA-256 digests determine the A/B order independently of the input order for distinct PNGs. The returned `hashes` follow input order and `displayOrder` contains zero-based input indices. Labels are embedded in the file, so blind review depends on leaving them hidden.

Images must have the same pixel dimensions. Error measurements use all decoded 8-bit RGB channels and ignore alpha. A pixel counts as changed when any channel differs by more than the integer tolerance (0–255, default 0). The threshold affects only the count, fraction and bounding rectangle. The rectangle uses top-left pixel coordinates and is null for no changes. Identical RGB values yield zero RMSE and the string `Infinity` for PSNR. Use these numbers for regression tests on matched views. Different geometry or camera placement can produce large errors even when both pictures look good.
