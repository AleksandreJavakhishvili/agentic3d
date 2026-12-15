//! Batched two-link contacts. A correction to the root link must reach the
//! tip before testing the second link. Emit both pre-correction witnesses
//! in strand order so the host can resolve the corresponding impulses.
use super::{add, dot, scale, sub, vec3, Solid, V};
use crate::geometry::{cross, lerp};

fn length(v: V) -> f64 {
    dot(&v, &v).sqrt()
}
fn resized(v: V, size: f64) -> V {
    let d = length(v);
    if d == 0. {
        v
    } else {
        scale(scale(v, 1. / d), size)
    }
}
fn tangent_point(arm: V, n: V, target: f64, len: f64) -> V {
    let mut t = add(arm, n, -dot(&arm, &n));
    if dot(&t, &t) < 1e-22 {
        let direction = if n[0].abs() < 0.8 {
            [1., 0., 0.]
        } else {
            [0., 1., 0.]
        };
        t = cross(direction, n);
    }
    add(
        resized(t, (len * len - target * target).max(0.).sqrt()),
        n,
        target,
    )
}

// Project onto the fixed-length sphere, respecting the contact plane
// and the minimum rise along the root normal whenever both are feasible.
fn lift(origin: V, end: V, n: V, axis: V, height: f64, len: f64, min_rise: f64) -> V {
    let mut arm = sub(end, origin);
    let rise = min_rise * len;
    if dot(&arm, &n) >= height && dot(&arm, &axis) >= rise {
        return end;
    }
    if dot(&arm, &axis) < rise {
        arm = tangent_point(arm, axis, rise, len)
    }
    if dot(&arm, &n) < height {
        let h = len.min(height);
        arm = tangent_point(arm, n, h, len);
        if dot(&arm, &axis) < rise {
            let c = dot(&n, &axis);
            let mut tangent = cross(n, axis);
            let s = length(tangent);
            if s > 1e-10 {
                tangent = scale(tangent, 1. / s);
                let planar = len * len - rise * rise;
                let x = planar.max(0.).sqrt().min((h - c * rise) / s);
                let sign = if dot(&arm, &tangent) < 0. { -1. } else { 1. };
                let y = sign * (planar - x * x).max(0.).sqrt();
                arm = add(add(scale(axis, rise), tangent, y), cross(axis, tangent), x);
            }
        }
    }
    add(origin, arm, 1.)
}
struct Links {
    root: V,
    axis: V,
    mid: V,
    tip: V,
    lower: f64,
    upper: f64,
}
impl Links {
    fn project(&mut self, n: V, plane: f64, radius: f64, rise: f64) {
        let c = dot(&n, &self.axis);
        let reach = if c >= rise {
            1.
        } else {
            c * rise + ((1. - c * c) * (1. - rise * rise)).max(0.).sqrt()
        };
        let height = plane + radius.max(-reach * self.upper) - dot(&n, &self.root);
        self.mid = lift(self.root, self.mid, n, self.axis, height, self.lower, rise);
        let tip = add(resized(sub(self.tip, self.mid), self.upper), self.mid, 1.);
        self.tip = lift(
            self.mid,
            tip,
            n,
            self.axis,
            plane - dot(&n, &self.mid),
            self.upper,
            rise,
        );
    }
}

