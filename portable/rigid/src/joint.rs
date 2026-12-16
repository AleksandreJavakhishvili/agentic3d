//! Velocity sweeps over coupled contacts and joints. The geometry is fixed for
//! one interval. Reactions use the projected impulses, before inverse inertia.
use super::{dot, drive, packet_index as index, relax, LIMIT};
mod control;
pub(crate) mod mount;
pub(crate) mod pose;
pub(crate) mod projection;
pub(crate) mod travel;
mod velocity;
const ROW: usize = 22;
const META: usize = 15;
const STATE: usize = 11;

// Simultaneous rows act positively on B. Only the original nine
// Jacobian entries survive orthogonalization unchanged.
fn jacobian(
    r: &[f64],
    sign: f64,
    ids: [f64; 2],
    endpoints: [(f64, &[f64], crate::geometry::Q); 2],
) -> [f64; relax::coupled::ROW] {
    use crate::{geometry::vec3, motion::torque};
    let mut row = [0.; relax::coupled::ROW];
    row[..2].copy_from_slice(&ids);
    row[4..7].copy_from_slice(&vec3(r).map(|x| sign * x));
    for (side, (mass, inertia, q)) in endpoints.into_iter().enumerate() {
        let cross = if side == 0 {
            vec3(&r[6..]).map(|x| sign * x)
        } else {
            vec3(&r[3..]).map(|x| -sign * x)
        };
        row[2 + side] = mass;
        let at = 7 + side * 3;
        row[at..at + 3].copy_from_slice(&cross);
        if mass != 0. {
            row[at + 6..at + 9].copy_from_slice(&torque(inertia, q, cross));
        }
    }
    row
}

