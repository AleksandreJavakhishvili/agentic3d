//! Transactional velocity correction. Each tangent starts at the same
//! scalar solution. Only an accepted island publishes velocities and loads.
use super::{apply, endpoints, speed};
use crate::{dot, drive, friction, normal, packet_index as index, LIMIT};

// Header: joint axis, contact and body counts, dt, band and hub count
// (v2 replaces these two fields with a force-friction flag and zero),
// two factor peaks, budget rejection and number of tangent trials.
// Axis: 19 geometry scalars, target, cap (-2 lock, -1 stop) or friction,
// compliance or friction step, accumulated load and bordered ordering.
// Then six velocities per body, followed by motor descriptors and terms.
// Motor: axis, diagonal, gain, demand, speed, external load, effort,
// applied, stopped, load estimate, limit flag and (axis, weight) count.
pub(crate) const HEADER: usize = 10;
pub(crate) const ROW: usize = 24;
const MOTOR: usize = 12;

pub(crate) fn append_contact(
    system: &mut Vec<f64>,
    contact: &[f64],
    pair: [f64; 2],
    loads: &[f64],
) {
    for side in 0..3 {
        let mut row = [0.; ROW];
        row[..2].copy_from_slice(&pair);
        let at = side * 22;
        row[2..19].copy_from_slice(&contact[at + 2..at + 19]);
        if side == 0 {
            row[19..22].copy_from_slice(&[contact[21], contact[20], contact[41]])
        }
        row[22] = loads[side];
        system.extend(row);
    }
}

struct Motor {
    at: usize,
    row: usize,
    free: f64,
    load: f64,
    split: [f64; 2],
}
impl Motor {
    fn proposal(&self, h: f64, m: &[f64]) -> drive::Drive {
        drive::integrate(h, m[4] - self.free + h * self.load, m[2], self.load, m[6])
    }
    fn tangent(&self, h: f64, m: &[f64], row: &mut [f64]) {
        let p = self.proposal(h, m);
        // Capped phases have unit derivative. Bound the response to
        // keep the linearized equation finite even when fully capped.
        let response = (-libm::expm1(-m[2] * (h - p.leading - p.trailing))).clamp(1e-8, 1. - 1e-10);
        row[19] = self.free + p.impulse / response;
        row[21] = m[1] * (1. - response) / response;
    }
    fn check(&mut self, h: f64, m: &[f64], rows: &[f64], bodies: &[f64]) -> bool {
        let r = &rows[self.row * ROW..];
        let (lo, hi, stop) = if m[10] == 1. {
            (r[ROW + 19], -r[2 * ROW + 19], r[ROW + 22] - r[2 * ROW + 22])
        } else {
            (-f64::MAX, f64::MAX, 0.)
        };
        let total = (r[22] + stop) * m[1];
        let v = joint_speed(r, bodies);
        self.free = v - total;
        if m[11] > 0. {
            let mut kick = 0.;
            for term in m[MOTOR..MOTOR + 2 * m[11] as usize].chunks_exact(2) {
                kick += term[1] * rows[ROW * term[0] as usize + 22];
            }
            self.load = m[5] + kick / h;
        }
        let trial = self.free + self.proposal(h, m).impulse;
        let safe = trial.clamp(lo, hi);
        let cap = r[20] * m[1];
        let motor = if trial == safe {
            total
        } else {
            (h * (m[3] - m[2] * safe)).clamp(-cap, cap)
        };
        self.split = [motor, total - motor];
        (safe - v).abs() < 5e-11
            && motor.abs() <= cap + 1e-9
            && (trial == safe || (safe - trial) * self.split[1] >= 0.)
    }
}

// The mount stores the opposite endpoint order from its impulse row.
// Preserve the order of angular additions when measuring the drive.
fn joint_speed(r: &[f64], bodies: &[f64]) -> f64 {
    let a = &bodies[(r[0] as usize - 1) * 6..];
    let b = &bodies[(r[1] as usize - 1) * 6..];
    dot(a, &r[4..]) - dot(b, &r[4..]) - dot(&b[3..], &r[10..]) + dot(&a[3..], &r[7..])
}

