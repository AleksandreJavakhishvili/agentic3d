//! Earliest contact in a fixed-first world. Candidate order is observable
//! for simultaneous impacts, including ties with deferred mesh/rotation work.
use super::{cylinder, poly, sphere, Path};
use crate::{
    boxes, contacts, dot,
    geometry::{add, cross, local, multiply, norm2, normalized, rotate, scale, sub, vec3, Q, V},
    hypot, LIMIT, PAD, SCRATCH,
};

const STRIDE: usize = 21;
const CCD: u32 = 1;
const MESH: u32 = 2;
const ARC: u32 = 4;
const CYLINDER: u32 = 8;
const SLOP: f64 = 1e-8;

// center, orientation, half sizes, linear and quadratic travel, sphere radius,
// owner index, layer bits, flags, expanded bound (negative disables a body).
#[derive(Clone, Copy)]
struct Body<'a>(&'a [f64]);
impl Body<'_> {
    fn rotation(self) -> Q {
        self.0[3..7].try_into().unwrap()
    }
    fn half(self) -> V {
        vec3(&self.0[7..])
    }
    fn radius(self) -> f64 {
        self.0[16]
    }
    fn flags(self) -> u32 {
        self.0[19] as u32
    }
    fn bound(self) -> f64 {
        self.0[20]
    }
}
fn cylinder_time(path: Path, c: Body, b: Body, entry: bool) -> Result<Option<f64>, ()> {
    let [x, y, mut h] = c.half();
    let mut r = x.max(y);
    let q = c.rotation();
    let axis = rotate(q, [0., 0., 1.]);
    let local_path = || path.map(|v| local(q, v));
    let [bx, by, bh] = b.half();
    if b.flags() & CYLINDER != 0 {
        let other = rotate(b.rotation(), [0., 0., 1.]);
        let u = cross(axis, other);
        if !poly::pair::parallel(u) {
            let [i, j, k] = normalized(u);
            let [ax, ay, az] = axis;
            let [dx, dy, dz] = other;
            return Ok(poly::skew(
                path,
                &[i, j, k, ax, ay, az, r, h, dx, dy, dz, bx.max(by), bh],
                entry,
            ));
        }
        r += bx.max(by);
        h += bh;
    } else if b.radius() == 0. {
        let rotation = b.rotation();
        let n = local(rotation, axis);
        if let Some(i) = (0..3).find(|i| hypot(n[(i + 1) % 3], n[(i + 2) % 3]) <= 1e-13) {
            let permute = |v: V| [v[(i + 1) % 3], v[(i + 2) % 3], v[i]];
            let [w, d, z] = permute(b.half());
            return cylinder::advance(
                path.map(|v| permute(local(rotation, v))),
                entry,
                PAD,
                cylinder::aligned(&[r, h + z, 0., w, d]),
            );
        }
        if norm2(path.v) == 0. && norm2(path.a) == 0. {
            return Ok(None);
        }
        let [x, y, z, w] = q;
        let orientation = multiply([-x, -y, -z, w], rotation);
        let mut planes = [0.; 11];
        planes[..2].copy_from_slice(&[r, h]);
        for (i, size) in b.half().into_iter().enumerate() {
            let mut unit = [0.; 3];
            unit[i] = 1.;
            planes[2 + 3 * i..5 + 3 * i].copy_from_slice(&scale(rotate(orientation, unit), size));
        }
        return cylinder::advance(local_path(), entry, SLOP, cylinder::oblique(&planes));
    }
    let round = b.radius();
    cylinder::advance(
        local_path(),
        entry,
        if round > 0. { SLOP } else { PAD },
        cylinder::aligned(&[r, h, round, 0., 0.]),
    )
}

