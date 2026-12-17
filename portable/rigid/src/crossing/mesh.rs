//! Local mesh contact queries. Each geometry owns a resident packet shared
//! by nearest-sphere, primitive sweep and rotation candidate searches.
mod index;
pub(crate) mod patch;
use super::{poly, sphere, Path};
use crate::{
    dot,
    geometry::{add, cross, length, norm2, normalized, rotate, scale, sub, vec3, Q, V},
};
use index::Index;
const EPS: f64 = 1e-8;
const HEADER: usize = 36;

#[derive(Clone, Copy)]
struct Face([V; 3]);
impl Face {
    fn cross(self) -> V {
        let [a, b, c] = self.0;
        cross(sub(c, b), sub(a, b))
    }
    // Barycentric Voronoi regions (Ericson, Real-Time Collision Detection §5.1.5).
    fn closest(self, p: V) -> V {
        let [a, b, c] = self.0;
        let ab = sub(b, a);
        let ac = sub(c, a);
        let project = |v: V| (dot(&ab, &v), dot(&ac, &v));
        let (u, v) = project(sub(p, a));
        if u <= 0. && v <= 0. {
            return a;
        }
        let (s, t) = project(sub(p, b));
        if s >= 0. && t <= s {
            return b;
        }
        let wc = u * t - s * v;
        if wc <= 0. && u >= 0. && s <= 0. && u > s {
            return add(a, ab, u / (u - s));
        }
        let (x, y) = project(sub(p, c));
        if y >= 0. && x <= y {
            return c;
        }
        let wb = x * v - u * y;
        if wb <= 0. && v >= 0. && y <= 0. && v > y {
            return add(a, ac, v / (v - y));
        }
        let wa = s * y - x * t;
        if wa <= 0. && t >= s && x >= y && t - s + x - y > 0. {
            return add(b, sub(c, b), (t - s) / ((t - s) + (x - y)));
        }
        let inv = 1. / (wa + wb + wc);
        add(add(a, ab, wb * inv), ac, wc * inv)
    }
    fn sphere_time(self, path: Path, r: f64, first: &mut f64) {
        let mut candidate = |relative: Path| {
            let Some(t) = sphere::entry(relative, r, 0., *first) else {
                return;
            };
            if t <= 0. || t >= *first {
                return;
            }
            // A root on an extended edge or plane must lie on the finite face.
            let p = add(add(path.p, path.v, t), path.a, t * t);
            if norm2(sub(self.closest(p), p)) <= (r + EPS).powi(2) {
                *first = t
            }
        };
        let n = normalized(self.cross());
        let relative = |q| Path {
            p: sub(path.p, q),
            ..path
        };
        candidate(relative(self.0[0]).map(|v| scale(n, dot(&v, &n))));
        for i in 0..3 {
            let local = relative(self.0[i]);
            candidate(local);
            let e = normalized(sub(self.0[(i + 1) % 3], self.0[i]));
            let d = norm2(e);
            if d > 0. {
                candidate(local.map(|v| add(v, e, -dot(&e, &v) / d)))
            }
        }
    }
}

pub(crate) fn sphere_sweep(points: [V; 3], path: Path, r: f64, first: &mut f64) {
    Face(points).sphere_time(path, r, first);
}
pub(crate) fn sphere_gap(points: [V; 3], radius: f64) -> (f64, V) {
    let closest = Face(points).closest([0.; 3]);
    (length(closest) - radius, scale(normalized(closest), -1.))
}

pub(crate) fn sphere_cast(
    points: [V; 3],
    travel: V,
    radius: f64,
) -> Result<Option<(f64, V)>, &'static str> {
    let face = Face(points);
    let gap = length(face.closest([0.; 3])) - radius;
    if gap < -1e-9 {
        return Err("Walking sphere overlaps mesh");
    }
    let mut first = if gap <= 1e-10 { 0. } else { 1. + 1e-12 };
    face.sphere_time(
        Path {
            p: [0.; 3],
            v: travel,
            a: [0.; 3],
        },
        radius,
        &mut first,
    );
    if first > 1. {
        return Ok(None);
    }
    let p = scale(travel, first);
    Ok(Some((first, normalized(sub(p, face.closest(p))))))
}