#[derive(Default)]
struct Workspace {
    automatic: bool,
    layout: Option<friction::layout::Layout>,
    normal: normal::Solver,
    friction: friction::Solver,
    packet: Vec<f64>,
    order: Vec<usize>,
}

// Joint rows precede triples of contact axes. The sparse solver needs
// only normals. Compute the bordered layout lazily and reuse it across trials.
impl Workspace {
    fn correct(
        &mut self,
        header: &mut [f64],
        rows: &mut [f64],
        bodies: &mut [f64],
        mixed: bool,
    ) -> bool {
        let joints = header[0] as usize;
        let count = rows.len() / ROW;
        let order = &mut self.order;
        order.clear();
        let packet = &mut self.packet;
        packet.clear();
        if mixed && self.automatic {
            if self.layout.is_none() {
                let contacts = header[1] as usize;
                let pairs: Vec<_> = (joints..count)
                    .step_by(3)
                    .chain(0..joints)
                    .map(|i| {
                        let row = &rows[i * ROW..];
                        [0, 1].map(|side| {
                            if row[side + 2] == 0. {
                                0
                            } else {
                                row[side] as usize
                            }
                        })
                    })
                    .collect();
                self.layout = friction::layout::plan(&pairs, contacts, bodies.len() / 6);
            }
            let Some(layout) = &self.layout else {
                header[8] = 1.;
                return false;
            };
            order.extend_from_slice(&layout.axes);
            packet.extend([count as f64, layout.band as f64, layout.hubs as f64, 1.]);
        } else if mixed {
            if header[4] == 0. {
                header[8] = 1.;
                return false;
            }
            order.resize(count, 0);
            for (i, r) in rows.chunks_exact(ROW).enumerate() {
                order[r[23] as usize] = i;
            }
            packet.extend([count as f64, header[4], header[5], 1.]);
        } else {
            order.extend(0..joints);
            order.extend((joints..count).step_by(3));
            packet.extend([order.len() as f64, 0.]);
        }
        let n = order.len();
        for &i in order.iter() {
            let r = &rows[i * ROW..];
            let at = packet.len();
            packet.extend_from_slice(&r[..19]);
            for side in 0..2 {
                if r[side + 2] == 0. {
                    packet[at + side] = 0.;
                } else if mixed {
                    if let Some(layout) = &self.layout {
                        packet[at + side] = layout.ids[r[side] as usize] as f64;
                    }
                }
            }
            let cap = if r[20] == -2. { f64::INFINITY } else { r[20] };
            if mixed {
                if i < joints {
                    packet.extend([0., cap, r[21]])
                } else if (i - joints) % 3 == 0 {
                    packet.extend([1., r[20], r[21]])
                } else {
                    packet.extend([0.; 3])
                }
            } else if i < joints {
                packet.extend([cap, if cap.is_infinite() { 1. } else { 0. }, r[21], 0.]);
            } else {
                packet.extend([-1., 0., 0., 0.])
            }
        }
        let at = packet.len();
        packet.resize(at + if mixed { 3 * n } else { 4 * n }, 0.);
        for pass in 0..3 {
            let mut settled = true;
            for (k, &i) in order.iter().enumerate() {
                let r = &rows[i * ROW..];
                let (a, b) = endpoints(r, bodies);
                let mut error = r[19] - speed(None, r, a, b);
                if i < joints {
                    error -= r[21] * r[22];
                }
                packet[at + k] = r[22];
                packet[at + n + k] = if mixed { -error } else { error };
                if !mixed && packet[at + 3 * n + k] != 0. && error.abs() > 1e-11 {
                    settled = false;
                }
            }
            if pass > 0 && !mixed && settled {
                break;
            }
            if mixed {
                let result = self.friction.run(packet, pass > 0);
                header[7] = header[7].max(if result < -2 {
                    (-result - 3) as f64
                } else {
                    result as f64
                });
                if result < 0 {
                    return pass > 0;
                }
            } else {
                let Some(peak) = self.normal.run(packet, pass > 0) else {
                    return pass > 0;
                };
                header[6] = header[6].max(peak as f64);
            }
            for (k, &i) in order.iter().enumerate() {
                if !mixed && pass > 0 && packet[at + 3 * n + k] == 0. {
                    continue;
                }
                let r = &mut rows[i * ROW..];
                let delta = packet[at + 2 * n + k];
                r[22] += delta;
                if delta != 0. {
                    let (a, b) = endpoints(r, bodies);
                    apply(None, a, r, 0, delta);
                    apply(None, b, r, 1, -delta);
                }
            }
        }
        true
    }
}

