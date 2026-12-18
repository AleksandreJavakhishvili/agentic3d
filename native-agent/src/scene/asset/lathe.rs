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
    #[serde(default)]
    closed: bool,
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
        if self.closed {
            if p.len() < 3 || p.iter().any(|v| v[0] == 0.) {
                return Err("Closed lathe needs at least three vertices off the axis".into());
            }
        } else {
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
        }
        let p = crate::scene::extrude::outline(p).map_err(|message| {
            if !self.closed && self.profile.iter().all(|v| v[0] > 0.) {
                format!("{message}. Open lathe ends cap to the axis. For a hollow ring use closed:true without repeating the first point")
            } else {
                message
            }
        })?;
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
                let a = tangent(p[(i + p.len() - 1) % p.len()], p[i]);
                let b = tangent(p[i], p[(i + 1) % p.len()]);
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
                super::bridge(&mut indices, (previous, before), (start, after));
            }
            previous = start;
        }
        if self.closed {
            super::bridge(&mut indices, (previous, n), (0, n));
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
            closed: false,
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
    fn annulus_keeps_the_bore_and_wraps_both_seams() {
        let mut shape = Lathe {
            profile: vec![[1., -1.], [2., -1.], [2., 1.], [1., 1.]],
            segments: 16,
            closed: true,
        };
        let mesh = shape.geometry().unwrap();
        assert_eq!(mesh.positions.len(), 64);
        assert_eq!(mesh.indices.len(), 128 * 3);
        let mut edges = std::collections::HashSet::new();
        for t in mesh.indices.chunks_exact(3) {
            for i in 0..3 {
                assert!(edges.insert((t[i], t[(i + 1) % 3])));
            }
        }
        assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
        for (i, p) in mesh.positions.iter().enumerate() {
            let r = p[0].hypot(p[1]);
            assert!(r > 0.24);
            let n = mesh.normals[i];
            assert_eq!(p[0] * n[0] + p[1] * n[1] > 0., r > 0.4);
        }
        shape.profile.reverse();
        let reversed = shape.geometry().unwrap();
        assert_eq!(reversed.positions, mesh.positions);
        assert_eq!(reversed.normals, mesh.normals);
        shape.profile[0][0] = 0.;
        assert!(shape.geometry().is_err());
        shape.profile = vec![[1., 0.], [2., 1.]];
        assert!(shape.geometry().is_err());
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
                closed: false,
                segments: 8
            }
            .geometry()
            .is_err())
        }
    }
}
