export type Candidate = {
  id: string
  label: string
  cut: string
  tableRatio: number
  crownAngle: number
  pavilionAngle: number
  scene: unknown
  frames: string[]
  map: string
  returnFraction: number
  leakageFraction: number
  trappedFraction: number
  sparkle: number
}

export function report(items: Candidate[], angles: number[]): string {
  // Keep arbitrary scene strings inside the inert JSON script, including literal closing tags.
  const data = JSON.stringify({ items, angles }).replaceAll('<', '\\u003c')
  return /* HTML */ `<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <meta
          http-equiv="Content-Security-Policy"
          content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'"
        />
        <title>Diamond Lab · Exploratium</title>
        <style>
          :root {
            color-scheme: dark;
            --gold: #efcf98;
            --line: #333841;
            --muted: #aeb5c1;
            --cyan: #59dce7;
            --orange: #ffaa62;
            --purple: #bd99fc;
          }
          * {
            box-sizing: border-box;
          }
          body {
            margin: 0;
            background: radial-gradient(ellipse at top left, #19222b, transparent 55%), #0c0e12;
            color: #f6f3ed;
            font:
              15px/1.5 system-ui,
              sans-serif;
            font-variant-numeric: tabular-nums;
            min-height: 100vh;
          }
          main {
            width: min(1160px, 94%);
            margin: auto;
            padding: 32px 0 48px;
          }
          header,
          .controls,
          .picker,
          .geometry,
          .legend,
          .modes {
            display: flex;
            align-items: center;
            gap: 14px;
          }
          header {
            margin-bottom: 24px;
          }
          svg {
            color: var(--gold);
            width: 52px;
          }
          small {
            color: var(--gold);
            text-transform: uppercase;
            font-size: 11px;
            letter-spacing: 0.22em;
            font-weight: 600;
          }
          h1 {
            font:
              normal clamp(34px, 4vw, 48px)/1.1 Georgia,
              serif;
            letter-spacing: -0.04em;
            margin: 4px 0 0;
          }
          button,
          select {
            font: inherit;
            color: inherit;
            border: 1px solid var(--line);
            border-radius: 8px;
            background: #20242b;
            cursor: pointer;
            min-height: 42px;
            padding: 8px 14px;
          }
          button:hover,
          select:hover {
            border-color: var(--gold);
          }
          :focus-visible {
            outline: 2px solid var(--gold);
            outline-offset: 3px;
          }
          button:disabled,
          input:disabled {
            opacity: 0.45;
            cursor: default;
          }
          .controls,
          article {
            background: #15181e;
            border: 1px solid var(--line);
            border-radius: 16px;
          }
          .controls {
            padding: 12px;
            margin-bottom: 18px;
          }
          .modes {
            gap: 2px;
            background: #0a0d11;
            padding: 3px;
            border-radius: 10px;
          }
          .modes button {
            background: none;
            border-color: transparent;
            color: var(--muted);
          }
          .modes [aria-pressed='true'] {
            background: var(--gold);
            color: #241c11;
            font-weight: 600;
          }
          #play {
            min-width: 98px;
          }
          input {
            min-width: 0;
            flex: 1;
            accent-color: var(--gold);
            height: 30px;
            cursor: pointer;
          }
          output {
            color: var(--gold);
            min-width: 5ch;
            text-align: right;
          }
          .legend,
          .geometry,
          dt,
          p,
          footer,
          label {
            color: var(--muted);
            font-size: 13px;
          }
          .legend {
            flex-wrap: wrap;
            gap: 6px 20px;
            margin: 0 0 16px;
          }
          .legend strong {
            font-weight: 500;
            color: #fff;
          }
          #panels {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 18px;
          }
          .single {
            max-width: 710px;
          }
          .single #panels {
            grid-template-columns: 1fr;
          }
          article {
            overflow: hidden;
          }
          .picker {
            padding: 14px 18px;
          }
          .slot {
            font:
              24px Georgia,
              serif;
            color: var(--gold);
          }
          select {
            flex: 1;
            min-width: 0;
            font-weight: 600;
            text-overflow: ellipsis;
          }
          .download {
            background: transparent;
            color: var(--gold);
            font-size: 13px;
          }
          img {
            display: block;
            width: 100%;
            height: clamp(260px, min(41vw, 46vh), 540px);
            object-fit: contain;
            background: #080a0e;
          }
          .geometry {
            padding: 14px 18px;
            flex-wrap: wrap;
            gap: 5px 14px;
            border-bottom: 1px solid var(--line);
          }
          .cut {
            color: #fff;
            margin-right: auto;
            overflow-wrap: anywhere;
          }
          dl {
            display: grid;
            grid-template-columns: repeat(4, 1fr);
            margin: 18px;
            gap: 10px;
          }
          dd {
            margin: 3px 0 0;
            font-size: clamp(18px, 2vw, 25px);
            letter-spacing: -0.035em;
          }
          .upper {
            --tone: var(--cyan);
          }
          .leak {
            --tone: var(--orange);
          }
          .unresolved {
            --tone: var(--purple);
          }
          .key:before {
            content: '';
            display: inline-block;
            width: 8px;
            height: 8px;
            background: var(--tone);
            border-radius: 50%;
            margin-right: 6px;
          }
          .bar {
            display: flex;
            margin: 0 18px 20px;
            border-radius: 4px;
            overflow: hidden;
            height: 5px;
          }
          .bar span {
            background: var(--tone);
          }
          footer {
            margin: 22px 0;
            max-width: 95ch;
          }
          footer b {
            color: #eee;
            font-weight: 500;
          }
          [hidden] {
            display: none !important;
          }
          @media (max-width: 970px) {
            dl {
              grid-template-columns: 1fr 1fr;
            }
            .controls {
              flex-wrap: wrap;
              gap: 8px;
            }
            .modes {
              width: 100%;
            }
            .modes button {
              flex: 1;
            }
            .picker {
              gap: 8px;
              padding: 12px;
            }
          }
          @media (max-width: 740px) {
            main {
              padding-top: 16px;
            }
            #panels {
              grid-template-columns: 1fr;
            }
            .controls {
              position: sticky;
              top: 4px;
              z-index: 1;
              box-shadow: 0 8px 26px #0005;
            }
            label {
              display: none;
            }
            img {
              height: min(84vw, 44vh);
            }
            button {
              padding: 8px;
            }
            #play {
              min-width: 80px;
            }
          }
        </style>
      </head>
      <body>
        <main>
          <header>
            <svg
              viewBox="0 0 52 46"
              fill="none"
              stroke="currentColor"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                d="M2 15 13 3H39L50 15 26 43Z M2 15H50 M13 3 16 15 26 3 36 15 39 3 M16 15 26 43 36 15"
              />
            </svg>
            <div>
              <small>Exploratium</small>
              <h1>Diamond Lab</h1>
            </div>
          </header>
          <div class="controls">
            <div class="modes" role="group" aria-label="View">
              <button id="light" aria-pressed="true">Render</button>
              <button id="map" aria-pressed="false">Ray map</button>
            </div>
            <button id="play">▶ Play</button>
            <label for="rotation">Light rotation</label>
            <input id="rotation" type="range" min="0" value="0" aria-label="Light rotation" />
            <output for="rotation"></output>
          </div>
          <div class="legend" hidden>
            <strong>Face-up loose stone, even for mounted scenes</strong>
            <span class="key upper">Cyan · Upper exit</span>
            <span class="key leak">Orange · Leakage</span>
            <span class="key unresolved">Purple · Unresolved</span>
          </div>
          <div id="panels"></div>
          <template>
            <article>
              <div class="picker">
                <span class="slot"></span>
                <select></select>
                <button class="download">↓ Scene JSON</button>
              </div>
              <img />
              <div class="geometry">
                <b class="cut"></b><span>Table <b class="table"></b></span
                ><span>Crown <b class="crown"></b></span><span>Pavilion <b class="pavilion"></b></span>
              </div>
              <dl>
                <div>
                  <dt class="key upper">Upper exit</dt>
                  <dd></dd>
                </div>
                <div>
                  <dt class="key leak">Leakage</dt>
                  <dd></dd>
                </div>
                <div>
                  <dt class="key unresolved">Unresolved</dt>
                  <dd></dd>
                </div>
                <div>
                  <dt>Sparkle</dt>
                  <dd></dd>
                </div>
              </dl>
              <div class="bar" aria-hidden="true">
                <span class="upper"></span><span class="leak"></span><span class="unresolved"></span>
              </div>
            </article>
          </template>
          <footer>
            <p>
              <b>Ray estimates.</b> The map traces parallel rays from directly above the loose stone.
              Percentages count only rays that hit it. Upper exit means a ray left traveling upward, even
              if it missed the viewer. Leakage means it left traveling downward or horizontally.
              Unresolved means the trace ended without a recorded exit. Sampling and tracing limits
              affect these estimates. They cannot establish a cut grade.
            </p>
            <p>
              <b>Sparkle (0–1).</b> Mean absolute change in display luminance between successive light
              angles, averaged over the entire image. Larger values indicate more visible change.
              Framing, exposure, the setting and the angle step can all affect the result.
            </p>
          </footer>
        </main>
        <script type="application/json" id="data">
          ${data}
        </script>
        <script>
          const { items, angles } = JSON.parse(document.querySelector('#data').textContent)
          const slider = document.querySelector('#rotation')
          const output = document.querySelector('output')
          const play = document.querySelector('#play')
          const light = document.querySelector('#light')
          const map = document.querySelector('#map')
          const panels = document.querySelector('#panels')
          const views = []
          let mapping = false
          let timer
          slider.max = String(Math.max(0, angles.length - 1))
          document.querySelector('main').classList.toggle('single', items.length === 1)

          function draw() {
            const index = slider.valueAsNumber
            const angle = angles[index] === undefined ? '—' : angles[index] + '°'
            output.value = angle
            slider.setAttribute('aria-valuetext', angle)
            for (const { img, select } of views) {
              const item = items[select.selectedIndex]
              const url = mapping ? item.map : item.frames[index]
              img.alt = item.label + ' · ' + (mapping ? 'Face-up ray map' : 'Light at ' + angle)
              if (url?.startsWith('data:image/png;base64,')) img.src = url
              else img.removeAttribute('src')
            }
          }

          function percent(value) {
            return (100 * value).toFixed(1) + '%'
          }
          function addPanel(slot, index) {
            const panel = document.querySelector('template').content.firstElementChild.cloneNode(true)
            const select = panel.querySelector('select')
            const img = panel.querySelector('img')
            panel.querySelector('.slot').textContent = slot
            select.setAttribute('aria-label', 'Candidate ' + slot)
            for (const item of items) select.add(new Option(item.label, item.id))
            select.selectedIndex = index
            select.disabled = items.length === 1
            views.push({ select, img })
            function update() {
              const item = items[select.selectedIndex]
              panel.querySelector('.cut').textContent = item.cut
              panel.querySelector('.table').textContent = percent(item.tableRatio)
              panel.querySelector('.crown').textContent = item.crownAngle + '°'
              panel.querySelector('.pavilion').textContent = item.pavilionAngle + '°'
              const fractions = [item.returnFraction, item.leakageFraction, item.trappedFraction]
              const values = [...fractions.map(percent), item.sparkle.toFixed(4)]
              panel.querySelectorAll('dd').forEach((node, i) => (node.textContent = values[i]))
              panel
                .querySelectorAll('.bar span')
                .forEach((node, i) => (node.style.width = percent(fractions[i])))
            }
            select.onchange = () => {
              update()
              draw()
            }
            panel.querySelector('.download').onclick = () => {
              const item = items[select.selectedIndex]
              const link = document.createElement('a')
              link.download = (item.id.replace(/[^a-zA-Z0-9_-]/g, '_') || 'diamond') + '.scene.json'
              link.href = URL.createObjectURL(
                new Blob([JSON.stringify(item.scene, null, 2)], { type: 'application/json' }),
              )
              link.click()
              setTimeout(() => URL.revokeObjectURL(link.href), 1000)
            }
            panels.append(panel)
            update()
          }

          function stop() {
            clearInterval(timer)
            timer = undefined
            play.textContent = '▶ Play'
          }
          play.onclick = () => {
            if (timer !== undefined) return stop()
            play.textContent = 'Ⅱ Pause'
            timer = setInterval(() => {
              slider.value = String((slider.valueAsNumber + 1) % angles.length)
              draw()
            }, 250)
          }
          slider.oninput = () => {
            stop()
            draw()
          }
          function setMap(active) {
            stop()
            mapping = active
            light.setAttribute('aria-pressed', String(!active))
            map.setAttribute('aria-pressed', String(active))
            document.querySelector('.legend').hidden = !active
            play.disabled = slider.disabled = active || angles.length < 2
            draw()
          }
          light.onclick = () => setMap(false)
          map.onclick = () => setMap(true)
          if (items.length) {
            addPanel('A', 0)
            if (items.length > 1) addPanel('B', 1)
            setMap(false)
          } else {
            document.querySelector('.controls').hidden = true
            panels.textContent = 'No candidates to review.'
          }
        </script>
      </body>
    </html>`
}
