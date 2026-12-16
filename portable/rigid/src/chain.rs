//! Two rigid links between independently animated endpoints. The rest
//! frame determines the long axis, endpoint assignment and axial twist.
use crate::geometry::{
    add, arc, frame_axes, inverse_frame, length, lerp, multiply, normalized, rotate, scale, sub,
    vec3, Q, V,
};
const HEADER: usize = 3 + 9 + 32;
const ROW: usize = 6 + 3 * 16;

struct Link {
    axis: V,
    rotation: Q,
    length: f64,
}
fn link(m: &[f64], delta: V) -> Option<Link> {
    let axes = frame_axes(m, true)?;
    let dims: [f64; 3] = std::array::from_fn(|k| length(vec3(&m[4 * k..])));
    let i = (0..3).max_by(|&i, &j| dims[i].total_cmp(&dims[j]))?;
    let axis = if crate::dot(&axes[i], &delta) < 0. {
        scale(axes[i], -1.)
    } else {
        axes[i]
    };
    let [x, y, z, w] = inverse_frame(axes);
    Some(Link {
        axis,
        rotation: [-x, -y, -z, w],
        length: dims[i],
    })
}

// XYZ Euler angles in degrees. At the singularity choose the free angle
// from the preceding sample. Away from it take the nearer equivalent triple.
fn angles(q: Q, prior: Option<V>) -> V {
    let [x, y, z] = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]].map(|v| rotate(q, v));
    let c = libm::hypot(z[1], z[2]);
    let pitch = libm::atan2(z[0], c).to_degrees();
    let raw = if c < 1e-10 {
        let last = prior.map_or(0., |p| p[2]);
        [
            libm::atan2(y[2], y[1]).to_degrees() - z[0].signum() * last,
            pitch,
            last,
        ]
    } else {
        [
            libm::atan2(-z[1], z[2]).to_degrees(),
            pitch,
            libm::atan2(-y[0], x[0]).to_degrees(),
        ]
    };
    let Some(prev) = prior else { return raw };
    let near =
        |v: V| -> V { std::array::from_fn(|i| v[i] + 360. * ((prev[i] - v[i]) / 360.).round()) };
    let a = near(raw);
    let b = near([raw[0] + 180., 180. - raw[1], raw[2] + 180.]);
    if length(sub(a, prev)) <= length(sub(b, prev)) {
        a
    } else {
        b
    }
}

// Header = world bend direction, rest root/joint/tip, two link matrices.
// Each row = world root/tip and three parent matrices. Write joint position,
// first position and rotation, second position and rotation at row start.
pub fn run(packet: &mut [f64]) -> i32 {
    if packet.len() < HEADER + ROW
        || (packet.len() - HEADER) % ROW != 0
        || packet.len() > HEADER + 1024 * ROW
        || !packet.iter().all(|v| v.is_finite())
    {
        return -1;
    }
    let (header, rows) = packet.split_at_mut(HEADER);
    let bend = normalized(vec3(header));
    if length(bend) == 0. {
        return -3;
    }
    let rest = [3, 6, 9].map(|i| vec3(&header[i..]));
    let mut links = Vec::with_capacity(2);
    for i in 0..2 {
        let Some(l) = link(&header[12 + 16 * i..], sub(rest[i + 1], rest[i])) else {
            return -1;
        };
        links.push(l);
    }
    let mut prev = [None; 2];
    for (index, row) in rows.chunks_exact_mut(ROW).enumerate() {
        header[0] = index as f64;
        let a = vec3(row);
        let b = vec3(&row[3..]);
        let mut ik = [0.; 14];
        ik[..6].copy_from_slice(&row[..6]);
        ik[6..9].copy_from_slice(&add(a, bend, links[0].length + links[1].length));
        ik[9] = links[0].length;
        ik[10] = links[1].length;
        let status = crate::ik::run(&mut ik);
        if status != 0 {
            return status;
        }
        let joint = vec3(&ik[11..]);
        let ends = [a, joint, b];
        let mut out = [0.; 15];
        for k in 0..3 {
            let parent = &row[6 + 16 * k..];
            let Some(frame) = frame_axes(parent, true) else {
                return -1;
            };
            let inv = inverse_frame(frame);
            let center = if k == 0 {
                joint
            } else {
                lerp(ends[k - 1], ends[k], 0.5)
            };
            let offset = if k == 0 { 0 } else { 3 + 6 * (k - 1) };
            out[offset..offset + 3].copy_from_slice(&rotate(inv, sub(center, vec3(&parent[12..]))));
            if k != 0 {
                let l = &links[k - 1];
                let axis = normalized(sub(ends[k], ends[k - 1]));
                let local = multiply(inv, multiply(arc(l.axis, axis), l.rotation));
                let euler = angles(local, prev[k - 1]);
                prev[k - 1] = Some(euler);
                out[offset + 3..offset + 6].copy_from_slice(&euler);
            }
        }
        if !out.iter().all(|n| n.is_finite()) {
            return -1;
        }
        row[..15].copy_from_slice(&out);
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::xyz_rotation;
    #[test]
    fn folds_and_identifies_the_unreachable_sample() {
        let identity = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        let mut p = vec![0., 1., 0., 0., 0., 0., 3., 0., 0., 7., 0., 0.];
        for length in [3., 4.] {
            let mut m = identity;
            m[0] = length;
            p.extend(m);
        }
        for distance in [5., 8.] {
            p.extend([0., 0., 0., distance, 0., 0.]);
            for _ in 0..3 {
                p.extend(identity);
            }
        }
        assert_eq!(run(&mut p), -2);
        assert_eq!(p[0], 1.);
        assert!(length(sub(vec3(&p[HEADER..]), [1.8, 2.4, 0.])) < 1e-12);
        assert_eq!(run(&mut p[..HEADER - 1]), -1);
    }

    #[test]
    fn rotation_survives_both_pitch_singularities() {
        for sign in [-1., 1.] {
            let mut prev = None;
            for i in 80..101 {
                let q = xyz_rotation([28., sign * i as f64, -34.]);
                let xyz = angles(q, prev);
                let back = xyz_rotation(xyz);
                for v in [[1., 0., 0.], [0., 0., 1.]] {
                    assert!(length(sub(rotate(q, v), rotate(back, v))) < 1e-10);
                }
                if let Some(old) = prev {
                    assert!(length(sub(xyz, old)) < 1.01);
                }
                prev = Some(xyz);
            }
        }
    }
}
