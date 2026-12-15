//! Left-first continuous contact search. Each geometry supplies its own
//! exclusion bound. Keep the earliest unresolved interval in the bracket.
pub const PRECISION: f64 = 1. / 16777216.;
type Bracket<T> = (f64, Option<(f64, T)>);
struct Search<F, C, G> {
    sample: F,
    clear: C,
    gap: G,
    max_depth: u32,
    lower: f64,
    budget: usize,
}
pub fn first<T: Copy>(
    sample: impl Fn(f64) -> Option<T>,
    clear: impl Fn(T, T, f64) -> bool,
    gap: impl Fn(T) -> f64,
    start: T,
    end: T,
    max_depth: u32,
) -> Result<Bracket<T>, ()> {
    let mut search = Search {
        sample,
        clear,
        gap,
        max_depth,
        lower: f64::INFINITY,
        budget: 256,
    };
    let hit = search.find(0., 1., start, end, 0)?;
    Ok((search.lower, hit))
}
impl<F, C, G> Search<F, C, G> {
    fn find<T: Copy>(
        &mut self,
        lo: f64,
        hi: f64,
        a: T,
        b: T,
        depth: u32,
    ) -> Result<Option<(f64, T)>, ()>
    where
        F: Fn(f64) -> Option<T>,
        C: Fn(T, T, f64) -> bool,
        G: Fn(T) -> f64,
    {
        let inside = (self.gap)(b) < 0.;
        if !inside && (self.clear)(a, b, hi - lo) {
            return Ok(None);
        }
        let earliest = lo.min(self.lower);
        let done =
            inside && (hi - earliest <= PRECISION || (depth >= 24 && lo - earliest >= PRECISION));
        if done || depth >= self.max_depth || self.budget == 0 {
            self.lower = earliest;
            return Ok(inside.then_some((hi, b)));
        }
        self.budget -= 1;
        let mid = (lo + hi) * 0.5;
        let m = (self.sample)(mid).ok_or(())?;
        if let Some(hit) = self.find(lo, mid, a, m, depth + 1)? {
            return Ok(Some(hit));
        }
        self.find(mid, hi, m, b, depth + 1)
    }
}
