//! Left-first continuous contact search. Each geometry supplies its own
//! exclusion bound. Keep the earliest unresolved interval in the bracket.
pub const LINK_BITS: u32 = 24;
pub const fn precision(bits: u32) -> f64 {
    1. / ((1u64 << bits) as f64)
}
pub const PRECISION: f64 = precision(LINK_BITS);
type Bracket<T> = (f64, Option<(f64, T)>);
struct Search<F, C, G> {
    sample: F,
    clear: C,
    gap: G,
    max_depth: u32,
    bits: u32,
    precision: f64,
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
    bits: u32,
) -> Result<Bracket<T>, ()> {
    let mut search = Search {
        sample,
        clear,
        gap,
        max_depth,
        bits,
        precision: precision(bits),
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
        let done = inside
            && (hi - earliest <= self.precision
                || (depth >= self.bits && lo - earliest >= self.precision));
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn earlier_uncertainty_widens_the_bracket() {
        for bits in [24, 38] {
            let precision = 1. / ((1u64 << bits) as f64);
            for scale in [0.25, 128.] {
                let crossing = 0.5 + precision * scale;
                let (lower, hit) =
                    first(Some, |_, b, _| b != 0.5, |t| crossing - t, 0., 1., 48, bits).unwrap();
                let (time, _) = hit.unwrap();
                assert!(lower < 0.5 && time > crossing);
                assert_eq!(time - lower > precision, scale > 1.);
            }
        }
    }

    #[test]
    fn exhaustion_preserves_uncertainty_with_or_without_a_witness() {
        for end in [-1., 1.] {
            let samples = Cell::new(0);
            let (lower, hit) = first(
                |_| {
                    samples.set(samples.get() + 1);
                    Some(1.)
                },
                |_, _, _| false,
                |x| x,
                1.,
                end,
                42,
                24,
            )
            .unwrap();
            assert_eq!(samples.get(), 256);
            assert_eq!(lower, 0.);
            assert_eq!(hit, (end < 0.).then_some((1., end)));
        }
    }
}
