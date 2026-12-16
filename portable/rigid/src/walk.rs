//! Kinematic movement against a host-provided shape cast. The host owns
//! geometry and contact metadata. The controller owns movement decisions.
use crate::{
    dot,
    geometry::{add, length, norm2, normalized, scale, vec3, V},
};

#[derive(Clone, Copy)]
pub struct Hit {
    pub fraction: f64,
    pub normal: V,
    pub id: usize,
    pub triangle: Option<usize>,
}
pub struct Motion {
    pub position: V,
    pub vertical_speed: f64,
    pub stepped: bool,
    pub blocked: bool,
    pub grounded: bool,
    pub support: Option<usize>,
    pub(crate) normal: V,
    pub pushes: Vec<(usize, V)>,
    pub triangle: Option<usize>,
}
pub struct Command {
    pub dt: f64,
    pub gravity: f64,
    pub skin: f64,
    pub min_up: f64,
    pub speed: f64,
    pub step_height: f64,
    pub snap: f64,
    pub jump_speed: f64,
    pub ballistic: bool,
    pub axes: [f64; 2],
    pub jump: bool,
}
fn vertical(z: f64) -> V {
    [0., 0., z]
}

impl Command {
    pub(crate) fn horizontal_motion(&self, dt: f64) -> V {
        let d = [self.axes[0], self.axes[1], 0.];
        scale(d, self.speed * dt / length(d).max(1.))
    }
    pub fn advance<E>(
        &self,
        p: V,
        v: f64,
        cast: impl FnMut(V, V) -> Result<Option<Hit>, E>,
    ) -> Result<Motion, E> {
        self.advance_with_walls(p, v, self.horizontal_motion(self.dt), cast, |_, _, _| {})
    }
    pub(crate) fn advance_with_walls<E>(
        &self,
        mut p: V,
        mut v: f64,
        mut d: V,
        mut cast: impl FnMut(V, V) -> Result<Option<Hit>, E>,
        mut wall_hit: impl FnMut(usize, V, f64),
    ) -> Result<Motion, E> {
        let tolerance = 5. * self.skin;
        let walkable = |h: Hit| h.normal[2] >= self.min_up - 1e-7;
        let floor = cast(p, vertical(-tolerance))?;
        let grounded = floor.is_some_and(walkable) && v <= 0.;
        let jump = grounded && self.jump && self.jump_speed > 0.;
        if grounded {
            v = if jump { self.jump_speed } else { 0. };
        }
        let mut stepped = false;
        let mut blocked = false;
        for _ in 0..4 {
            if norm2(d) <= 1e-16 {
                break;
            }
            let Some(hit) = cast(p, d)? else {
                p = add(p, d, 1.);
                break;
            };
            p = add(p, d, hit.fraction);
            d = scale(d, 1. - hit.fraction);
            let [x, y, z] = hit.normal;
            if walkable(hit) {
                // Follow a ramp without changing commanded horizontal speed.
                d[2] = -(d[0] * x + d[1] * y) / z;
                continue;
            }
            if grounded && !jump && self.step_height > 0. && z.abs() < 1e-5 {
                let rise = vertical(self.step_height + tolerance);
                let high = add(p, rise, 1.);
                let across = [d[0], d[1], 0.];
                let landing = add(high, across, 1.);
                let down = vertical(-self.step_height - 2. * tolerance);
                if cast(p, rise)?.is_none() && cast(high, across)?.is_none() {
                    if let Some(top) = cast(landing, down)?.filter(|h| walkable(*h)) {
                        let target = add(landing, down, top.fraction);
                        if target[2] > p[2] + self.skin
                            && target[2] - p[2] <= self.step_height + self.skin
                        {
                            p = target;
                            stepped = true;
                            break;
                        }
                    }
                }
            }
            blocked = true;
            let wall = normalized([x, y, 0.]);
            let rejected = -dot(&d, &wall);
            wall_hit(hit.id, wall, rejected);
            d = add(d, wall, rejected);
            if norm2(wall) == 0. {
                break;
            }
        }
        let initial = v;
        let a = if grounded && !jump { 0. } else { self.gravity };
        v += a * self.dt;
        let mut dz = if self.ballistic {
            (initial + v) * 0.5 * self.dt
        } else {
            v * self.dt
        };
        let ascending = self.ballistic && initial > 0.;
        // Split at the apex to catch ceilings above both end poses.
        if ascending {
            let rise = if v < 0. {
                -initial * initial / (2. * a)
            } else {
                dz
            };
            if let Some(hit) = cast(p, vertical(rise))? {
                let h = rise * hit.fraction;
                let impact = (initial * initial + 2. * a * h).max(0.).sqrt();
                // Rationalized ascending root preserves small clearances.
                let remaining = (self.dt - 2. * h / (initial + impact)).max(0.);
                p[2] += h;
                blocked = true;
                v = a * remaining;
                dz = 0.5 * v * remaining;
            } else if v < 0. {
                p[2] += rise;
                dz = v * v / (2. * a);
            }
        }
        let snap = if grounded && !jump { self.snap } else { 0. };
        let travel = if dz > 0. {
            dz
        } else {
            dz.min(-tolerance - snap)
        };
        let hit = if ascending && dz > 0. {
            None
        } else {
            cast(p, vertical(travel))?
        };
        let mut support = hit.filter(|_| dz <= 0.);
        let mut landed = false;
        if let Some(floor) = support.filter(|h| walkable(*h)) {
            p[2] += travel * floor.fraction;
            v = 0.;
            landed = true;
        } else if dz != 0. {
            if let Some(h) = hit.filter(|h| (travel * h.fraction).abs() <= dz.abs()) {
                p[2] += travel * h.fraction;
                blocked = true;
                if dz < 0. && h.normal[2] > 0. {
                    let fall = vertical(dz - travel * h.fraction);
                    let slide = add(fall, h.normal, -dot(&fall, &h.normal) / norm2(h.normal));
                    let stop = cast(p, slide)?;
                    p = add(p, slide, stop.map_or(1., |s| s.fraction));
                    if let Some(s) = stop {
                        v = 0.;
                        if walkable(s) {
                            support = Some(s);
                            landed = true;
                        }
                    }
                } else {
                    v = 0.;
                }
            } else {
                p[2] += dz;
            }
        }
        Ok(Motion {
            position: p,
            vertical_speed: v,
            blocked,
            stepped,
            grounded: landed,
            support: support.map(|s| s.id),
            pushes: vec![],
            normal: support.map_or([0.; 3], |s| s.normal),
            triangle: support.and_then(|s| s.triangle),
        })
    }
}