// Six loads per endpoint: linear acceleration (zero for prescribed bodies)
// followed by the applied moment. Project through the constrained response.
pub(super) fn acceleration(row: &[f64], a: &[f64], b: &[f64]) -> f64 {
    dot(&row[9..], b) - dot(&row[9..], a) + dot(&row[12..], &a[3..]) + dot(&row[15..], &b[3..])
}
pub(super) fn speed(row: &[f64], a: &[f64], b: &[f64]) -> f64 {
    dot(row, b) - dot(row, a) + dot(&row[3..], &a[3..]) + dot(&row[6..], &b[3..])
}
fn push(row: &[f64], amount: f64, meta: &[f64], state: &mut [f64], bodies: &mut [f64]) {
    let a = 6 * (meta[0] as usize - 1);
    let b = 6 * (meta[1] as usize - 1);
    for k in 0..3 {
        let linear = row[9 + k];
        state[3 + k] += linear * amount;
        state[6 + k] += row[19 + k] * amount;
        bodies[a + k] += linear * (-amount * meta[2]);
        bodies[b + k] += linear * (amount * meta[3]);
        bodies[a + k + 3] += row[12 + k] * amount;
        bodies[b + k + 3] += row[15 + k] * amount;
    }
}
struct Joint<'a> {
    meta: &'a [f64],
    locks: &'a [f64],
    axis: Option<&'a [f64]>,
    terms: std::borrow::Cow<'a, [f64]>,
}
impl Joint<'_> {
    fn lock(&self, state: &mut [f64], bodies: &mut [f64]) -> f64 {
        let mut peak = 0f64;
        let m = self.meta;
        let a = 6 * (m[0] as usize - 1);
        let b = 6 * (m[1] as usize - 1);
        for row in self.locks.chunks_exact(ROW) {
            let velocity = speed(row, &bodies[a..], &bodies[b..]);
            peak = peak.max(velocity.abs());
            let impulse = -velocity / row[18];
            push(row, impulse, m, state, bodies);
        }
        peak
    }
    fn unresolved(&self, h: f64, state: &[f64], bodies: &[f64]) -> bool {
        let m = self.meta;
        let a = &bodies[6 * (m[0] as usize - 1)..];
        let b = &bodies[6 * (m[1] as usize - 1)..];
        if self
            .locks
            .chunks_exact(ROW)
            .any(|row| speed(row, a, b).abs() > 1e-9)
        {
            return true;
        }
        let Some(axis) = self.axis else { return false };
        let v = speed(axis, a, b);
        let (applied, stopped) = (state[0], state[1]);
        if m[10] > 0. {
            if m[5] == 2. {
                let free = v - applied - stopped;
                let trial = free + control::proposal(m, h, free, state[2]).impulse;
                if (trial.clamp(m[6], m[7]) - v).abs() > 5e-11 {
                    return true;
                }
            } else if (applied - (h * (m[9] - m[8] * v)).clamp(-m[10], m[10])).abs() > 1e-9 {
                return true;
            }
        }
        let safe = if stopped == 0. {
            v.clamp(m[6], m[7])
        } else if stopped > 0. {
            m[6]
        } else {
            m[7]
        };
        (v - safe).abs() > 1e-9
    }
    fn step(&self, h: f64, state: &mut [f64], bodies: &mut [f64], loads: &[f64]) {
        self.lock(state, bodies);
        let m = self.meta;
        let a = 6 * (m[0] as usize - 1);
        let b = 6 * (m[1] as usize - 1);
        let Some(axis) = self.axis else {
            return;
        };
        // Mode 3 observes a predicted drive's limits before drift.
        if m[5] == 3. {
            return;
        }
        let previous = state[0] + state[1];
        let v = speed(axis, &bodies[a..], &bodies[b..]);
        let (gain, target, cap) = (m[8], m[9], m[10]);
        let mut applied = if m[5] == 2. {
            let mut kick = 0.;
            for pair in self.terms.chunks_exact(2) {
                kick += pair[1] * loads[pair[0] as usize];
            }
            state[2] = m[12] + kick / h;
            control::proposal(m, h, v - previous, state[2]).impulse
        } else {
            ((previous * (h * gain) + h * (target - gain * v)) / (1. + h * gain)).clamp(-cap, cap)
        };
        let mut change = applied - previous;
        let trial = v + change;
        let safe = trial.clamp(m[6], m[7]);
        state[1] = 0.;
        if safe != trial {
            change = safe - v;
            applied = (h * (target - gain * safe)).clamp(-cap, cap);
            state[1] = previous + change - applied;
        }
        state[0] = applied;
        push(axis, change / axis[18], m, state, bodies);
    }
}
// The drift endpoint can have velocity outside the tangent space. Remove
// locked motion before measuring the speed conjugate to motor impulse.
// This is an observation only. Never push these corrections onto live bodies.
fn measure_free(joints: &[Joint], bodies: &[f64], states: &mut [f64]) {
    if !states.chunks_exact(STATE).any(|s| s[9] == 1.) {
        return;
    }
    let mut free = bodies.to_vec();
    let mut scratch = [0.; STATE];
    for _ in 0..64 {
        let mut peak = 0f64;
        for joint in joints {
            peak = peak.max(joint.lock(&mut scratch, &mut free));
        }
        if peak < 1e-11 {
            for (joint, state) in joints.iter().zip(states.chunks_exact_mut(STATE)) {
                if let Some(axis) = joint.axis {
                    let a = 6 * (joint.meta[0] as usize - 1);
                    let b = 6 * (joint.meta[1] as usize - 1);
                    state[10] = speed(axis, &free[a..], &free[b..]);
                }
            }
            return;
        }
    }
    // Keep the original speed when the projection cannot be resolved.
    for state in states.chunks_exact_mut(STATE) {
        state[9] = 0.;
    }
}

// Project the initial half kick through the locks. Remove only the
// unconstrained increment afterwards, as free motion integrates full loads.
fn kick(vel: &mut [f64], props: &[f64], forces: &[f64], dt: f64) {
    for ((v, p), f) in vel
        .chunks_exact_mut(6)
        .zip(props.chunks_exact(26))
        .zip(forces.chunks_exact(6))
    {
        for k in 0..3 {
            v[k] += dt * f[k];
        }
        let moment = crate::geometry::vec3(&f[3..]);
        if moment != [0.; 3] {
            let spin = crate::motion::torque(p, crate::geometry::quat(&p[22..]), moment);
            for k in 0..3 {
                v[3 + k] += dt * spin[k];
            }
        }
    }
}

