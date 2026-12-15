//! Semismooth Newton solve for Coulomb disks, locks, stops and bounded drives.
//! Input is a fixed layout of impulse axes followed by live loads and speeds.
//! Publish corrections only after the complete group satisfies the checks.
use super::band::{eliminate, stride};

const AXIS: usize = 22;
fn dot(a: &[f64], b: &[f64]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn response(a: &[f64], b: &[f64], shared: usize) -> f64 {
    let linear = dot(&a[4..], &b[4..]);
    let mut value = 0.;
    for i in 0..2 {
        if a[i] <= shared as f64 {
            continue;
        }
        for j in 0..2 {
            if a[i] == b[j] {
                let term = a[2 + i] * linear + dot(&a[7 + 3 * i..], &b[13 + 3 * j..]);
                value += if i == j { term } else { -term };
            }
        }
    }
    value
}

#[derive(Clone, Copy)]
enum Kind {
    Contact { mass: f64, mu: f64, step: f64 },
    Lock { step: f64, cap: f64, hard: bool },
}
struct Block {
    i: usize,
    start: usize,
    offset: usize,
    len: usize,
    kind: Kind,
}

#[derive(Default)]
pub struct Solver {
    geometry: Vec<f64>,
    peak: usize,
    band: usize,
    width: usize,
    blocks: Vec<Block>,
    direct: Vec<usize>,
    response: Vec<f64>,
    changes: Vec<f64>,
    jac: Vec<f64>,
    error: Vec<f64>,
    velocity: Vec<f64>,
    delta: Vec<f64>,
}
struct Check {
    norm: f64,
    valid: bool,
    tolerance: f64,
}
fn bound(cap: f64, x: f64) -> f64 {
    if cap < 0. {
        x.max(0.)
    } else {
        x.clamp(-cap, cap)
    }
}

impl Solver {
    fn prepare(&mut self, axes: &[f64], b: usize, shared: usize) -> Option<usize> {
        let n = axes.len() / AXIS;
        let axis = |i: usize| &axes[i * AXIS..(i + 1) * AXIS];
        let w = 6 * shared;
        // Refinements remeasure velocities while keeping geometry fixed.
        // Compare the complete layout so interleaved worlds cannot share stale factors.
        if self.band == b && self.width == w && self.geometry == axes {
            return Some(self.peak);
        }
        self.geometry.clear();
        self.band = b;
        self.width = w;
        self.blocks.clear();
        self.direct.clear();
        self.response.clear();
        if w > 0 {
            for i in 0..n {
                let a = axis(i);
                if a[0] <= shared as f64 && a[1] <= shared as f64 {
                    self.direct.push(i);
                }
            }
        }
        let size = w + self.direct.len();
        // Recheck the layout budget at the ABI boundary before allocating.
        let work = n as u64
            * ((b as u64 + 1).pow(2) + w as u64 * (2 * (b as u64 + 1) + w.min(12) as u64))
            + (size as u64).pow(3);
        if work > 72u64.pow(3).max(n as u64 * 1024) {
            return None;
        }
        self.changes.resize(w * n, 0.);
        self.changes.fill(0.);
        self.jac.resize(n * (stride(b) + w), 0.);
        self.velocity.resize(n, 0.);
        self.error.resize(n, 0.);
        self.delta.resize(w, 0.);
        let mut i = 0;
        while i < n {
            let a = axis(i);
            let contact = a[19] == 1.;
            let count = if contact { 3 } else { 1 };
            if i + count > n {
                return None;
            }
            let start = (i + count - 1).saturating_sub(b);
            let end = n.min(i + b + 1);
            let len = end - start + w;
            let offset = self.response.len();
            self.response.resize(offset + count * len, 0.);
            for j in i..i + count {
                let r = axis(j);
                if r[..2] != a[..2] || r[..19].iter().any(|x| !x.is_finite()) {
                    return None;
                }
                let base = offset + (j - i) * len;
                let values = &mut self.response[base..base + len];
                for k in start..end {
                    values[k - start] = response(r, axis(k), shared);
                }
                for p in 0..2 {
                    let id = r[p] as usize;
                    if id == 0 || id > shared {
                        continue;
                    }
                    let slot = 6 * (id - 1);
                    let sign = if p == 0 { 1. } else { -1. };
                    for k in 0..3 {
                        let linear = sign * r[4 + k];
                        values[len - w + slot + k] = linear;
                        values[len - w + slot + 3 + k] = sign * r[7 + 3 * p + k];
                        self.changes[j * w + slot + k] = linear * r[2 + p];
                        self.changes[j * w + slot + 3 + k] = sign * r[13 + 3 * p + k];
                    }
                }
            }
            let kind = if contact {
                let mass = 1. / (a[2] + a[3] + dot(&a[7..], &a[13..]) + dot(&a[10..], &a[16..]));
                if !(a[20].is_finite()
                    && a[21].is_finite()
                    && mass > 0.
                    && mass.is_finite()
                    && a[20] >= 0.
                    && a[21] > 0.)
                {
                    return None;
                }
                Kind::Contact {
                    mass,
                    mu: a[20],
                    step: a[21],
                }
            } else {
                let cap = a[20];
                let compliance = a[21];
                if a[19] != 0. || cap.is_nan() || !compliance.is_finite() || compliance < 0. {
                    return None;
                }
                self.response[offset + i - start] += compliance;
                let step = 1. / (response(a, a, 0) + compliance);
                if step <= 0. || !step.is_finite() {
                    return None;
                }
                Kind::Lock {
                    step,
                    cap,
                    hard: cap >= 0. && compliance == 0.,
                }
            };
            self.blocks.push(Block {
                i,
                start,
                offset,
                len,
                kind,
            });
            i += count;
        }
        self.geometry.extend_from_slice(axes);
        self.peak = self.jac.len()
            + self.changes.len()
            + self.response.len()
            + size * stride(size.saturating_sub(1));
        Some(self.peak)
    }

    fn evaluate(&mut self, trial: &[f64], speed: &[f64], correction: Option<&[f64]>) -> Check {
        let n = trial.len();
        let w = self.width;
        let b = self.band;
        let tail = stride(b);
        let pitch = tail + w;
        let mut roundoff = 0f64;
        if let Some(dx) = correction {
            self.delta.fill(0.);
            for (j, &x) in dx.iter().enumerate() {
                for k in 0..w {
                    self.delta[k] += self.changes[j * w + k] * x;
                }
            }
        } else {
            self.jac.fill(0.);
        }
        for block in &self.blocks {
            let Block {
                i,
                start,
                offset,
                len,
                kind,
            } = *block;
            let count = if matches!(kind, Kind::Contact { .. }) {
                3
            } else {
                1
            };
            for j in 0..count {
                let mut v = speed[i + j];
                let mut magnitude = v.abs();
                if let Some(dx) = correction {
                    for k in 0..len {
                        let x = if k < len - w {
                            dx[start + k]
                        } else {
                            self.delta[k + w - len]
                        };
                        let term = -self.response[offset + len * j + k] * x;
                        v += term;
                        magnitude += term.abs();
                    }
                }
                roundoff = roundoff.max((len + 2) as f64 * f64::EPSILON * magnitude);
                self.velocity[i + j] = v;
            }
        }
        let tolerance = 1e-10 + 1e-8f64.min(roundoff);
        let mut norm = 0f64;
        let mut valid = true;
        let err = &mut self.error;
        let vel = &self.velocity;
        let jac = &mut self.jac;
        for block in &self.blocks {
            let Block {
                i,
                start,
                offset,
                len,
                kind,
            } = *block;
            let r = &self.response[offset..];
            let col = |k: usize| {
                if k < len - w {
                    i * pitch + b + start + k - i
                } else {
                    i * pitch + tail + k + w - len
                }
            };
            match kind {
                Kind::Contact { mass, mu, step } => {
                    let (a, c) = (i + 1, i + 2);
                    let load = trial[i];
                    let active = load >= mass * vel[i];
                    let cap = mu * load.max(0.);
                    let x = trial[a] - step * vel[a];
                    let y = trial[c] - step * vel[c];
                    let length = x.hypot(y);
                    let stick = length <= cap && (cap > 0. || (active && load == 0. && mu > 0.));
                    let radial = if cap > 0. && !stick { cap / length } else { 0. };
                    err[i] = if active { mass * vel[i] } else { load };
                    err[a] = if stick {
                        step * vel[a]
                    } else {
                        trial[a] - radial * x
                    };
                    err[c] = if stick {
                        step * vel[c]
                    } else {
                        trial[c] - radial * y
                    };
                    norm = norm
                        .max(err[i].abs() / mass)
                        .max(err[a].hypot(err[c]) / step);
                    let slip = vel[a].hypot(vel[c]);
                    let work = cap * slip + trial[a] * vel[a] + trial[c] * vel[c];
                    valid &= load >= 0.
                        && trial[a].hypot(trial[c]) <= cap + 1e-11
                        && (load <= 1e-11 || vel[i].abs() <= tolerance)
                        && work.abs() <= tolerance * 1f64.max(cap).max(cap * slip);
                    if correction.is_some() {
                        continue;
                    }
                    let (u, v) = if length > 0. {
                        (x / length, y / length)
                    } else {
                        (0., 0.)
                    };
                    for k in 0..len {
                        let local = k < len - w;
                        let j = if local { start + k } else { n };
                        let h = col(k);
                        let shift = pitch - usize::from(local);
                        let dn = f64::from(i == j);
                        jac[h] = if active { mass * r[k] } else { dn };
                        if stick {
                            jac[h + shift] = step * r[len + k];
                            jac[h + 2 * shift] = step * r[2 * len + k];
                        } else {
                            let da = f64::from(a == j);
                            let dc = f64::from(c == j);
                            let cross =
                                u * (dc - step * r[2 * len + k]) - v * (da - step * r[len + k]);
                            let change = if load > 0. { mu * dn } else { 0. };
                            jac[h + shift] = da - u * change + radial * v * cross;
                            jac[h + 2 * shift] = dc - v * change - radial * u * cross;
                        }
                    }
                }
                Kind::Lock { step, cap, .. } => {
                    let predicted = trial[i] - step * vel[i];
                    let projected = bound(cap, predicted);
                    let free = predicted == projected;
                    err[i] = if free {
                        step * vel[i]
                    } else {
                        trial[i] - projected
                    };
                    norm = norm.max(err[i].abs() / step);
                    valid &= (trial[i] - bound(cap, trial[i])).abs() <= 1e-11;
                    if correction.is_some() {
                        continue;
                    }
                    if free {
                        for k in 0..len {
                            jac[col(k)] = step * r[k];
                        }
                    } else {
                        jac[i * pitch + b] = 1.;
                    }
                }
            }
        }
        if err.iter().chain(vel).any(|x| !x.is_finite()) {
            norm = f64::INFINITY;
            valid = false;
        }
        Check {
            norm,
            valid,
            tolerance,
        }
    }

    fn eliminate(&mut self) -> bool {
        eliminate(
            &mut self.jac,
            &mut self.error,
            self.band,
            self.width,
            &self.changes,
            &self.direct,
        )
    }
    fn direction(&mut self, trial: &[f64], speed: &[f64]) -> bool {
        if self.eliminate() {
            return true;
        }
        let hard = |block: &Block| matches!(block.kind, Kind::Lock { hard: true, .. });
        if !self.blocks.iter().any(hard) {
            return false;
        }
        // A redundant hard lock may admit more than one impulse. Only
        // regularize after a singular pivot, then recheck the original law.
        self.evaluate(trial, speed, None);
        for block in self.blocks.iter().filter(|b| hard(b)) {
            self.jac[block.i * (stride(self.band) + self.width) + self.band] += 1e-9;
        }
        self.eliminate()
    }

    pub fn run(&mut self, packet: &mut [f64], refine: bool) -> i32 {
        if packet.len() < 4 {
            return -2;
        }
        let (n, b, h) = (packet[0] as usize, packet[1] as usize, packet[2] as usize);
        if packet[3] != 1.
            || packet[..3].iter().any(|x| *x < 0. || x.fract() != 0.)
            || n == 0
            || n > super::LIMIT
            || b < 2
            || b > n.max(2)
            || h > n
            || packet.len() != 4 + (AXIS + 3) * n
        {
            return -2;
        }
        let (header, state) = packet.split_at_mut(4 + AXIS * n);
        let Some(peak) = self.prepare(&header[4..], b, h) else {
            return -2;
        };
        // Negative values below -2 encode allocated entries on rejected solves.
        let rejected = -(peak as i32) - 3;
        let (current, state) = state.split_at_mut(n);
        let (base, output) = state.split_at_mut(n);
        let mut trial = current.to_vec();
        let mut speed = base.to_vec();
        let mut next = vec![0.; n];
        let mut direction = vec![0.; n];
        for _ in 0..12 {
            let check = self.evaluate(&trial, &speed, None);
            if !check.norm.is_finite() {
                return rejected;
            }
            if !refine && check.valid && check.norm <= check.tolerance {
                for i in 0..n {
                    output[i] = trial[i] - current[i];
                }
                return peak as i32;
            }
            if (refine && check.norm < 1e-13) || !self.direction(&trial, &speed) {
                return rejected;
            }
            direction.copy_from_slice(&self.error);
            let mut accepted = false;
            for _ in 0..=6 {
                for i in 0..n {
                    next[i] = trial[i] - direction[i];
                }
                let test = self.evaluate(&next, &speed, Some(&direction));
                if refine {
                    if !test.valid || test.norm >= check.norm {
                        return rejected;
                    }
                    for i in 0..n {
                        output[i] = -direction[i];
                    }
                    return peak as i32;
                }
                if test.norm < check.norm {
                    speed.copy_from_slice(&self.velocity);
                    std::mem::swap(&mut trial, &mut next);
                    accepted = true;
                    break;
                }
                for x in &mut direction {
                    *x *= 0.5;
                }
            }
            if !accepted {
                return rejected;
            }
        }
        rejected
    }
}

#[cfg(test)]
mod tests {
    use super::super::friction_solve;
    #[test]
    fn rejects_malformed_and_reuses_only_matching_geometry() {
        let mut p = [0.; 79];
        p[..4].copy_from_slice(&[3., 2., 0., 1.]);
        for i in 0..3 {
            let at = 4 + 22 * i;
            p[at..at + 4].copy_from_slice(&[1., 2., 1., 1.]);
            p[at + 4 + i] = 1.;
        }
        p[23..26].copy_from_slice(&[1., 0.5, 0.5]);
        p[73..76].copy_from_slice(&[-2., 3., 4.]);
        assert!(friction_solve(&mut p, false) > 0);
        assert!((p[77] + 0.3).abs() < 1e-12);
        p[24] = 0.;
        assert!(friction_solve(&mut p, false) > 0);
        assert_eq!(&p[76..], &[1., 0., 0.]);
        p[23] = 9.;
        assert_eq!(friction_solve(&mut p, false), -2);
        p[23] = 1.;
        p[73] = f64::NAN;
        assert!(friction_solve(&mut p, false) < 0);
        assert_eq!(&p[76..], &[1., 0., 0.]);
        assert_eq!(friction_solve(&mut p[..70], false), -2);
    }
}