// JS hosts answer each cast once. Replay the bounded arithmetic against the
// cached answers so no pointers, persistent handles or callbacks cross WASM.
// 1 floor + 4*(move,up,across,down) + ascent + descent + slide = 20 casts.
// Header 17, replies 20*4 (fraction or -1, normal), output 8.
pub(crate) fn run(p: &mut [f64]) -> i32 {
    if p.len() != 105
        || !p[..17].iter().all(|x| x.is_finite())
        || p[0] <= 0.
        || p[2] <= 0.
        || !(0. ..=20.).contains(&p[16])
        || p[16].fract() != 0.
    {
        return -1;
    }
    let command = Command {
        dt: p[0],
        gravity: p[1],
        skin: p[2],
        min_up: p[3],
        speed: p[4],
        step_height: p[5],
        snap: p[6],
        jump_speed: p[7],
        ballistic: p[8] != 0.,
        axes: [p[9], p[10]],
        jump: p[11] != 0.,
    };
    let count = p[16] as usize;
    let mut id = 0;
    let result = command.advance(vec3(&p[12..]), p[15], |origin, travel| {
        if id == count {
            if id >= 20 {
                return Err(-1);
            }
            p[97..100].copy_from_slice(&origin);
            p[100..103].copy_from_slice(&travel);
            return Err(1);
        }
        let offset = 17 + id * 4;
        let fraction = p[offset];
        let normal = vec3(&p[offset + 1..]);
        let hit = Hit {
            triangle: None,
            fraction,
            normal,
            id,
        };
        id += 1;
        if fraction == -1. {
            Ok(None)
        } else if (0. ..=1.).contains(&fraction) && (norm2(normal) - 1.).abs() < 1e-5 {
            Ok(Some(hit))
        } else {
            Err(-1)
        }
    });
    match result {
        Err(code) => code,
        Ok(m) if id == count => {
            p[97..100].copy_from_slice(&m.position);
            p[100..].copy_from_slice(&[
                m.vertical_speed,
                m.stepped as u8 as f64,
                m.blocked as u8 as f64,
                m.grounded as u8 as f64,
                m.support.map_or(-1., |s| s as f64),
            ]);
            0
        }
        _ => -1,
    }
}

/// Fraction of a linearly rising deck's interval left after first touch.
/// The ordinary walk already applied gravity. Recover the gap at the
/// beginning of the interval from the end pose and normal correction.
/// In normalized time u, gap = (rise - speed*dt)*u - gravity*dt²*u²/2.
pub(crate) fn lift_fraction(
    drop: f64,
    depth: f64,
    rise: f64,
    dt: f64,
    gravity: f64,
    speed: f64,
    skin: f64,
) -> Option<f64> {
    if rise <= 0. || speed > 0. || gravity >= 0. || dt <= 0. || drop <= 0. {
        return None;
    }
    let gap = drop + (rise - depth);
    let linear = rise - speed * dt;
    let acceleration = -gravity * dt * dt;
    if gap <= 5. * skin || gap > linear + 0.5 * acceleration {
        return None;
    }
    // Rationalize to avoid cancellation at high speeds or small clearances.
    let touch = 2. * gap / (linear + (linear * linear + 2. * acceleration * gap).sqrt());
    Some((1. - touch).clamp(0., 1.))
}

