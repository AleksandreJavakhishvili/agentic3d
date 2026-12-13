# Measured native lighting

Use the CLI or MCP command `optimize_lighting` with a revision and optional search budget. Try this command on the ring.

```sh
npm run -s x optimize_lighting '{"budget":4,"targetLuma":150}'
```

Review `result.png` and compare `result.score` and `result.metrics` with
`result.candidates[0]`, the unchanged scene. Each candidate includes its own PNG path,
score, foreground metrics and edit patch. The top level repeats the highest scoring
candidate and includes the resolved settings and revision. Ties favor the earlier render.
Every trial persists as a gallery shot under the source revision. No revision is created.

To accept a recommendation, pass `{ base: result.revision, label: 'Lighting study', changes: result.changes }`
to `edit`. Skip the edit when `changes` is empty. If the revision has advanced, review
the new scene before applying a patch.

## Render budget and goals

| Option | Default | Range | Meaning |
| --- | ---: | ---: | --- |
| budget | 5 | 1–8 | Maximum sequential renders, including the baseline |
| width | 320 | 64–640 | PNG width in pixels |
| height | 240 | 64–640 | PNG height in pixels |
| samples | 4 | 1–32 | native samples per pixel |
| targetLuma | 145 | 0–255 | Desired mean foreground brightness |
| minContrast | 45 | 0–127.5 | Minimum foreground luma standard deviation |
| maxClipping | 0.02 | 0–1 | Allowed fraction of clipped foreground pixels |

The search estimates an exposure correction from the measured brightness error,
limited to three stops. It tries doubling key power while halving fill power and
then the inverse, both at the better of the initial exposures. Active lights named
`key` and `fill` have priority. Other positive-power lights substitute in scene order.
With one active light only its power varies. With none the search varies exposure alone.
Remaining trials refine exposure around the current winner. Duplicate patches are skipped.

## Measurement

The optimizer projects evaluated triangles through the orthographic camera once.
Pixel centers inside the model silhouette count toward `pixels`. This excludes the
backdrop and holes while including glass and its transmitted light. This geometric
estimate can differ from native at antialiased edges or where the studio floor
occludes geometry. An empty mask stops the search before the first render.

For each rendered PNG, luma is the weighted sum of display RGB bytes with weights
0.2126, 0.7152 and 0.0722. A pixel counts toward `clipping` if its brightest channel
is at least 254 or at most 2. Gallery metrics still cover the entire frame.

```text
loss = abs(meanLuma - targetLuma) / 255
     + max(0, minContrast - contrast) / 127.5
     + 2 * max(0, clipping - maxClipping)
score = 100 / (1 + loss)
```

A score of 100 meets all goals exactly or within their thresholds. Low sample
counts can inflate contrast through noise. Review the winning PNG at final quality
before committing consequential changes.

Run `TEST_RENDER=1 node_modules/.bin/tsx --test tests/lighting.test.ts` from
`studio/` for the isolated native checks.