fn solve(p: &mut [f64], automatic: bool) -> Option<bool> {
    if !p.iter().all(|x| x.is_finite()) {
        return None;
    }
    let (header, rest) = p.split_at_mut_checked(HEADER)?;
    let joints = index(header[0], LIMIT)?;
    let count = joints + 3 * index(header[1], LIMIT)?;
    let size = index(header[2], 2 * count)?;
    let h = header[3];
    let band = if automatic {
        index(header[4], 1)?;
        0
    } else {
        index(header[4], count.max(2))?
    };
    let hubs = index(header[5], size)?;
    if count == 0 || h <= 0. || (band != 0 && band < 2) || hubs > count || (automatic && hubs != 0)
    {
        return None;
    }
    let (original, rest) = rest.split_at_mut_checked(count * ROW)?;
    let (saved, terms) = rest.split_at_mut_checked(6 * size)?;
    let mut seen = if automatic {
        vec![]
    } else {
        vec![false; count]
    };
    let mut friction = automatic && header[4] == 1.;
    for (i, r) in original.chunks_exact(ROW).enumerate() {
        if r[0] == r[1] {
            return None;
        }
        for side in 0..2 {
            if index(r[side], size)? == 0 || r[side + 2] < 0. {
                return None;
            }
        }
        if automatic {
            if r[23] != 0. {
                return None;
            }
            if i >= joints && (i - joints) % 3 != 0 {
                let base = (i - (i - joints) % 3) * ROW;
                if r[..4] != original[base..base + 4] {
                    return None;
                }
            }
        } else {
            let slot = index(r[23], count - 1)?;
            if std::mem::replace(&mut seen[slot], true) {
                return None;
            }
        }
        if i < joints && (r[21] < 0. || (r[20] < 0. && !matches!(r[20], -1. | -2.))) {
            return None;
        }
        if i >= joints && (i - joints) % 3 == 0 {
            if r[20] < 0.
                || r[21] < 0.
                || (band > 0
                    && (original[(i + 1) * ROW + 23] != r[23] + 1.
                        || original[(i + 2) * ROW + 23] != r[23] + 2.))
            {
                return None;
            }
            friction |= r[20] > 0.;
        }
    }
    let mut motors = Vec::new();
    let mut at = 0;
    let mut next = 0;
    while at < terms.len() {
        let m = terms.get(at..at + MOTOR)?;
        let row = index(m[0], joints)?;
        if row < next
            || row >= joints
            || m[1] <= 0.
            || m[2] < 0.
            || m[6] < 0.
            || original[row * ROW + 20] <= 0.
        {
            return None;
        }
        next = row + 1 + 2 * index(m[10], 1)?;
        if next > joints
            || (next > row + 1 && original[(row + 1) * ROW + 19] > -original[(row + 2) * ROW + 19])
        {
            return None;
        }
        let end = at + MOTOR + 2 * index(m[11], terms.len())?;
        for t in terms.get(at + MOTOR..end)?.chunks_exact(2) {
            if index(t[0], count - 1)? < joints {
                return None;
            }
        }
        motors.push(Motor {
            at,
            row,
            free: joint_speed(&original[row * ROW..], saved) - m[7] - m[8],
            load: m[9],
            split: [0.; 2],
        });
        at = end;
    }
    header[6..].fill(0.);
    let mut work = Workspace {
        automatic,
        ..Default::default()
    };
    let mut rows = original.to_vec();
    let mut bodies = saved.to_vec();
    for pass in 1..=12 {
        header[9] = pass as f64;
        if pass > 1 {
            rows.copy_from_slice(original);
            bodies.copy_from_slice(saved);
        }
        for motor in &motors {
            motor.tangent(h, &terms[motor.at..], &mut rows[motor.row * ROW..]);
        }
        if (friction || !work.correct(header, &mut rows, &mut bodies, false))
            && !work.correct(header, &mut rows, &mut bodies, true)
        {
            return Some(false);
        }
        let mut accepted = true;
        for motor in &mut motors {
            accepted &= motor.check(h, &terms[motor.at..], &rows, &bodies);
        }
        if accepted {
            if !bodies.iter().chain(&rows).all(|x| x.is_finite())
                || motors
                    .iter()
                    .any(|m| !m.load.is_finite() || !m.split.iter().all(|x| x.is_finite()))
            {
                return Some(false);
            }
            saved.copy_from_slice(&bodies);
            for (dest, src) in original.chunks_exact_mut(ROW).zip(rows.chunks_exact(ROW)) {
                dest[22] = src[22];
            }
            for motor in motors {
                terms[motor.at + 7..motor.at + 10].copy_from_slice(&[
                    motor.split[0],
                    motor.split[1],
                    motor.load,
                ]);
            }
            return Some(true);
        }
    }
    Some(false)
}

