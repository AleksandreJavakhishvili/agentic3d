// Group only rows which share a moving body. Two piles on the same floor
// are independent, and a sliding pile should not disable other groups.
export function contactGroups<Row, Body>(rows: Row[], endpoints: (row: Row) => Body[]) {
  const links = new Map<Body, Row[]>()
  for (const row of rows) {
    for (const body of endpoints(row)) {
      const list = links.get(body)
      if (list) list.push(row)
      else links.set(body, [row])
    }
  }
  const groups: Row[][] = []
  const seen = new Set<Row>()
  for (const start of rows) {
    if (seen.has(start)) continue
    const group = [start]
    seen.add(start)
    for (const row of group) {
      for (const body of endpoints(row)) {
        const neighbors = links.get(body)
        if (!neighbors) continue
        links.delete(body)
        for (const next of neighbors) {
          if (seen.has(next)) continue
          seen.add(next)
          group.push(next)
        }
      }
    }
    groups.push(group)
  }
  return groups
}
