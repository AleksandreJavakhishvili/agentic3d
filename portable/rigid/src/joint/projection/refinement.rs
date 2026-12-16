//! v2 appends pre-drift orientations (four words per body) and six counters
//! to the v1 sweep. Both refinement boundaries stay inside the same call.
use super::{geometry, index, pose, sweep, BODY, JOINT, LIMIT, ROW, TOL};
use crate::{
    geometry::{quat, vec3},
    islands,
    motion::torque,
    relax::coupled,
};

#[derive(Default)]
struct Workspace {
    order: Vec<f64>,
    ids: Vec<usize>,
    members: Vec<usize>,
    system: Vec<f64>,
    offsets: Vec<f64>,
}

impl Workspace {
    // Fixed supports don't couple mounts. Disabled links can split an island
    // during pose repair. Drift groups containing a disabled link are skipped.
    fn group(&mut self, bodies: &[f64], joints: &[f64]) -> Result<usize, i32> {
        self.order.clear();
        self.ids.resize(bodies.len() / BODY, 0);
        for j in joints.chunks_exact(JOINT) {
            let endpoints = [j[1] as usize, j[2] as usize];
            let active = endpoints.iter().all(|i| bodies[i * BODY + 36] != 0.);
            for i in endpoints {
                self.order.push(if active && bodies[i * BODY + 22] != 0. {
                    (i + 1) as f64
                } else {
                    0.
                });
            }
            self.order.push(0.);
        }
        let count = islands::run(&mut self.order);
        if count < 0 {
            Err(-1)
        } else {
            Ok(count as usize)
        }
    }

    fn id(&mut self, i: usize) -> f64 {
        if self.ids[i] == 0 {
            self.members.push(i);
            self.ids[i] = self.members.len();
        }
        self.ids[i] as f64
    }

    fn refine(
        &mut self,
        packet: &mut [f64],
        initial: &[f64],
        stats: &mut [f64],
        drift: bool,
    ) -> Result<(), i32> {
        let (header, data) = packet.split_at_mut(6);
        let n = header[0] as usize;
        let m = header[1] as usize;
        let (repeat, data) = data.split_at_mut(m);
        let (bodies, joints) = data.split_at_mut(n * BODY);
        let count = self.group(bodies, joints)?;
        let mut end = 0;
        let mut geom = [0.; 240];
        for group in 0..count {
            let first = end;
            end += self.order[m + 2 * group] as usize;
            if end - first < 2 {
                continue;
            }
            self.system.clear();
            self.system.resize(coupled::HEADER, 0.);
            let mut needed = false;
            for slot in first..end {
                let i = self.order[slot] as usize;
                header[5] = i as f64;
                let j = &joints[i * JOINT..];
                if drift && repeat[j[3] as usize] == 0. {
                    needed = false;
                    break;
                }
                let (a, b) = (j[1] as usize, j[2] as usize);
                let (locks, value) = geometry(j, bodies, a * BODY, b * BODY, &mut geom)?;
                if j[4] == 1. {
                    let excess = value - value.clamp(j[5], j[6]);
                    if drift && excess != 0. {
                        needed = false;
                        break;
                    }
                    needed |= excess.abs() > TOL;
                }
                // Coupled impulses act positively on B. Preserve the order
                // used by velocity rows when assigning dense endpoint ids.
                let ids = [self.id(b), self.id(a)];
                let basis = if drift { &j[22..] } else { &geom[96..] };
                let rows = locks + if !drift && j[4] == 1. { 2 } else { 0 };
                for k in 0..rows {
                    let (target, sign, cap) = if k < locks {
                        let error = geom[228 + 2 * k];
                        needed |= error.abs() > TOL;
                        (-error, 1., -2.)
                    } else if k == locks {
                        (j[5] - value, 1., -1.)
                    } else {
                        (value - j[6], -1., -1.)
                    };
                    // The first nine values are the original Jacobian.
                    // Remaining mount entries are orthogonalized and cannot
                    // be used to assemble the simultaneous displacement solve.
                    let r = &basis[k.min(locks) * ROW..];
                    let mut row = [0.; coupled::ROW];
                    row[..2].copy_from_slice(&ids);
                    row[4..7].copy_from_slice(&vec3(r).map(|x| sign * x));
                    for (side, id) in [b, a].into_iter().enumerate() {
                        let body = &bodies[id * BODY..];
                        let q = if drift {
                            quat(&initial[id * 4..])
                        } else {
                            quat(&body[26..])
                        };
                        let cross = if side == 0 {
                            vec3(&r[6..]).map(|x| sign * x)
                        } else {
                            vec3(&r[3..]).map(|x| -sign * x)
                        };
                        row[2 + side] = body[22];
                        let at = 7 + side * 3;
                        row[at..at + 3].copy_from_slice(&cross);
                        if body[22] != 0. {
                            row[at + 6..at + 9].copy_from_slice(&torque(body, q, cross));
                        }
                    }
                    row[19] = target;
                    row[20] = cap;
                    self.system.extend(row);
                }
            }
            if needed {
                let dt = if drift { header[2] } else { 0. };
                if self.solve(bodies, dt, stats)? {
                    stats[usize::from(!drift)] += 1.
                } else {
                    stats[2] += 1.
                }
            }
            for id in self.members.drain(..) {
                self.ids[id] = 0
            }
        }
        Ok(())
    }