pub fn run(p: &mut [f64]) -> i32 {
    solve(p, false).map_or(-1, i32::from)
}

// v2 header[4] forces the bordered path for contact-only refinements.
// Header[5] and row[23] are reserved. Layout is computed only on demand.
pub fn run_v2(p: &mut [f64]) -> i32 {
    solve(p, true).map_or(-1, i32::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    const BODY: usize = HEADER + 3 * ROW;
    const DRIVE: usize = BODY + 12;

    // Drive a unit mass toward 1 m/s with a hard travel stop. The
    // external velocity is zero and damping is one over a one-second step.
    fn slider(limit: f64) -> Vec<f64> {
        let mut p = vec![0.; DRIVE + MOTOR];
        p[..6].copy_from_slice(&[3., 0., 2., 1., 2., 0.]);
        for (i, row) in p[HEADER..BODY].chunks_exact_mut(ROW).enumerate() {
            row[..5].copy_from_slice(&[1., 2., 1., 0., if i == 2 { -1. } else { 1. }]);
            row[19] = [0., -1., -limit][i];
            row[20] = if i == 0 { 2. } else { -1. };
            row[23] = i as f64;
        }
        p[DRIVE..].copy_from_slice(&[0., 1., 1., 1., 1., 0., 2., 0., 0., 0., 1., 0.]);
        p
    }

    #[test]
    fn free_drive_and_engaged_stop_report_separate_impulses() {
        for (limit, v, motor) in [
            (1., 1. - libm::exp(-1.), 1. - libm::exp(-1.)),
            (0.25, 0.25, 0.75),
        ] {
            let mut p = slider(limit);
            assert_eq!(run(&mut p), 1);
            assert!((p[BODY] - v).abs() < 1e-12);
            assert!((p[DRIVE + 7] - motor).abs() < 1e-12);
            assert!((p[DRIVE + 8] - (v - motor)).abs() < 1e-12);
        }
    }

    #[test]
    fn invalid_layout_and_truncated_descriptors_do_not_publish_state() {
        let p = slider(1.);
        for len in (0..DRIVE).chain(DRIVE + 1..p.len()) {
            let mut truncated = p[..len].to_vec();
            assert_eq!(run(&mut truncated), -1);
            assert_eq!(truncated, &p[..len]);
        }
        for (at, value) in [
            (HEADER, 0.),
            (HEADER + 23, 1.),
            (DRIVE, 1.),
            (DRIVE + 1, 0.),
            (DRIVE + 11, 1.),
            (HEADER + ROW + 19, 2.),
        ] {
            let mut bad = p.clone();
            bad[at] = value;
            let before = bad.clone();
            assert_eq!(run(&mut bad), -1);
            assert_eq!(bad, before);
        }
    }
}