pub(crate) fn run_lift(p: &mut [f64]) -> i32 {
    if p.len() < 8 || !p[..7].iter().all(|v| v.is_finite()) || p[6] <= 0. {
        return -1;
    }
    let Some(f) = lift_fraction(p[0], p[1], p[2], p[3], p[4], p[5], p[6]) else {
        return 0;
    };
    p[7] = f;
    1
}

/// Only the normal correction counts as a push. A flat lift also carries
/// the rider sideways for the portion of the interval after touchdown.
pub(crate) struct Push {
    pub correction: V,
    pub carry: V,
    pub vertical: bool,
}

/// Project sampled penetration onto a walker's allowed escape direction.
/// Floors and ceilings preserve XY. Steep walls slide horizontally.
/// A round walker on a yawing gate follows the mid-arc normal.
pub(crate) fn turn_push(n: V, depth: f64, min_up: f64, yaw_step: f64) -> Option<Push> {
    if depth <= 1e-10 {
        return None;
    }
    let vertical = n[2] >= min_up - 1e-7 || n[2] <= -std::f64::consts::FRAC_1_SQRT_2;
    let axis = if vertical {
        [0., 0., n[2].signum()]
    } else {
        let (s, c) = libm::sincos(-0.5 * yaw_step);
        [n[0] * c - n[1] * s, n[0] * s + n[1] * c, 0.]
    };
    let across = dot(&axis, &n);
    if across <= 1e-12 {
        return None;
    }
    Some(Push {
        correction: scale(axis, depth / across),
        vertical,
        carry: [0.; 3],
    })
}

// Normal, penetration, cosine of maximum slope, signed yaw step -> correction.
pub(crate) fn run_turn(p: &mut [f64]) -> i32 {
    if p.len() < 9
        || !p[..6].iter().all(|v| v.is_finite())
        || !(0. ..=1.).contains(&p[4])
        || (norm2(vec3(p)) - 1.).abs() > 1e-6
    {
        return -1;
    }
    let Some(push) = turn_push(vec3(p), p[3], p[4], p[5]) else {
        return 0;
    };
    p[6..9].copy_from_slice(&push.correction);
    if push.vertical {
        2
    } else {
        1
    }
}

pub(crate) fn translation_push(relative: V, normal: V, fraction: f64, skin: f64) -> Option<Push> {
    let closing = -dot(&relative, &normal);
    if closing <= 1e-7 * length(relative) {
        return None;
    }
    let vertical = normal[2].abs() >= 1. - 1e-7;
    if !vertical && normal[2].abs() > 1e-6 {
        return None;
    }
    let axis = if vertical {
        [0., 0., normal[2].signum()]
    } else {
        normal
    };
    let approach = -dot(&relative, &axis);
    if approach <= 0. {
        return None;
    }
    // The shape cast used an inset probe. Recover first contact at the
    // original surface, clamping transport to the current interval.
    let depth = approach * (1. - fraction) + skin;
    let carry = if axis[2] == 1. {
        scale([relative[0], relative[1], 0.], -(depth / approach).min(1.))
    } else {
        [0.; 3]
    };
    Some(Push {
        correction: scale(axis, depth),
        carry,
        vertical,
    })
}

