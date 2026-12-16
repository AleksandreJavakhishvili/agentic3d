//! Assemble each unresolved island in solver order. Corrections are
//! transactional: publish reactions and motor splits only on acceptance.
use super::{jacobian, Joint, ROW, STATE};
use crate::{
    geometry::quat,
    relax::coupled::{self, HEADER, ROW as WIDTH},
};

// v4 uses contact word 65 for sustained contact, and joint word 14
// to request feedback. Index by moving endpoint only. Preserve the summation
// order of endpoint A then B, and normal before the two friction directions.
pub(super) fn contact_weights(joints: &mut [Joint], axes: &[f64], bodies: usize) -> Option<()> {
    use crate::dot;
    if axes.is_empty() || !joints.iter().any(|j| j.meta[14] == 1.) {
        return Some(());
    }
    let mut links = vec![Vec::new(); bodies];
    for (i, c) in axes.chunks_exact(66).enumerate() {
        if c[65] == 0. {
            continue;
        }
        if c[65] != 1. {
            return None;
        }
        for side in 0..2 {
            if c[2 + side] != 0. {
                links[c[side] as usize - 1].push((i, side));
            }
        }
    }
    // Bound expansion even for a hub shared by many drives and contacts.
    let mut budget = 263 * crate::LIMIT / 2;
    for j in joints.iter_mut().filter(|j| j.meta[14] == 1.) {
        let axis = j.axis?;
        for end in 0..2 {
            let sign = if end == 0 { -1. } else { 1. };
            let angular = &axis[12 + end * 3..];
            for &(i, side) in &links[j.meta[end] as usize - 1] {
                let c = &axes[66 * i..];
                let count = if c[20] == 0. { 1 } else { 3 };
                budget = budget.checked_sub(count)?;
                for k in 0..count {
                    let r = &c[22 * k..];
                    let weight = sign * c[2 + side] * dot(&axis[9..], &r[4..])
                        + dot(angular, &r[7 + 3 * side..]);
                    if weight != 0. {
                        j.terms
                            .to_mut()
                            .extend([(4 * i + k) as f64, if side == 0 { weight } else { -weight }]);
                    }
                }
            }
        }
    }
    Some(())
}