fn solve(
    p: &mut [f64],
    mut trailer: Option<&mut [f64]>,
    plan: Option<&mut [f64]>,
    mut correction: Option<&mut [f64]>,
    inputs: Option<control::Inputs<'_>>,
) -> Option<i32> {
    if p.len() < 9 || !p.iter().all(|v| v.is_finite()) {
        return None;
    }
    let n = index(p[0], LIMIT)?;
    let m = index(p[1], 2 * LIMIT)?;
    let count = index(p[2], LIMIT)?;
    let h = p[3];
    let begin = index(p[4], 127)?;
    let end = index(p[5], 128)?;
    let refine = p[6] != 0.;
    let offset = index(p[7], p.len())?;
    let resume = p[8] != 0.;
    if begin >= end
        || h <= 0.
        || offset < 9 + n * 66
        || p.len() != offset + 4 * n + 6 * m + count * STATE
    {
        return None;
    }
    let (geometry, state) = p.split_at_mut(offset);
    let (axes, mut data) = geometry[9..].split_at_mut(n * 66);
    if !relax::valid_endpoints(axes, m) {
        return None;
    }
    let mut blocks = Vec::new();
    if let Some(extra) = trailer.as_deref_mut() {
        let mut previous = 0;
        for range in extra[2..].chunks_exact(2) {
            let first = index(range[0], n)?;
            let len = index(range[1], n)?;
            if first < previous || len < 2 || first + len > n {
                return None;
            }
            previous = first + len;
            // Tangential coupling or a sparse budget rejection leaves
            // this group on the ordinary iterative path.
            if let Some(block) =
                relax::refinement::Block::prepare(first, &axes[66 * first..66 * previous])
            {
                blocks.push(block);
            }
        }
    }
    let external = inputs.as_ref().map(|data| data.external);
    let authored = inputs.as_ref().is_some_and(|data| data.reports.is_some());
    let mut joints = Vec::with_capacity(count);
    for i in 0..count {
        let (meta, rest) = data.split_at_mut_checked(META)?;
        let a = index(meta[0], m)?;
        let b = index(meta[1], m)?;
        let locked = index(meta[4], 6)?;
        let max_kind = if authored {
            6
        } else if plan.is_some() || correction.is_some() {
            3
        } else {
            2
        };
        let has_row = index(meta[5], max_kind)? != 0;
        let (rows, rest) = rest.split_at_mut_checked(ROW * (locked + usize::from(has_row)))?;
        if rows.chunks_exact(ROW).any(|r| r[18] <= 0.) {
            return None;
        }
        let (locks, axis) = rows.split_at(ROW * locked);
        if authored {
            correction.as_deref_mut()?[i] = control::compile(meta, axis, h, external?[0] == 1.)?;
        }
        let axial = meta[5] != 0.;
        let pairs = if correction.is_some() {
            if index(meta[14], 1)? == 1 && meta[5] != 2. {
                return None;
            }
            0
        } else {
            index(meta[14], 6 * n)?
        };
        if a == 0 || b == 0 || a == b || meta[6] > meta[7] || meta[10] < 0. || meta[13] < 0. {
            return None;
        }
        let (terms, rest) = rest.split_at_mut_checked(2 * pairs)?;
        for term in terms.chunks_exact(2) {
            let slot = index(term[0], 4 * n)?;
            if slot >= 4 * n || slot % 4 == 3 {
                return None;
            }
        }
        if let Some(loads) = external {
            if meta[5] == 2. {
                meta[12] = acceleration(axis, &loads[1 + 6 * (a - 1)..], &loads[1 + 6 * (b - 1)..]);
                if !meta[12].is_finite() {
                    return None;
                }
            }
        }
        joints.push(Joint {
            meta,
            locks,
            axis: axial.then_some(axis),
            terms: std::borrow::Cow::Borrowed(terms),
        });
        data = rest;
    }
    if !data.is_empty() {
        return None;
    }
    if let Some(extra) = trailer.as_deref_mut() {
        extra[..2].fill(0.);
    }
    if correction.is_some() {
        velocity::contact_weights(&mut joints, axes, m)?;
    }
    let (loads, rest) = state.split_at_mut(4 * n);
    let (bodies, states) = rest.split_at_mut(m * 6);
    let half = external.filter(|f| f[0] == 1.);
    if let Some(f) = half {
        kick(bodies, &correction.as_deref()?[count..], &f[1..], h / 2.);
    }
    if begin == 0 && !resume {
        measure_free(&joints, bodies, states);
    }
    let mut result = 0;
    for pass in begin..end {
        // A sustained-contact refinement runs between the contact and
        // joint halves of this pass. Resume without applying contacts twice.
        let settled = if pass == begin && resume {
            false
        } else {
            let change = relax::mixed_pass(axes, loads, bodies);
            if refine && pass >= 2 && pass % 2 == 0 && change >= 1e-11 {
                let Some(extra) = trailer.as_deref_mut() else {
                    return Some(256 + pass as i32);
                };
                for block in &mut blocks {
                    if let Some(peak) = block.correct(axes, loads, bodies) {
                        extra[0] += 1.;
                        extra[1] = extra[1].max(peak as f64);
                    }
                }
            }
            change < 1e-11
        };
        for (j, s) in joints.iter().zip(states.chunks_exact_mut(STATE)) {
            j.step(h, s, bodies, loads);
        }
        if pass == 15 && count > 0 && count + n >= 2 {
            if let Some(extra) = correction.as_deref_mut() {
                let mut flags = vec![0.; count + n];
                let used = schedule(&mut flags, h, &joints, axes, states, loads, bodies)?;
                if used > 0 {
                    velocity::correct(
                        &flags[..used],
                        h,
                        &joints,
                        axes,
                        states,
                        loads,
                        bodies,
                        extra,
                    )?;
                    for load in loads.chunks_exact_mut(4) {
                        load[3] = 0.;
                    }
                }
            }
        }
        if n > 0 && pass >= 15 && settled {
            result = pass as i32 + 1;
            break;
        }
    }
    if let Some(f) = half {
        kick(bodies, &correction.as_deref()?[count..], &f[1..], -h / 2.);
    }
    if let Some(out) = inputs.and_then(|i| i.reports).filter(|r| !r.is_empty()) {
        control::observe(out, &joints, states, bodies, h)?;
    }
    if let Some(plan) = plan {
        let (used, flags) = plan.split_first_mut()?;
        *used = if end == 16 {
            schedule(flags, h, &joints, axes, states, loads, bodies)? as f64
        } else {
            0.
        };
    }
    Some(result)
}

