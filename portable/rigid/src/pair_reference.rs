//! Two isolated frictionless spheres in uniform gravity. Relative acceleration
//! vanishes, so the first intersection and both outgoing paths are analytic.
use crate::{
    dot,
    geometry::{add, cross, length, norm2, scale, sub, vec3, V},
};

fn impact(r: V, v: V, distance: f64) -> Result<Option<(f64, V)>, ()> {
    let gap = length(r) - distance;
    if gap < -1e-10 * distance {
        return Err(());
    }
    let closing = -dot(&r, &v);
    if closing <= 0. {
        return Ok(None);
    }
    // Cross product avoids subtracting large nearly equal squared speeds
    // when the spheres approach each other from very far apart.
    let disc = distance * distance * norm2(v) - norm2(cross(r, v));
    if !disc.is_finite() {
        return Err(());
    }
    if disc <= 0. {
        return Ok(None);
    }
    let t = (norm2(r) - distance * distance).max(0.) / (closing + disc.sqrt());
    let at = add(r, v, t);
    Ok(Some((t, scale(at, 1. / length(at)))))
}

// Same sample and error slots as rolling_reference_v1. Initial data at
// 10..14 is contact distance, restitution, own mass and peer mass.
// 23..29 holds the peer's original center and velocity.
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 45
        || !p[..14]
            .iter()
            .chain(&p[16..19])
            .chain(&p[23..29])
            .chain(&p[30..33])
            .all(|x| x.is_finite())
    {
        return -1;
    }
    let (t, d, e, m, other) = (p[0], p[10], p[11], p[12], p[13]);
    if t < 0.
        || d <= 0.
        || !(0. ..=1.).contains(&e)
        || m <= 0.
        || other <= 0.
        || !(m + other).is_finite()
    {
        return -1;
    }
    let (x, v, g) = (vec3(&p[1..]), vec3(&p[4..]), vec3(&p[7..]));
    let r = sub(x, vec3(&p[23..]));
    let relative = sub(v, vec3(&p[26..]));
    let mut center = add(add(x, v, t), g, 0.5 * t * t);
    let mut velocity = add(v, g, t);
    let Ok(hit) = impact(r, relative, d) else {
        return -1;
    };
    p[44] = -1.;
    if let Some((time, n)) = hit {
        p[44] = time;
        // Sample the outgoing velocity at the instant of impact.
        if t >= time {
            let change = -(1. + e) * dot(&relative, &n) * (other / (m + other));
            velocity = add(velocity, n, change);
            center = add(center, n, change * (t - time));
        }
    }
    p[19..22].copy_from_slice(&center);
    p[22] = length(sub(center, vec3(&p[16..])));
    p[36..39].copy_from_slice(&velocity);
    p[42] = length(sub(velocity, vec3(&p[30..])));
    if [p[22], p[42], p[44]].iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oblique_impact_and_miss() {
        let mut p = [0.; 45];
        p[0] = 2.;
        p[4] = 5.;
        p[9] = -2.;
        p[10..14].copy_from_slice(&[5., 1., 1., 3.]);
        p[23..26].copy_from_slice(&[8., 4., 0.]);
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[44], 1.);
        // n=(-3,-4,0)/5. Delta velocity is 4.5 n.
        assert!(length(sub(vec3(&p[36..]), [2.3, -3.6, -4.])) < 1e-12);
        assert!(length(sub(vec3(&p[19..]), [7.3, -3.6, -4.])) < 1e-12);
        for y in [5., 6.] {
            p[24] = y;
            assert_eq!(run(&mut p), 0);
            assert_eq!(p[44], -1.);
            assert_eq!(p[19], 10.);
        }
        p[23..26].fill(0.);
        assert_eq!(run(&mut p), -1);
    }
}