struct Impulse {
    joint: usize,
    prior: f64,
    diagonal: f64,
    sign: f64,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn correct(
    mut plan: &[f64],
    h: f64,
    joints: &[Joint],
    axes: &[f64],
    states: &mut [f64],
    loads: &mut [f64],
    bodies: &mut [f64],
    extra: &mut [f64],
) -> Option<()> {
    let (caps, rest) = extra.split_at_mut(joints.len());
    let (props, stats) = rest.split_at_mut(bodies.len() / 6 * 26);
    let mut ids = vec![0; bodies.len() / 6];
    let mut slots = vec![None; axes.len() / 66];
    let mut members = Vec::new();
    let mut system = Vec::new();
    let mut records = Vec::new();
    let mut motors = Vec::new();
    let mut hits = Vec::new();
    while !plan.is_empty() {
        let len = 1 + plan[1..].iter().take_while(|&&i| i > 0.).count();
        let (group, next) = plan.split_at(len);
        plan = next;
        members.clear();
        records.clear();
        motors.clear();
        hits.clear();
        system.clear();
        system.resize(HEADER, 0.);
        let mut local = |i: usize| {
            if ids[i] == 0 {
                members.push(i);
                ids[i] = members.len();
            }
            ids[i] as f64
        };
        for &entry in group {
            let i = entry.abs() as usize - 1;
            if i >= joints.len() {
                hits.push(i - joints.len());
                continue;
            }
            let joint = &joints[i];
            let m = joint.meta;
            let state = &states[i * STATE..];
            let endpoints = [m[1] as usize - 1, m[0] as usize - 1];
            let mut row =
                |r: &[f64], target: f64, cap: f64, compliance: f64, prior: f64, sign: f64| {
                    let mut axis = jacobian(
                        r,
                        if sign < 0. { -1. } else { 1. },
                        endpoints.map(&mut local),
                        [0, 1].map(|k| {
                            let body = &props[26 * endpoints[k]..];
                            (m[3 - k], body, quat(&body[22..]))
                        }),
                    );
                    axis[19..23].copy_from_slice(&[target, cap, compliance, prior]);
                    system.extend(axis);
                    records.push(Impulse {
                        joint: i,
                        prior,
                        diagonal: r[18],
                        sign,
                    });
                };
            for r in joint.locks.chunks_exact(ROW) {
                row(r, 0., -2., 0., 0., 0.)
            }
            let Some(axis) = joint.axis else { continue };
            if m[5] == 3. {
                continue;
            }
            let limited = m[6] != -f64::MAX || m[7] != f64::MAX;
            let d = axis[18];
            if caps[i] > 0. {
                let (target, compliance) = if m[5] == 2. {
                    motors.push((i, limited));
                    (0., 0.)
                } else {
                    (m[9] / m[8], d / (h * m[8]))
                };
                row(axis, target, caps[i], compliance, state[0] / d, 0.);
            }
            if limited {
                let stop = state[1] / d;
                row(axis, m[6], -1., 0., stop.max(0.), 1.);
                row(axis, -m[7], -1., 0., (-stop).max(0.), -1.);
            }
        }
        let count = records.len();
        let mut friction = false;
        for (k, &i) in hits.iter().enumerate() {
            let contact = &axes[66 * i..];
            let pair = [
                local(contact[0] as usize - 1),
                local(contact[1] as usize - 1),
            ];
            friction |= contact[20] > 0.;
            slots[i] = Some(count + 3 * k);
            for side in 0..3 {
                let mut row = [0.; WIDTH];
                row[..2].copy_from_slice(&pair);
                let at = side * 22;
                row[2..19].copy_from_slice(&contact[at + 2..at + 19]);
                if side == 0 {
                    row[19..22].copy_from_slice(&[contact[21], contact[20], contact[41]])
                }
                row[22] = loads[i * 4 + side];
                system.extend(row);
            }
        }
        let start = system.len();
        system[..4].copy_from_slice(&[count as f64, hits.len() as f64, members.len() as f64, h]);
        for &i in &members {
            system.extend_from_slice(&bodies[6 * i..6 * i + 6]);
            ids[i] = 0;
        }
        let motor_start = system.len();
        let mut first = 0;
        for &(i, limited) in &motors {
            let joint = &joints[i];
            let m = joint.meta;
            let s = &states[STATE * i..];
            while records.get(first)?.joint != i {
                first += 1
            }
            first += joint.locks.len() / ROW;
            system.extend([
                first as f64,
                joint.axis?[18],
                m[8],
                m[9],
                m[11],
                m[12],
                m[13],
                s[0],
                s[1],
                s[2],
                limited as u8 as f64,
                (joint.terms.len() / 2) as f64,
            ]);
            for term in joint.terms.chunks_exact(2) {
                let slot = term[0] as usize;
                system.extend([(slots[slot / 4]? + slot % 4) as f64, term[1]]);
            }
        }
        for &i in &hits {
            slots[i] = None
        }
        if count == 0 && hits.is_empty() {
            continue;
        }
        let result = coupled::run_v2(&mut system);
        stats[2] = stats[2].max(system[6]);
        stats[3] = stats[3].max(system[7]);
        stats[4] += system[8];
        if result < 0 {
            return None;
        }
        if result == 0 {
            continue;
        }
        if !hits.is_empty() {
            stats[friction as usize] += 1.;
        }
        for (k, &i) in members.iter().enumerate() {
            bodies[6 * i..6 * i + 6].copy_from_slice(&system[start + k * 6..start + k * 6 + 6]);
        }
        for (k, &i) in hits.iter().enumerate() {
            for side in 0..3 {
                loads[4 * i + side] = system[HEADER + WIDTH * (count + k * 3 + side) + 22];
            }
        }
        for (r, record) in system[HEADER..].chunks_exact(WIDTH).zip(&records) {
            let s = &mut states[STATE * record.joint..];
            let change = r[22] - record.prior;
            let (dest, axis) = if r[4..7] == [0.; 3] { (6, 7) } else { (3, 4) };
            for k in 0..3 {
                s[dest + k] += r[axis + k] * change;
            }
            if r[20] >= 0. {
                s[0] = r[22] * record.diagonal;
            }
            if record.sign != 0. {
                s[1] += record.sign * change * record.diagonal;
            }
        }
        let mut at = motor_start;
        for &(i, _) in &motors {
            states[STATE * i..STATE * i + 3].copy_from_slice(&system[at + 7..at + 10]);
            at += 12 + joints[i].terms.len();
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sustained_feedback_preserves_endpoint_signs_and_omits_slipping_axes_without_friction() {
        let mut meta = [0.; super::super::META];
        meta[..2].copy_from_slice(&[1., 2.]);
        meta[14] = 1.;
        let mut axis = [0.; ROW];
        axis[9..18].copy_from_slice(&[1., 0., 0., 0., 2., 0., 0., 0., 3.]);
        let mut joints = [Joint {
            meta: &meta,
            axis: Some(&axis),
            locks: &[],
            terms: std::borrow::Cow::Borrowed(&[]),
        }];
        let mut contacts = [0.; 198];
        for (i, c) in contacts.chunks_exact_mut(66).enumerate() {
            // Order the B contact first to exercise the endpoint permutation.
            c[..5].copy_from_slice(&[3., if i == 0 { 2. } else { 1. }, 0., 0.5, 1.]);
            c[20] = if i == 0 { 0. } else { 0.3 };
            c[65] = if i == 2 { 0. } else { 1. };
            c[22 + 11] = 1.;
            c[44 + 12] = 1.;
        }
        contact_weights(&mut joints, &contacts, 3).unwrap();
        assert_eq!(joints[0].terms.as_ref(), &[4., 0.5, 5., -2., 0., -0.5]);
    }
}