fn schedule(
    flags: &mut [f64],
    h: f64,
    joints: &[Joint],
    axes: &[f64],
    states: &[f64],
    loads: &[f64],
    bodies: &[f64],
) -> Option<usize> {
    let count = joints.len();
    let n = axes.len() / 66;
    if count > 0 && count + n >= 2 {
        for (i, joint) in joints.iter().enumerate() {
            flags[i] = joint.unresolved(h, &states[i * STATE..], bodies) as u8 as f64;
        }
        for (i, row) in axes.chunks_exact(66).enumerate() {
            flags[count + i] = relax::unresolved(row, &loads[4 * i..], bodies) as u8 as f64;
        }
        if flags.iter().any(|&x| x != 0.) {
            return super::islands::corrections(flags, count, |i| {
                let row = if i < count {
                    joints[i].meta
                } else {
                    &axes[66 * (i - count)..]
                };
                [
                    if row[2] != 0. { row[0] } else { 0. },
                    if row[3] != 0. { row[1] } else { 0. },
                ]
            });
        }
    }
    Some(0)
}

pub fn run(p: &mut [f64]) -> i32 {
    match solve(p, None, None, None, None) {
        Some(result) if p.iter().all(|x| x.is_finite()) => result,
        _ => -1,
    }
}

// v2 uses header[6] for the range count. The trailer holds the solved
// block count, peak factor entries and sorted (first, length) pairs.
pub fn run_v2(packet: &mut [f64]) -> i32 {
    resident(packet, None, None, None)
}

// v3 appends a schedule length and one slot per joint and contact.
pub fn run_v3(packet: &mut [f64]) -> i32 {
    if packet.len() < 12 {
        return -1;
    }
    let (Some(n), Some(j)) = (index(packet[0], LIMIT), index(packet[2], LIMIT)) else {
        return -1;
    };
    let Some(end) = packet.len().checked_sub(1 + n + j) else {
        return -1;
    };
    let (base, plan) = packet.split_at_mut(end);
    resident(base, Some(plan), None, None)
}