// Header | positions | indices | candidate ids | face order and BVH bounds.
// Modes: 0 build, 1 nearby, 2 nearest sphere contact, 3 translating sweep,
// 4 polygon manifold (world pose at 9 and 24, up to four points at 6),
// 5 first entry including endpoint overlaps and support departures.
fn query(p: &mut [f64]) -> Option<usize> {
    if p.len() < HEADER {
        return None;
    }
    let (h, rest) = p.split_at_mut(HEADER);
    if !h[..5]
        .iter()
        .all(|&x| x >= 0. && x <= rest.len() as f64 && x.fract() == 0.)
    {
        return None;
    }
    let (len, n, rows, cols) = (h[1] as usize, h[2] as usize, h[3] as usize, h[4] as usize);
    if len % 3 != 0 || n == 0 || len + n * (if rows == 0 { 11 } else { 4 }) != rest.len() {
        return None;
    }
    if rows != 0
        && (rows < 2
            || cols < 2
            || rows > len / 3 / cols
            || rows * cols >= len / 3
            || 2 * (rows - 1) * (cols - 1) + 6 * (rows + cols - 2) != n)
    {
        return None;
    }
    let (positions, rest) = rest.split_at_mut(len);
    let (indices, rest) = rest.split_at_mut(3 * n);
    let (output, tree) = rest.split_at_mut(n);
    let index = Index {
        positions,
        indices,
        rows,
        cols,
    };
    if h[0] == 0. {
        h[5] = index.init(tree)? as f64;
        return Some(0);
    }
    if !matches!(h[0], 1. | 2. | 3. | 4. | 5.)
        || !h[5..31].iter().all(|x| x.is_finite())
        || h[5] < 1.
        || h[5] > n as f64
        || h[15] < 0.
        || h[16] < 0.
    {
        return None;
    }
    let path = Path {
        p: vec3(&h[6..]),
        v: vec3(&h[9..]),
        a: vec3(&h[12..]),
    };
    let r = h[16];
    let mut count = 0;
    let mut first = 1.;
    let mut depth = f64::NEG_INFINITY;
    let mut normal = [0.; 3];
    let mut endpoint = false;
    let end = add(add(path.p, path.v, 1.), path.a, 1.);
    let rotation: Q = h[17..21].try_into().ok()?;
    let local = Path {
        p: [0.; 3],
        v: vec3(&h[24..]),
        a: vec3(&h[27..]),
    };
    let mut patch = patch::Patch::default();
    let shape = poly::Solid::new(vec3(&h[21..]), h[30] != 0.);
    let entry = h[0] == 5.;
    if entry || h[0] == 2. {
        // A mesh may have several nearby faces. Test initial contact over
        // the whole local patch before accepting any new face crossing.
        let reach = if !entry {
            h[15]
        } else if r > 0. {
            r + EPS
        } else {
            length(vec3(&h[21..])) + EPS
        };
        index.visit(tree, h[5] as usize, path.p, reach, |_, face, closest| {
            if !entry || r > 0. {
                let d = sub(path.p, closest);
                let distance = length(d);
                if r - distance > depth {
                    depth = r - distance;
                    count = if distance > 1e-12 { 1 } else { 2 };
                    normal = if distance > 1e-12 {
                        scale(d, 1. / distance)
                    } else {
                        normalized(face.cross())
                    };
                }
            } else {
                let points = face.0.map(|q| rotate(rotation, sub(q, path.p)));
                patch.include(&shape, points, [0., 0., 0., 1.], [0.; 3]);
            }
            true
        })?;
        if !entry {
            if count > 0 {
                h[31] = depth;
                h[32..35].copy_from_slice(&normal)
            }
            return Some(count);
        }
        count = 0;
        let initial = if r > 0. {
            (depth >= -EPS).then_some((path, normal, depth))
        } else {
            patch.contact().map(|(n, d)| (local, n, d))
        };
        if let Some((motion, n, d)) = initial {
            // A peak only schedules another sweep. Leaving a finite edge
            // does not itself create a contact or apply an impulse.
            if let Some(peak) = motion.departure_peak(&n, d) {
                h[31] = peak;
                return Some(1);
            }
            return Some(0);
        }
    }
    let orientation: Q = h[9..13].try_into().ok()?;
    index.visit(tree, h[5] as usize, path.p, h[15], |id, face, closest| {
        if h[0] == 1. {
            output[count] = id as f64;
            count += 1;
        } else if h[0] == 4. {
            let points = face.0.map(|q| rotate(rotation, sub(q, path.p)));
            patch.include(&shape, points, orientation, vec3(&h[24..]));
        } else if r > 0. {
            let tolerance = (r + EPS).powi(2);
            if norm2(sub(closest, path.p)) <= tolerance
                || (!entry && norm2(sub(face.closest(end), end)) <= tolerance)
            {
                endpoint = true;
                return false;
            }
            face.sphere_time(path, r, &mut first)
        } else {
            let points = face.0.map(|q| rotate(rotation, sub(q, path.p)));
            if let Some(t) =
                poly::triangle_points(local, vec3(&h[21..]), points, h[30] != 0., entry)
            {
                first = first.min(t)
            }
        }
        true
    })?;
    if h[0] == 4. {
        return Some(patch.write(h));
    }
    if (entry || h[0] == 3.) && !endpoint && first < 1. {
        // A shared edge can yield a crossing on one face while a different
        // face already touches the primitive. Leave either endpoint to the
        // discrete solver. Only visit these small neighborhoods after a hit.
        if !entry && r == 0. {
            let reach = length(vec3(&h[21..])) + EPS;
            for center in [path.p, end] {
                index.visit(tree, h[5] as usize, center, reach, |_, face, _| {
                    let points = face.0.map(|q| rotate(rotation, sub(q, center)));
                    patch.include(&shape, points, [0., 0., 0., 1.], [0.; 3]);
                    !patch.has_contact()
                })?;
                if patch.has_contact() {
                    return Some(0);
                }
            }
        }
        h[31] = first;
        count = 1;
    }
    Some(count)
}
pub fn run(p: &mut [f64]) -> i32 {
    query(p).map_or(-1, |n| n as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sphere_crosses_finite_face_but_ignores_endpoint_and_plane_extension() {
        let mut packet = vec![0.; HEADER + 9 + 11];
        packet[1] = 9.;
        packet[2] = 1.;
        packet[HEADER..HEADER + 12]
            .copy_from_slice(&[0., 0., 0., 2., 0., 0., 0., 2., 0., 0., 1., 2.]);
        assert_eq!(run(&mut packet), 0);
        packet[0] = 3.;
        packet[6..12].copy_from_slice(&[0.5, 0.5, 2., 0., 0., -4.]);
        packet[15] = 5.;
        packet[16] = 0.5;
        assert_eq!(run(&mut packet), 1);
        assert!((packet[31] - 0.375).abs() < 1e-12);
        packet[11] = -1.5;
        assert_eq!(run(&mut packet), 0);
        packet[11] = -4.;
        packet[6] = 3.;
        assert_eq!(run(&mut packet), 0);
        packet[0] = 0.;
        packet[HEADER + 11] = 3.;
        assert_eq!(run(&mut packet), -1);
        assert_eq!(run(&mut packet[..HEADER - 1]), -1);
    }
}