fn primitive(path: Path, x: Body, y: Body, entry: bool) -> Result<Option<f64>, ()> {
    // Reflection through the common center preserves clearance in either order.
    if x.flags() & CYLINDER != 0 {
        return cylinder_time(path, x, y, entry);
    }
    if y.flags() & CYLINDER != 0 {
        return cylinder_time(path, y, x, entry);
    }
    let r = x.radius() + y.radius();
    if r == 0. {
        return Ok(boxes::crossing(x.0, y.0, path, entry));
    }
    if x.radius() == 0. || y.radius() == 0. {
        let b = if x.radius() == 0. { x } else { y };
        let local = path.map(|v| local(b.rotation(), v));
        if !sphere::eligible(local, r, b.half(), entry) {
            return Ok(None);
        }
        return Ok(sphere::box_path(local, r, b.half(), 1.));
    }
    let end = add(add(path.p, path.v, 1.), path.a, 1.);
    if !entry && norm2(end) <= (r + SLOP).powi(2) {
        return Ok(None);
    }
    Ok(sphere::entry(path, r, 0., 1.))
}

// A translating pair can start in contact and return before the endpoint.
// Split at maximum separation along the initial support normal. The next
// sweep then starts in free space and can determine the actual return feature.
fn departure(path: Path, x: Body, y: Body) -> Result<Option<f64>, ()> {
    if norm2(path.a) == 0. || norm2(path.v) == 0. {
        return Ok(None);
    }
    let collider = |body: Body| {
        let mut row = [0.; 20];
        row[..10].copy_from_slice(&body.0[..10]);
        row[10] = if body.radius() > 0. {
            1.
        } else if body.flags() & CYLINDER != 0 {
            2.
        } else {
            0.
        };
        row[19] = body.radius();
        row
    };
    let mut patch = [0.; 52];
    let (mut left, right) = (collider(x), collider(y));
    if contacts::primitive(&left, &right, false, 0., &mut patch)? < 0 {
        return Ok(None);
    }
    let normal = &patch[..3];
    let speed = dot(&path.v, normal);
    let curvature = dot(&path.a, normal);
    if speed <= 0. || curvature >= 0. || speed + curvature > SLOP || patch[3].abs() > contacts::GAP
    {
        return Ok(None);
    }
    let peak = -0.5 * speed / curvature;
    if peak >= 1. || 0.5 * speed * peak <= contacts::GAP + patch[3].abs() {
        return Ok(None);
    }
    let tail = 1. - peak;
    let remaining = Path {
        p: add(path.p, add(path.v, path.a, peak), peak),
        v: scale(add(path.v, path.a, 2. * peak), tail),
        a: scale(path.a, tail * tail),
    };
    if primitive(remaining, x, y, true)?.is_some() {
        return Ok(Some(peak));
    }
    // Some sweeps deliberately leave exact endpoint hits to the discrete
    // manifold. Check it here too, including finite face boundaries.
    let end = add(vec3(&left), add(path.v, path.a, 1.), 1.);
    left[..3].copy_from_slice(&end);
    Ok((contacts::primitive(&left, &right, false, 0., &mut patch)? >= 0).then_some(peak))
}

