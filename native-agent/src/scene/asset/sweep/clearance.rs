use super::{add, cross, dot, length, sub, unit, Ring, Vector};

fn extent(r: &Ring, axis: Vector) -> f64 {
    dot(r.u, axis).hypot(dot(r.v, axis))
}

fn support(r: &Ring, axis: Vector, sign: f64) -> f64 {
    // A round cap extends the ellipse only on its outward side.
    extent(r, axis).hypot((sign * dot(r.tip, axis)).max(0.))
}

fn separated([a, b]: [&Ring; 2], d: Vector, [c, e]: [&Ring; 2], f: Vector) -> bool {
    let separates = |axis| {
        let low = |r: &Ring| dot(r.center, axis) - support(r, axis, -1.);
        let high = |r: &Ring| dot(r.center, axis) + support(r, axis, 1.);
        high(a).max(high(b)) < low(c).min(low(e)) || high(c).max(high(e)) < low(a).min(low(b))
    };
    if separates(d) || separates(f) || separates(cross(d, f)) {
        return true;
    }
    for x in [a, b] {
        for y in [c, e] {
            let delta = sub(x.center, y.center);
            if separates(delta)
                || separates(add(delta, d, -dot(delta, d)))
                || separates(add(delta, f, -dot(delta, f)))
            {
                return true;
            }
        }
    }
    false
}

pub(super) fn check(
    rings: &[Ring],
    directions: &[Vector],
    closed: bool,
    variable: bool,
) -> Result<(), String> {
    for (i, &d) in directions.iter().enumerate() {
        let (a, b) = (&rings[i], &rings[i + 1]);
        if length(sub(a.center, b.center)) <= extent(a, d) + extent(b, d) {
            return Err("Tube too wide for bend".into());
        }
        if variable {
            // A flared section can reach back through the neighboring miter.
            for (joint, other) in [(a, b), (b, a)] {
                let normal = unit(cross(joint.u, joint.v))
                    .ok_or("Section crosses neighboring joint plane")?;
                if dot(sub(other.center, joint.center), normal).abs() <= extent(other, normal) {
                    return Err("Section crosses neighboring joint plane".into());
                }
            }
        }
        for j in 0..i.saturating_sub(1) {
            if closed && j == 0 && i + 1 == directions.len() {
                continue;
            }
            if !separated([a, b], d, [&rings[j], &rings[j + 1]], directions[j]) {
                return Err("Tube spans overlap or lack clearance".into());
            }
        }
    }
    Ok(())
}
