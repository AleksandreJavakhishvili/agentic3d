//! Compile authored joint settings into one interval's solver coefficients.
//! The axis row is present for all sliders and hinges, even for free travel.
use super::{drive, index, speed, Joint, ROW, STATE};

pub(super) const REPORT: usize = 8;

pub(super) struct Inputs<'a> {
    pub external: &'a [f64],
    // v5 supplies precomputed coefficients. v6 can request observations or
    // pass an empty output slice when no observer is listening.
    pub reports: Option<&'a mut [f64]>,
}

// Words 0..5 retain endpoints, inverse masses and lock count. The remaining
// words carry mode, limits, damping, stiffness, effort, target, position,
// limit enable and a reserved zero. Replace these with the v5 coefficients.
pub(super) fn compile(meta: &mut [f64], axis: &[f64], h: f64, prepare: bool) -> Option<f64> {
    let mode = index(meta[5], 6)?;
    let limited = index(meta[13], 1)? != 0;
    let [low, high, damping, k, effort, target, value] = meta[6..13].try_into().ok()?;
    if meta[14] != 0.
        || (limited && (mode == 0 || low > high))
        || damping < 0.
        || k < 0.
        || effort < 0.
        || (mode != 2 && k != 0.)
    {
        return None;
    }
    let diagonal = if mode == 0 { 0. } else { axis[18] };
    // 0 rigid/ball, 1 passive, 2 position, 3 velocity, 4 predictive,
    // 5 exponential, 6 sustained. Predicted limits are observation-only
    // during preparation. The travel predictor enforces them during drift.
    let driven = mode >= 2 && !prepare;
    let integrated = driven && mode >= 5;
    let cap = if driven { effort * h } else { 0. };
    let kind = if integrated {
        2.
    } else if prepare && mode >= 4 && limited {
        3.
    } else if driven || limited {
        1.
    } else {
        0.
    };
    let (lo, hi) = if limited {
        (((low - value) / h).min(0.), ((high - value) / h).max(0.))
    } else {
        (-f64::MAX, f64::MAX)
    };
    let demand = if !driven {
        0.
    } else if mode == 2 {
        k * (target - value)
    } else {
        damping * target
    };
    meta[5..].copy_from_slice(&[
        kind,
        lo,
        hi,
        damping + h * k,
        demand,
        cap * diagonal,
        if driven { target } else { 0. },
        0.,
        if integrated { effort * diagonal } else { 0. },
        (integrated && mode == 6) as u8 as f64,
    ]);
    (cap.is_finite() && meta.iter().all(|x| x.is_finite())).then_some(cap)
}

pub(super) fn proposal(m: &[f64], h: f64, free: f64, load: f64) -> drive::Drive {
    drive::integrate(h, m[11] - free + h * load, m[8], load, m[13])
}

// Neighbors may change the final speed after this drive's last scalar pass.
// Report the free proposal without replacing the accepted impulses.
pub(super) fn observe(
    out: &mut [f64],
    joints: &[Joint],
    states: &[f64],
    bodies: &[f64],
    h: f64,
) -> Option<()> {
    for ((j, s), r) in joints
        .iter()
        .zip(states.chunks_exact(STATE))
        .zip(out.chunks_exact_mut(REPORT))
    {
        r.fill(0.);
        let m = j.meta;
        let a = &bodies[6 * (m[0] as usize - 1)..];
        let b = &bodies[6 * (m[1] as usize - 1)..];
        for lock in j.locks.chunks_exact(ROW) {
            let v = speed(lock, a, b);
            r[usize::from(lock[..3] == [0.; 3])] += v * v;
        }
        if let Some(axis) = j.axis {
            let v = speed(axis, a, b);
            r[2] = v - v.clamp(m[6], m[7]);
            if m[5] == 2. && m[10] > 0. {
                let d = proposal(m, h, v - s[0] - s[1], s[2]);
                r[3] = 1.;
                r[4..].copy_from_slice(&[d.leading, d.trailing, d.impulse, d.drift]);
            }
        }
    }
    out.iter().all(|x| x.is_finite()).then_some(())
}