struct Pass<'a> {
    rows: &'a [f64],
    excluded: &'a [f64],
    entry: bool,
    deferred: &'a mut [f64],
    count: usize,
    first: f64,
    key: f64,
}
impl Pass<'_> {
    fn body(&self, i: usize) -> Body<'_> {
        Body(&self.rows[i * STRIDE..(i + 1) * STRIDE])
    }
    // Return false when a dense scene needs another output page.
    fn check(&mut self, i: usize, j: usize) -> Result<bool, ()> {
        let (x, y) = (self.body(i), self.body(j));
        let flags = x.flags() | y.flags();
        if x.bound() < 0. || y.bound() < 0. || flags & CCD == 0 || x.0[17] == y.0[17] {
            return Ok(true);
        }
        let (a, b) = (x.0[18] as u32, y.0[18] as u32);
        if (a >> 16) & b == 0 || (b >> 16) & a == 0 {
            return Ok(true);
        }
        let p = sub(vec3(x.0), vec3(y.0));
        let d = norm2(p);
        if d > (x.bound() + y.bound() + SLOP).powi(2) {
            return Ok(true);
        }
        let n = (self.rows.len() / STRIDE) as f64;
        if !self.excluded.is_empty() {
            let id = x.0[17] * n + y.0[17];
            if self.excluded.binary_search_by(|k| k.total_cmp(&id)).is_ok() {
                return Ok(true);
            }
        }
        let touching = flags & MESH == 0 && d <= (x.radius() + y.radius() + SLOP).powi(2);
        if touching && (!self.entry || flags & ARC != 0) {
            return Ok(true);
        }
        let key = i as f64 * n + j as f64;
        if flags & (MESH | ARC) != 0 {
            if self.count == self.deferred.len() {
                return Ok(false);
            }
            self.deferred[self.count] = key;
            self.count += 1;
        } else {
            let relative = |at| sub(vec3(&x.0[at..]), vec3(&y.0[at..]));
            let path = Path {
                p,
                v: relative(10),
                a: relative(13),
            };
            let hit = if touching {
                None
            } else {
                primitive(path, x, y, self.entry)?
            };
            if let Some(t) = hit {
                if t < self.first {
                    self.key = key;
                    self.first = t
                }
            } else if self.entry {
                if let Some(t) = departure(path, x, y)? {
                    if t < self.first {
                        // -1 means no event. Encode a split without an impact witness.
                        self.key = -2. - key;
                        self.first = t;
                    }
                }
            }
        }
        Ok(true)
    }
    fn scan(&mut self, n: usize, fixed: usize, cursor: usize) -> Result<usize, ()> {
        if cursor == 0 && n >= 64 && n - fixed >= 16 {
            let complete = SCRATCH.with_borrow_mut(|s| -> Result<bool, ()> {
                if s.collect(self.rows, STRIDE, fixed) < 0 {
                    return Ok(false);
                }
                for &(i, j) in &s.pairs {
                    self.check(i as usize + fixed, j as usize)?;
                }
                Ok(true)
            })?;
            if complete {
                return Ok(0);
            }
        }
        // Small worlds and dense overflow keep the same fixed-first ordering.
        for i in fixed.max(cursor / n)..n {
            if self.body(i).bound() < 0. {
                continue;
            }
            let start = if i == cursor / n { cursor % n } else { 0 };
            for j in (start..fixed).chain((i + 1).max(start)..n) {
                if !self.check(i, j)? {
                    return Ok(i * n + j);
                }
            }
        }
        Ok(0)
    }
}