// v4 appends physical drive caps (before diagonal scaling), 22 inertia
// and four orientation values per body, then five correction counters.
pub fn run_v4(packet: &mut [f64]) -> i32 {
    interval(packet, None)
}

// v5 appends a preparation flag and six external load values per body.
pub fn run_v5(packet: &mut [f64]) -> i32 {
    loaded(packet, None)
}

// v6 ends with optional eight-value observations per joint and one
// enable flag. It consumes authored motor fields and writes solver metadata.
pub fn run_v6(packet: &mut [f64]) -> i32 {
    let Some((&mut enabled, rest)) = packet.split_last_mut() else {
        return -1;
    };
    let Some(n) = rest.get(2).and_then(|&v| index(v, LIMIT)) else {
        return -1;
    };
    let Some(active) = index(enabled, 1) else {
        return -1;
    };
    let Some(at) = rest.len().checked_sub(n * active * control::REPORT) else {
        return -1;
    };
    let (base, out) = rest.split_at_mut(at);
    loaded(base, Some(out))
}
fn loaded(packet: &mut [f64], reports: Option<&mut [f64]>) -> i32 {
    let Some(m) = packet.get(1).and_then(|&x| index(x, 2 * LIMIT)) else {
        return -1;
    };
    let Some(at) = packet.len().checked_sub(1 + 6 * m) else {
        return -1;
    };
    let (base, external) = packet.split_at_mut(at);
    if !matches!(external[0], 0. | 1.) || !external.iter().all(|x| x.is_finite()) {
        return -1;
    }
    interval(base, Some(control::Inputs { external, reports }))
}
fn interval(packet: &mut [f64], inputs: Option<control::Inputs<'_>>) -> i32 {
    if packet.len() < 9 || packet[4] != 0. {
        return -1;
    }
    let (Some(n), Some(m), Some(j)) = (
        index(packet[0], LIMIT),
        index(packet[1], 2 * LIMIT),
        index(packet[2], LIMIT),
    ) else {
        return -1;
    };
    let end = if n > 0 {
        128.
    } else if j > 1 {
        16.
    } else {
        1.
    };
    if packet[5] != end {
        return -1;
    }
    let Some(start) = packet.len().checked_sub(j + 26 * m + 5) else {
        return -1;
    };
    let (base, extra) = packet.split_at_mut(start);
    if !extra[..j + 26 * m].iter().all(|x| x.is_finite()) || extra[..j].iter().any(|&x| x < 0.) {
        return -1;
    }
    extra[j + 26 * m..].fill(0.);
    resident(base, None, Some(extra), inputs)
}

