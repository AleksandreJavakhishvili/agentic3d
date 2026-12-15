export function pointShift(hit, old) {
  const directed = (ps, qs) => Math.max(...ps.map((p) => Math.min(...qs.map((q) => p.distanceTo(q)))))
  const shift = Math.max(directed(hit.points, old.points), directed(old.points, hit.points))
  return shift
}
export function measure(pairs, current, prior) {
  const hosts = prior ? { current, prior } : { current }
  const times = { current: [], prior: [] }
  for (let i = 0; i < 9; i++) {
    const order = Object.entries(hosts)
    for (const [name, host] of i % 2 ? order.reverse() : order) {
      const start = performance.now()
      for (const [a, b] of pairs) host(a, b)
      if (i >= 2) times[name].push(performance.now() - start)
    }
  }
  const median = (xs) => xs.sort((a, b) => a - b)[3]
  return { currentMs: median(times.current), priorMs: median(times.prior) }
}