    fn solve(&mut self, bodies: &mut [f64], dt: f64, stats: &mut [f64]) -> Result<bool, i32> {
        let p = &mut self.system;
        let start = p.len();
        p[0] = ((start - coupled::HEADER) / coupled::ROW) as f64;
        p[2] = self.members.len() as f64;
        p[3] = 1.;
        p.resize(start + 6 * self.members.len(), 0.);
        let status = coupled::run_v2(p);
        stats[3] = stats[3].max(p[6]);
        stats[4] = stats[4].max(p[7]);
        stats[5] += p[8];
        if status < 0 {
            return Err(-5);
        }
        if status == 0 {
            return Ok(false);
        }
        let out = &mut self.offsets;
        out.clear();
        out.push(dt);
        for (&id, delta) in self.members.iter().zip(p[start..].chunks_exact(6)) {
            let body = &bodies[id * BODY..];
            if body[22] != 0. {
                out.extend_from_slice(&body[23..36]);
                out.extend_from_slice(delta);
            }
        }
        // Reject the whole island if any curvature correction exceeds
        // the allowed rotation. Never publish a partially corrected pose.
        if pose::displace(out) != 0 {
            return Ok(false);
        }
        let mut at = 1;
        for &id in &self.members {
            let body = &mut bodies[id * BODY..];
            if body[22] != 0. {
                body[23..36].copy_from_slice(&out[at..at + 13]);
                at += 19;
            }
        }
        Ok(true)
    }
}

fn complete(p: &mut [f64]) -> Result<(), i32> {
    if p.len() < 6 || p[3] != 0. {
        return Err(-1);
    }
    let n = index(p[0], LIMIT).ok_or(-1)?;
    let m = index(p[1], LIMIT).ok_or(-1)?;
    if n > 2 * m || p.len() != 12 + m * (1 + JOINT) + n * (BODY + 4) {
        return Err(-1);
    }
    let (packet, extra) = p.split_at_mut(6 + m * (1 + JOINT) + n * BODY);
    let (initial, stats) = extra.split_at_mut(n * 4);
    if packet[2] > 0.
        && initial
            .chunks_exact(4)
            .any(|q| q == [0.; 4] || q.iter().any(|v| !v.is_finite()))
    {
        return Err(-1);
    }
    stats.fill(0.);
    let mut work = Workspace::default();
    loop {
        let phase = sweep(packet)?;
        if phase == 0 {
            return Ok(());
        }
        work.refine(packet, initial, stats, phase == 1)?;
    }
}
pub(crate) fn run_v2(p: &mut [f64]) -> i32 {
    complete(p).map_or_else(|e| e, |_| 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Relative X-axis rotation on bodies with inverse inertia 1 and 3.
    // One radian of correction gives +0.25 and -0.75. The latter exceeds
    // the drift cap even though the first body is individually acceptable.
    fn correction(target: f64) -> Workspace {
        let mut system = vec![0.; coupled::HEADER + coupled::ROW];
        let r = &mut system[coupled::HEADER..];
        r[..4].copy_from_slice(&[1., 2., 1., 1.]);
        r[7] = 1.;
        r[10] = 1.;
        r[13] = 1.;
        r[16] = 3.;
        r[19] = target;
        r[20] = -2.;
        Workspace {
            members: vec![0, 1],
            system,
            ..Workspace::default()
        }
    }

    #[test]
    fn excessive_drift_rejects_whole_group_and_pose_repair_caps_each_body() {
        let mut bodies = [0.; 2 * BODY];
        for b in bodies.chunks_exact_mut(BODY) {
            b[22] = 1.;
            b[29] = 1.;
        }
        let initial = bodies;
        let mut stats = [0.; 6];
        assert!(!correction(1.).solve(&mut bodies, 0.25, &mut stats).unwrap());
        assert_eq!(bodies, initial);
        assert!(correction(1.).solve(&mut bodies, 0., &mut stats).unwrap());
        for (i, angle) in [0.25_f64, -0.5].into_iter().enumerate() {
            let b = &bodies[i * BODY..];
            assert!((b[26] - (angle / 2.).sin()).abs() < 1e-14);
            assert_eq!(&b[30..36], &[0.; 6]);
        }
    }

    #[test]
    fn accepted_drift_preserves_total_angular_momentum() {
        let mut bodies = [0.; 2 * BODY];
        for b in bodies.chunks_exact_mut(BODY) {
            b[22] = 1.;
            b[29] = 1.;
        }
        assert!(correction(0.5)
            .solve(&mut bodies, 0.25, &mut [0.; 6])
            .unwrap());
        assert!((bodies[33] - 0.5).abs() < 1e-14);
        assert!((bodies[33] + bodies[BODY + 33] / 3.).abs() < 1e-14);
    }
}
