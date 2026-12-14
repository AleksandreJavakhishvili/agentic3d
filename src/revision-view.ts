import type { compareRevisions } from './revisions.js'
type History = {
  revision: number
  entries: { revision: number; label: string; created: string }[]
}
type Diff = ReturnType<typeof compareRevisions>
type Change = Diff['changes'][number]
const pageSize = 30

function field(change: Change) {
  const item = document.createElement('li')
  item.dataset.kind = change.kind
  const badge = document.createElement('span')
  badge.textContent = change.kind
  const path = document.createElement('code')
  path.textContent = change.path || '(root)'
  item.append(badge, path)
  for (const side of ['before', 'after'] as const) {
    if (!(side in change)) continue
    const label = document.createElement('span')
    label.textContent = side === 'before' ? 'Before' : 'After'
    const code = document.createElement('code')
    const value = change[side]
    if (
      value &&
      typeof value === 'object' &&
      'bytes' in value &&
      'sha256' in value &&
      typeof value.bytes === 'number' &&
      typeof value.sha256 === 'string' &&
      Object.keys(value).length === 2
    ) {
      code.textContent = value.bytes.toLocaleString() + ' bytes · SHA-256 ' + value.sha256
    } else code.textContent = JSON.stringify(value)
    item.append(label, code)
  }
  return item
}

export function revisionView(drawer: HTMLElement) {
  const panel = drawer.querySelector<HTMLDetailsElement>('#history')!
  const picker = panel.querySelector<HTMLSelectElement>('#historyBase')!
  const head = panel.querySelector('#historyHead')!
  const status = panel.querySelector<HTMLElement>('#historyStatus')!
  const retry = panel.querySelector<HTMLButtonElement>('#historyRetry')!
  const pages = panel.querySelector<HTMLElement>('#historyPages')!
  const previous = panel.querySelector<HTMLButtonElement>('#historyPrev')!
  const next = panel.querySelector<HTMLButtonElement>('#historyNext')!
  const list = panel.querySelector('#historyChanges')!
  let pending: AbortController | undefined
  let revision: number
  let offset = 0

  async function load<T>(url: string, name: string, render: (data: T) => void) {
    if (!panel.open || drawer.hidden) return
    pending?.abort()
    pending = new AbortController()
    const { signal } = pending
    status.textContent = 'Loading ' + name + '…'
    if (pages.contains(document.activeElement) || retry === document.activeElement) {
      status.focus({ preventScroll: true })
      status.parentElement!.scrollIntoView({ block: 'start' })
    }
    retry.hidden = true
    pages.hidden = true
    list.replaceChildren()
    try {
      const response = await fetch(url, { signal, cache: 'no-store' })
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (!signal.aborted && panel.open && !drawer.hidden) render(data)
    } catch {
      if (signal.aborted) return
      status.textContent = 'Could not load ' + name + '.'
      retry.hidden = false
      retry.onclick = () => load(url, name, render)
    }
  }

  function compare(start: number) {
    const base = Number(picker.value)
    void load<Diff>(`/api/diff/${base}/${revision}/${start}`, 'changes', (page) => {
      if (page.base !== base || page.revision !== revision || page.offset !== start) throw new Error()
      offset = start
      const end = start + page.changes.length
      list.replaceChildren(...page.changes.map(field))
      status.textContent = page.total
        ? `${start + 1}–${end} of ${page.total} ${page.total === 1 ? 'change' : 'changes'}`
        : 'No field changes.'
      previous.disabled = start === 0
      next.disabled = end >= page.total
      pages.hidden = page.total <= pageSize
    })
  }

  function refresh() {
    pending?.abort()
    if (!panel.open || drawer.hidden) return
    picker.disabled = true
    head.textContent = ''
    void load<History>('/api/history', 'history', (history) => {
      revision = history.revision
      head.textContent = 'To current · Rev ' + revision
      const selected = picker.value
      const earlier = history.entries.filter((entry) => entry.revision < revision)
      picker.replaceChildren(
        ...earlier.map((entry) => {
          const date = new Date(entry.created)
          const time = isNaN(date.getTime()) ? entry.created : date.toLocaleString()
          return new Option(`Rev ${entry.revision} · ${entry.label} · ${time}`, String(entry.revision))
        }),
      )
      if (!earlier.length) {
        status.textContent = 'No earlier saved revisions.'
        return
      }
      if (earlier.some((entry) => String(entry.revision) === selected)) picker.value = selected
      picker.disabled = false
      compare(0)
    })
  }

  panel.ontoggle = refresh
  picker.onchange = () => compare(0)
  previous.onclick = () => compare(offset - pageSize)
  next.onclick = () => compare(offset + pageSize)
  return refresh
}