// fixed, total, entry policy, exclusion count, continuation, best time, best key
// | collider rows | sorted directed exclusions | deferred keys, 32 per mover.
pub fn run(packet: &mut [f64]) -> i32 {
    if packet.len() < 7 {
        return -1;
    }
    let (header, data) = packet.split_at_mut(7);
    if header[..5]
        .iter()
        .any(|x| !x.is_finite() || *x < 0. || x.fract() != 0.)
    {
        return -1;
    }
    let (fixed, n, links) = (header[0] as usize, header[1] as usize, header[3] as usize);
    if n > LIMIT
        || fixed >= n
        || header[2] > 1.
        || header[4] >= (n as f64).powi(2)
        || links > data.len()
        || data.len() - links != STRIDE * n + 32 * (n - fixed)
    {
        return -1;
    }
    let (rows, tail) = data.split_at_mut(STRIDE * n);
    let (excluded, deferred) = tail.split_at_mut(links);
    if !excluded.is_sorted()
        || rows.chunks_exact(STRIDE).any(|r| {
            !r.iter().all(|x| x.is_finite()) || r[7..10].iter().any(|h| *h < 0.) || r[16] < 0.
        })
    {
        return -1;
    }
    let mut pass = Pass {
        rows,
        excluded,
        entry: header[2] != 0.,
        deferred,
        count: 0,
        first: 1.,
        key: -1.,
    };
    let Ok(next) = pass.scan(n, fixed, header[4] as usize) else {
        return -2;
    };
    header[4] = next as f64;
    header[5] = pass.first;
    header[6] = pass.key;
    pass.count as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn world(fixed: usize, moving: usize, links: &[f64]) -> Vec<f64> {
        let n = fixed + moving;
        let mut p = vec![0.; 7 + n * STRIDE + links.len() + 32 * moving];
        p[..4].copy_from_slice(&[fixed as f64, n as f64, 0., links.len() as f64]);
        for (i, row) in p[7..7 + n * STRIDE].chunks_exact_mut(STRIDE).enumerate() {
            row[6] = 1.;
            row[7..10].fill(1.);
            row[16] = 1.;
            row[17] = i as f64;
            row[18] = 65537.;
            row[19] = if i >= fixed { 1. } else { 0. };
            row[20] = 10.;
        }
        p[7 + n * STRIDE..7 + n * STRIDE + links.len()].copy_from_slice(links);
        p
    }

    #[test]
    fn departure_requires_resolvable_clearance_and_a_return_to_the_finite_face() {
        let mut p = world(1, 1, &[]);
        p[2] = 1.;
        p[7 + 16] = 0.; // Fixed box.
        let at = 7 + STRIDE;
        p[at] = 2.;
        for (speed, side, curvature, key) in [
            (4., 0., -8., -4.),
            (4., 0., -4., -4.),
            (4., 0., -2., -1.),
            (4., 9., -8., -1.),
            (1e-5, 0., -8., -1.),
            (0., 0., -8., -1.),
        ] {
            p[at + 10] = speed;
            p[at + 11] = side;
            p[at + 13] = curvature;
            assert_eq!(run(&mut p), 0);
            assert_eq!(p[6], key);
        }
    }

    #[test]
    fn filters_before_selecting_stable_first_hit() {
        let mut p = world(6, 1, &[42.]);
        let moving = 7 + 6 * STRIDE;
        p[moving] = -4.;
        p[moving + 10] = 8.;
        p[7 + STRIDE + 17] = 6.; // same assembly
        p[7 + 2 * STRIDE + 18] = 131073.; // only one side agrees
        p[7 + 3 * STRIDE + 20] = -1.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[5..7], &[0.25, 46.]);
        p[moving + 10] = 4.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[6], -1.);
        p[2] = 1.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[5..7], &[0.5, 46.]);
        p[moving + 19] = 0.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[6], -1.);
    }

    #[test]
    fn dense_mixed_pages_resume_in_pair_order() {
        let (fixed, moving) = (65, 16);
        let n = fixed + moving;
        let mut p = world(fixed, moving, &[]);
        for i in 0..fixed {
            p[7 + i * STRIDE + 19] = MESH as f64
        }
        let mut pairs = vec![];
        for _ in 0..3 {
            let count = run(&mut p);
            assert!(count > 0);
            let out = 7 + n * STRIDE;
            pairs.extend_from_slice(&p[out..out + count as usize]);
            if p[4] == 0. {
                break;
            }
        }
        assert_eq!(p[4], 0.);
        let expected: Vec<_> = (fixed..n)
            .flat_map(|i| (0..fixed).map(move |j| (i * n + j) as f64))
            .collect();
        assert_eq!(pairs, expected);
    }

    #[test]
    fn sparse_rows_and_invalid_dimensions() {
        let mut p = world(48, 16, &[]);
        for i in 0..64 {
            p[7 + i * STRIDE] = (i * 100) as f64
        }
        p[7 + 63 * STRIDE] = 4.;
        p[7 + 63 * STRIDE + 10] = -8.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[5..7], &[0.25, 4032.]);
        assert_eq!(run(&mut p[..20]), -1);
        p[4] = 4096.;
        assert_eq!(run(&mut p), -1);
        p[4] = 0.;
        p[7] = f64::INFINITY;
        assert_eq!(run(&mut p), -1);
    }
}