fn resident(
    packet: &mut [f64],
    plan: Option<&mut [f64]>,
    correction: Option<&mut [f64]>,
    inputs: Option<control::Inputs<'_>>,
) -> i32 {
    if packet.len() < 11 || packet[8] != 0. {
        return -1;
    }
    let Some(count) = index(packet[6], LIMIT / 2) else {
        return -1;
    };
    let Some(offset) = packet.len().checked_sub(2 + 2 * count) else {
        return -1;
    };
    if offset < 9 {
        return -1;
    }
    let (p, extra) = packet.split_at_mut(offset);
    match solve(p, Some(extra), plan, correction, inputs) {
        Some(code) if p.iter().all(|x| x.is_finite()) => code,
        _ => -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    // Unit mass and inertia, one lock v_x + w_z = 0 and one driven spin.
    // Projecting (4, 2) gives (1, -1). The drive can add 0.25 rad/s.
    fn fixture() -> Vec<f64> {
        let mut p = vec![0.; 91];
        p[..9].copy_from_slice(&[0., 2., 1., 1., 0., 1., 0., 68., 0.]);
        p[9..24].copy_from_slice(&[
            1., 2., 0., 1., 1., 1., -10., 10., 1., 1., 0.25, 1., 0., 0.25, 0.,
        ]);
        let lock = &mut p[24..46];
        lock[0] = 1.;
        lock[8] = 1.;
        lock[9] = 1.;
        lock[17] = 1.;
        lock[18] = 2.;
        let axis = &mut p[46..68];
        axis[8] = 1.;
        axis[9] = -0.5;
        axis[17] = 0.5;
        axis[18] = 0.5;
        axis[21] = 1.;
        p[74] = 4.;
        p[79] = 2.;
        p
    }
    #[test]
    fn residual_checks_locks_drives_and_active_stops() {
        let mut p = fixture();
        let mut state = [0.; STATE];
        let mut bodies = [0.; 12];
        let check = |p: &[f64], state: &[f64], bodies: &[f64]| {
            Joint {
                meta: &p[9..24],
                locks: &p[24..46],
                axis: Some(&p[46..68]),
                terms: std::borrow::Cow::Borrowed(&[]),
            }
            .unresolved(1., state, bodies)
        };
        assert!(check(&p, &state, &bodies));
        state[0] = 0.25;
        assert!(!check(&p, &state, &bodies));
        bodies[6] = 1e-8;
        assert!(check(&p, &state, &bodies));
        bodies[6] = 0.;
        state[1] = 0.1;
        assert!(check(&p, &state, &bodies));
        p[15] = 0.;
        assert!(!check(&p, &state, &bodies));
        state[1] = 0.;
        p[14] = 2.;
        assert!(!check(&p, &state, &bodies));
        state[0] = 0.;
        assert!(check(&p, &state, &bodies));
    }
    #[test]
    fn resident_packet_validates_ranges_before_solving() {
        let mut p = vec![0.; 9 + 4 * 70 + 2 * 6];
        p[..9].copy_from_slice(&[4., 2., 0., 0.01, 0., 16., 2., 273., 0.]);
        for row in p[9..273].chunks_exact_mut(66) {
            row[..5].copy_from_slice(&[1., 2., 1., 1., 1.]);
            row[19] = 0.5;
        }
        p.extend([0., 0., 0., 2., 2., 2.]);
        let mut good = p.clone();
        assert_eq!(run_v2(&mut good), 16);
        for len in 0..p.len() {
            let mut part = p[..len].to_vec();
            assert_eq!(run_v2(&mut part), -1);
            assert_eq!(part, &p[..len]);
        }
        for (at, value) in [
            (6, 0.5),
            (8, 1.),
            (p.len() - 2, 1.),
            (p.len() - 1, 3.),
            (p.len() - 3, 1.),
            (p.len() - 4, f64::NAN),
        ] {
            let mut invalid = p.clone();
            invalid[at] = value;
            assert_eq!(run_v2(&mut invalid), -1);
            assert_eq!(&invalid[273..301], &p[273..301]);
        }
    }

    #[test]
    fn sampling_free_speed_preserves_reactions_and_motion() {
        let mut p = fixture();
        let mut observed = p.clone();
        observed[89] = 1.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(run(&mut observed), 0);
        assert_eq!(&p[..89], &observed[..89]);
        assert_eq!(observed[90], -1.);
        assert_eq!((p[74], p[79]), (0.75, -0.75));
        assert_eq!((p[80], p[81]), (0.25, 0.));
        assert_eq!((p[83], p[88]), (-3.25, 0.5));
        let work = (p[80] / 0.5) * (observed[90] + p[79]) * 0.5;
        assert_eq!(work, 0.75f64.powi(2) - 1.);
    }
    #[test]
    fn drive_and_stop_preserve_separate_budgets() {
        let mut p = fixture();
        p[16] = -0.9;
        assert_eq!(run(&mut p), 0);
        assert!((p[79] + 0.9).abs() < 1e-12);
        assert_eq!(p[80], 0.25);
        assert!((p[81] + 0.15).abs() < 1e-12);
    }
    #[test]
    fn reject_truncation_and_invalid_indices_before_mutation() {
        let mut p = fixture();
        for n in 0..p.len() {
            assert_eq!(run(&mut p[..n]), -1);
        }
        for (i, value) in [(7, 67.), (9, 1.1), (10, 3.), (13, 7.), (23, 1.), (42, 0.)] {
            let mut q = p.clone();
            q[i] = value;
            let saved = q.clone();
            assert_eq!(run(&mut q), -1);
            assert_eq!(q, saved);
        }
    }
}