// Header: solid(11), count, root radius, joint radius, minimum rise,
// tolerance, mode, bounding radius, stride, root/axis/joint/tip offsets,
// optional sweep normal and plane. Input rows are copied directly from
// the layer. Each output side stores depth, t, normal and point.
const HEADER: usize = 27;
const OUTPUT: usize = 16;
fn solve(p: &mut [f64]) -> Option<i32> {
    let (h, rows) = p.split_at_mut_checked(HEADER)?;
    if !h.iter().all(|x| x.is_finite())
        || h[11..14].iter().any(|x| *x < 0.)
        || !(0.0..=1.).contains(&h[14])
        || h[15] < 0.
        || h[17] < 0.
        || !matches!(h[16], -2. | -1. | 0. | 1.)
        || !(2.0..=256.).contains(&h[18])
        || h[11].fract() != 0.
        || h[18..23].iter().any(|v| v.fract() != 0.)
    {
        return None;
    }
    let (count, stride) = (h[11] as usize, h[18] as usize);
    let capacity = rows.len() / (stride + OUTPUT);
    if count > capacity
        || capacity * (stride + OUTPUT) != rows.len()
        || h[19..23].iter().any(|v| *v < 0. || *v + 3. > h[18])
    {
        return None;
    }
    let (base, axis, joint, tip) = (
        h[19] as usize,
        h[20] as usize,
        h[21] as usize,
        h[22] as usize,
    );
    let (root_radius, radius, rise, tol, mode) = (h[12], h[13], h[14], h[15], h[16]);
    let solid = Solid::parse(h)?;
    let (input, output) = rows.split_at_mut(capacity * stride);
    let mut hits = 0;
    for (row, out) in input
        .chunks_exact_mut(stride)
        .zip(output.chunks_exact_mut(OUTPUT))
        .take(count)
    {
        if !row.iter().all(|x| x.is_finite()) || row[0] < 0. || row[1] < 0. {
            return None;
        }
        out[0] = 0.;
        out[8] = 0.;
        let mut links = Links {
            root: vec3(&row[base..]),
            axis: vec3(&row[axis..]),
            mid: vec3(&row[joint..]),
            tip: vec3(&row[tip..]),
            lower: row[0],
            upper: row[1],
        };
        if mode == -2. {
            links.project(vec3(&h[23..]), h[26], radius, rise);
        } else {
            let reach = root_radius + links.lower.max(links.upper);
            let delta = sub(links.mid, solid.center);
            if dot(&delta, &delta) > (h[17] + reach) * (h[17] + reach)
                || solid.contact(links.mid, reach, tol).is_none()
            {
                continue;
            }
            for (side, result) in out.chunks_exact_mut(8).enumerate() {
                let (end, tip_radius) = if side == 0 {
                    (links.root, root_radius)
                } else {
                    (links.tip, 0.)
                };
                let (hit, t, _) = solid.link(links.mid, end, radius, tip_radius, 36)?;
                if !hit.depth.is_finite() {
                    return None;
                }
                if hit.depth <= tol {
                    continue;
                }
                result[0] = hit.depth;
                result[1] = t;
                hits += 1;
                if mode == -1. {
                    continue;
                }
                let mut n = hit.normal;
                let point = add(
                    lerp(links.mid, end, t),
                    n,
                    -radius * (1. - t) - tip_radius * t,
                );
                result[2..5].copy_from_slice(&n);
                result[5..8].copy_from_slice(&point);
                let mut plane = dot(&n, &point) + hit.depth;
                // Use the pin plane on retries when the nearest exit
                // would push a pinned root through the obstacle.
                if mode > 0. || (side == 0 && dot(&n, &links.root) < plane + root_radius) {
                    let pin = solid.contact(links.root, 0., f64::INFINITY)?;
                    if pin.depth < 0. {
                        n = pin.normal;
                        plane = dot(&n, &links.root) + pin.depth;
                    }
                }
                links.project(n, plane, radius, rise);
            }
        }
        if !links.mid.iter().chain(&links.tip).all(|x| x.is_finite()) {
            return None;
        }
        row[joint..joint + 3].copy_from_slice(&links.mid);
        row[tip..tip + 3].copy_from_slice(&links.tip);
    }
    Some(hits)
}
pub fn run(p: &mut [f64]) -> i32 {
    solve(p).unwrap_or(-1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_preserves_lengths_and_minimum_rise() {
        let mut links = Links {
            root: [0.; 3],
            axis: [0., 0., 1.],
            mid: [0., 0., 5.],
            tip: [0., 0., 10.],
            lower: 5.,
            upper: 5.,
        };
        links.project([0., 0., -1.], -4., 0.2, 0.12);
        assert!((length(links.mid) - 5.).abs() < 1e-12);
        assert!((length(sub(links.tip, links.mid)) - 5.).abs() < 1e-12);
        assert!(links.mid[2] >= 0.6 && links.tip[2] - links.mid[2] >= 0.6 - 1e-12);
        assert!(links.tip[2] <= 4. + 1e-12);
    }

    #[test]
    fn reject_bad_rows_without_indexing_past_batch() {
        let mut packet = [0.; HEADER + 26 + OUTPUT];
        packet[11] = 1.;
        packet[18..23].copy_from_slice(&[26., 2., 5., 14., 20.]);
        assert_eq!(run(&mut packet[..26]), -1);
        assert_eq!(run(&mut packet[..HEADER]), -1);
        for index in [-1., 0.5, 24., f64::INFINITY] {
            packet[22] = index;
            assert_eq!(run(&mut packet), -1);
        }
    }
}