// walk_push_v1: relative travel xyz, unit normal xyz, cast fraction, skin.
// Output slots 8..14 hold correction and carry. 0 misses, 1 side, 2 vertical.
pub(crate) fn run_push(p: &mut [f64]) -> i32 {
    if p.len() < 14
        || !p[..8].iter().all(|v| v.is_finite())
        || !(0. ..=1.).contains(&p[6])
        || p[7] <= 0.
        || (norm2(vec3(&p[3..])) - 1.).abs() > 1e-6
    {
        return -1;
    }
    let Some(push) = translation_push(vec3(p), vec3(&p[3..]), p[6], p[7]) else {
        return 0;
    };
    p[8..11].copy_from_slice(&push.correction);
    p[11..14].copy_from_slice(&push.carry);
    if push.vertical {
        2
    } else {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turning_face_clears_depth_on_floor_wall_and_ceiling() {
        for (n, kind) in [
            ([0.6, 0., 0.8], 2),
            ([0.8, 0., 0.6], 1),
            ([0., 0.6, -0.8], 2),
        ] {
            let mut packet = [0.; 9];
            packet[..3].copy_from_slice(&n);
            packet[3] = 2.;
            packet[4] = 0.7;
            assert_eq!(run_turn(&mut packet), kind);
            let delta = vec3(&packet[6..]);
            assert!((dot(&n, &delta) - 2.).abs() < 1e-12);
            assert_eq!(delta[2] == 0., kind == 1);
        }
    }

    #[test]
    fn falling_lift_uses_relative_speed_and_gravity() {
        // Start with a 6 mm gap. In half a second the walker falls 2 mm
        // (2 mm/s initial speed, 8 mm/s² gravity) and the lift rises 4 mm.
        let mut p = [6., 8., 8., 1., -8., -2., 0.0001, 0.];
        assert_eq!(run_lift(&mut p), 1);
        assert_eq!(p[7], 0.5);
        p[0] = 14.1;
        assert_eq!(run_lift(&mut p), 0);
        p[0] = f64::NAN;
        assert_eq!(run_lift(&mut p), -1);
    }

    #[test]
    fn diagonal_push_packet_separates_lift_motion_and_carry() {
        let mut p = [0.; 14];
        p[..8].copy_from_slice(&[-8., 4., -16., 0., 0., 1., 0.5, 0.125]);
        assert_eq!(run_push(&mut p), 2);
        assert_eq!(&p[8..], &[0., 0., 8.125, 4.0625, -2.03125, 0.]);
        p[5] = -1.;
        assert_eq!(run_push(&mut p), 0);
        p[2] = 16.;
        assert_eq!(run_push(&mut p), 2);
        assert_eq!(&p[8..], &[0., 0., -8.125, 0., 0., 0.]);
        p[5] = 0.;
        assert_eq!(run_push(&mut p), -1);
        p[3] = 1.;
        assert_eq!(run_push(&mut p), 1);
        assert_eq!(&p[8..], &[4.125, 0., 0., 0., 0., 0.]);
        assert_eq!(run_push(&mut p[..13]), -1);
        p[6] = f64::NAN;
        assert_eq!(run_push(&mut p), -1);
    }

    fn jump(dt: f64) -> Command {
        Command {
            dt,
            gravity: -10.,
            skin: 1e-4,
            min_up: 0.7,
            speed: 3.,
            step_height: 1.,
            snap: 1.,
            jump_speed: 10.,
            ballistic: true,
            axes: [0., 0.],
            jump: true,
        }
    }

    #[test]
    fn ceiling_between_endpoints_and_residual_fall() {
        // At t=0.5 height is 3.75. The free endpoint at t=1.6
        // would only be 3.2, so a single displacement cast misses it.
        let motion = jump(1.6)
            .advance([0.; 3], 0., |p, d| -> Result<_, ()> {
                if d[2] < 0. && p[2] == 0. {
                    return Ok(Some(Hit {
                        triangle: None,
                        fraction: 0.,
                        normal: vertical(1.),
                        id: 0,
                    }));
                }
                Ok((d[2] >= 3.75).then_some(Hit {
                    triangle: None,
                    fraction: 3.75 / d[2],
                    normal: vertical(-1.),
                    id: 1,
                }))
            })
            .unwrap();
        assert!(motion.blocked && !motion.grounded);
        assert!((motion.position[2] - (3.75 - 5. * 1.1 * 1.1)).abs() < 1e-12);
        assert!((motion.vertical_speed + 11.).abs() < 1e-12);
    }

    #[test]
    fn free_flight_is_subdivision_invariant() {
        for n in [1, 2, 7, 60, 120] {
            let mut cmd = jump(1.75 / n as f64);
            cmd.axes = [1., 1.];
            let (mut p, mut v) = ([0.; 3], 10.);
            for _ in 0..n {
                let motion = cmd.advance(p, v, |_, _| Ok::<_, ()>(None)).unwrap();
                p = motion.position;
                v = motion.vertical_speed;
            }
            assert!((p[2] - (10. * 1.75 - 5. * 1.75 * 1.75)).abs() < 1e-12);
            assert!((p[0].hypot(p[1]) - 3. * 1.75).abs() < 1e-12);
        }
    }

    #[test]
    fn buffered_casts_keep_the_landing_id_and_reject_bad_normals() {
        let mut p = [0.; 105];
        p[..9].copy_from_slice(&[0.1, -10., 1e-4, 0.7, 3., 1., 1., 10., 1.]);
        assert_eq!(run(&mut p), 1);
        p[16] = 1.;
        assert_eq!(run(&mut p), -1);
        p[20] = 1.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[102], -1.0005);
        p[16] = 2.;
        p[24] = 1.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[103..], &[1., 1.]);
    }
}
