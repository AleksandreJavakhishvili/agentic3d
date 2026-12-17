//! Revolve a simple radius/height outline about Z with one vertex per pole.
use super::{Asset, Geometry};
use serde::Deserialize;
use std::f64::consts::TAU;

pub(in crate::scene) fn segments() -> u32 {
    96
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::scene) struct Lathe {
    profile: Vec<[f64; 2]>,
    #[serde(default = "segments")]
    segments: u32,
}

fn tangent(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    let x = b[0] - a[0];
    let y = b[1] - a[1];
    let scale = (x * x + y * y).sqrt().recip();
    [x * scale, y * scale]
}

impl Lathe {
    pub(in crate::scene) fn geometry(&self) -> Result<Geometry, String> {
        let n = self.segments;
        let mut p = self.profile.clone();
        if !(8..=256).contains(&n)
            || !(2..=128).contains(&p.len())
            || p.iter()
                .any(|&[r, z]| !(0.0..=10000.).contains(&r) || z.abs() > 10000.)
        {
            return Err("Invalid lathe profile or segment count".into());
        }
        if p[1..p.len() - 1].iter().any(|v| v[0] == 0.) {
            return Err("Only profile ends can touch the axis".into());
        }
        if p[0][0] > 0. {
            p.insert(0, [0., p[0][1]])
        }
        let last = *p.last().unwrap();
        if last[0] > 0. {
            p.push([0., last[1]])
        }
        let p = crate::scene::extrude::outline(p)?;
        let mut positions = Vec::new();
        let mut normals = Vec::new();
        let mut indices = Vec::new();
        let mut previous = 0;
        for (i, &[r, z]) in p.iter().enumerate() {
            let start = (positions.len() / 3) as u32;
            if r == 0. {
                positions.extend([0., 0., z]);
                normals.extend([0., 0., if i == 0 { -1. } else { 1. }]);
            } else {
                let a = tangent(p[i - 1], p[i]);
                let b = tangent(p[i], p[i + 1]);
                let [dr, dz] = tangent([0.; 2], [a[0] + b[0], a[1] + b[1]]);
                for j in 0..n {
                    let (y, x) = (TAU * f64::from(j) / f64::from(n)).sin_cos();
                    positions.extend([r * x, r * y, z]);
                    normals.extend([dz * x, dz * y, -dr]);
                }
            }
            if i > 0 {
                let before = start - previous;
                let after = if r == 0. { 1 } else { n };
                for j in 0..n {
                    let k = (j + 1) % n;
                    if before > 1 {
                        indices.extend([previous + j, previous + k, start + k % after]);
                    }
                    if after > 1 {
                        indices.extend([previous + j % before, start + k, start + j]);
                    }
                }
            }
            previous = start;
        }
        Asset {
            positions,
            indices,
            normals: Some(normals),
            reference: None,
        }
        .geometry()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn closed_shared_seam_and_consistent_winding() {
        let mut shape = Lathe {
            profile: vec![[2., 0.], [1., 3.]],
            segments: 13,
        };
        let mesh = shape.geometry().unwrap();
        assert_eq!(mesh.positions.len(), 28);
        assert_eq!(mesh.indices.len(), 52 * 3);
        let mut edges = std::collections::HashSet::new();
        for t in mesh.indices.chunks_exact(3) {
            for i in 0..3 {
                assert!(edges.insert((t[i], t[(i + 1) % 3])));
            }
        }
        assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
        shape.profile.reverse();
        let reversed = shape.geometry().unwrap();
        assert_eq!(reversed.positions, mesh.positions);
        assert_eq!(reversed.indices, mesh.indices);
        assert_eq!(reversed.normals, mesh.normals);
    }
    #[test]
    fn reject_bad_profiles() {
        for profile in [
            vec![],
            vec![[0., 1.], [0., 2.]],
            vec![[1., 2.], [0., 1.], [3., 4.]],
            vec![[1., 0.], [3., 2.], [1., 2.], [3., 0.]],
            vec![[-1., 2.], [2., 3.]],
        ] {
            assert!(Lathe {
                profile,
                segments: 8
            }
            .geometry()
            .is_err())
        }
    }
}
