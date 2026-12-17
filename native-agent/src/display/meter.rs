//! Foreground metering over one linear frame, after any denoising.
use serde_json::{json, Value};

pub struct Meter {
    pub ranked: bool,
    pub fixed: bool,
    pub mask: Vec<u8>,
    pub excluded: Option<String>,
    pub target: f64,
    pub contrast: f64,
    pub clipping: f64,
}

#[derive(Clone, Copy)]
struct Score {
    pixels: usize,
    mean: f64,
    contrast: f64,
    clipping: f64,
    value: f64,
}
impl Score {
    fn metrics(self) -> Value {
        json!({"pixels":self.pixels,"meanLuma":self.mean,"contrast":self.contrast,"clipping":self.clipping})
    }
}

impl Meter {
    fn foreground(&self) -> impl Iterator<Item = usize> + '_ {
        self.mask
            .iter()
            .enumerate()
            .filter_map(|(i, &on)| (on == 1).then_some(i))
    }

    fn score(
        &self,
        indices: impl Iterator<Item = usize>,
        mut pixel: impl FnMut(usize) -> Result<[u8; 3], String>,
    ) -> Result<Score, String> {
        let (mut sum, mut squares, mut clipped, mut pixels) = (0., 0., 0usize, 0usize);
        let mut deficit = 0.;
        let floor = self.target * 0.4;
        for index in indices {
            let [r, g, b] = pixel(index)?;
            let luma = super::luma(r.into(), g.into(), b.into());
            let peak = r.max(g).max(b);
            clipped += usize::from(peak <= 2 || peak >= 254);
            if self.ranked && floor > 0. {
                deficit += (1. - luma / floor).max(0.);
            }
            sum += luma;
            squares += luma * luma;
            pixels += 1;
        }
        if pixels == 0 {
            return Err("No foreground pixels".into());
        }
        let mean = sum / pixels as f64;
        let contrast = (squares / pixels as f64 - mean * mean).max(0.).sqrt();
        let clipping = clipped as f64 / pixels as f64;
        let loss = (mean - self.target).abs() / 255.
            + (self.contrast - contrast).max(0.) / 127.5
            + 2. * (clipping - self.clipping).max(0.)
            + deficit / pixels as f64;
        Ok(Score {
            pixels,
            mean,
            contrast,
            clipping,
            value: 100. / (1. + loss),
        })
    }

    pub fn choose(
        &self,
        initial: f64,
        pixel: impl Fn(f64, usize) -> Result<[u8; 3], String>,
    ) -> Result<(f64, Value), String> {
        if self.fixed {
            let selected = self.score(self.foreground(), |i| pixel(initial, i))?;
            return Ok((
                initial,
                json!({"exposure":initial,"score":selected.value,"metrics":selected.metrics(),"excludedBackdrop":self.excluded,"fixed":true}),
            ));
        }
        let count = self.foreground().count();
        if count == 0 {
            return Err("No foreground pixels".into());
        }
        let size = count.min(8192);
        // Midpoints of equally spaced strata in visible-pixel order.
        let mut subset = Vec::with_capacity(size);
        for (seen, i) in self.foreground().enumerate() {
            let rank = ((2 * subset.len() + 1) as u64 * count as u64) / (2 * size as u64);
            if seen as u64 == rank {
                subset.push(i);
            }
        }
        let sample = |ev| self.score(subset.iter().copied(), |i| pixel(ev, i));
        let mut best = initial;
        let original = sample(initial)?;
        let mut high = original;
        let mut consider = |best: &mut f64, ev: f64| -> Result<(), String> {
            if (-8.0..=8.0).contains(&ev) && ev != *best {
                let score = sample(ev)?;
                if score.value > high.value {
                    *best = ev;
                    high = score;
                }
            }
            Ok(())
        };
        for ev in -8..=8 {
            consider(&mut best, ev as f64)?;
        }
        for step in [0.5, 0.25, 0.125, 0.0625] {
            let center = best;
            consider(&mut best, center - step)?;
            consider(&mut best, center + step)?;
        }
        // A sampled win can be a loss on a thin feature or a repeating pattern.
        let full = |ev| self.score(self.foreground(), |i| pixel(ev, i));
        let baseline = if count == size {
            original
        } else {
            full(initial)?
        };
        let mut selected = baseline;
        if best != initial {
            let proposal = if count == size { high } else { full(best)? };
            if proposal.value > baseline.value {
                selected = proposal;
            } else {
                best = initial;
            }
        }
        let mut report = json!({"exposure":best,"initial":initial,"metrics":selected.metrics(),
            "baseline":baseline.metrics(),"excludedBackdrop":self.excluded});
        if self.ranked {
            report["score"] = json!(selected.value);
        }
        Ok((best, report))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn meter(count: usize) -> Meter {
        Meter {
            ranked: false,
            fixed: false,
            mask: vec![1; count],
            excluded: None,
            target: 145.,
            contrast: 0.,
            clipping: 0.02,
        }
    }
    #[test]
    fn full_mask_can_reject_subsample_win() {
        let (ev, info) = meter(16384)
            .choose(0., |ev, i| {
                Ok([if ev == 0. {
                    140
                } else if i % 2 == 1 {
                    145
                } else {
                    255
                }; 3])
            })
            .unwrap();
        assert_eq!(ev, 0.);
        assert_eq!(info["baseline"], info["metrics"]);
        assert_eq!(info["metrics"]["pixels"], 16384);
    }
    #[test]
    fn preserves_ties_and_refines_exposure() {
        assert_eq!(meter(1).choose(0.23, |_, _| Ok([120; 3])).unwrap().0, 0.23);
        let (ev, _) = meter(5)
            .choose(0., |ev, _| Ok([(124. + ev * 16.).clamp(0., 255.) as u8; 3]))
            .unwrap();
        assert_eq!(ev, 1.3125);
        assert!(meter(0).choose(0., |_, _| Ok([0; 3])).is_err());
    }
}
