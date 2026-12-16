//! Plate layout in local mm. Eight header values and eight per group,
//! followed by four summary values and one layer of interleaved XY pairs.
use std::f64::consts::{PI, TAU};

const MAX_HOLES: usize = 32;
const MAX_VERTICES: usize = 1024;

#[derive(Clone, Copy, Default)]
struct Bore {
    x: f64,
    y: f64,
    radius: f64,
}

fn count(n: f64) -> Result<usize, i32> {
    if n < 1. || n.fract() != 0. {
        Err(-1)
    } else if n > MAX_HOLES as f64 {
        Err(-2)
    } else {
        Ok(n as usize)
    }
}

fn expand(groups: &[f64], holes: &mut [Bore]) -> Result<usize, i32> {
    let mut used = 0;
    for group in groups.chunks_exact(8) {
        let &[kind, x, y, diameter, a, b, c, d] = group else {
            unreachable!()
        };
        let radius = diameter * 0.5;
        if !group.iter().all(|v| v.is_finite()) || radius <= 0. {
            return Err(-1);
        }
        let mut add = |x: f64, y: f64| {
            if !x.is_finite() || !y.is_finite() {
                return Err(-1);
            }
            *holes.get_mut(used).ok_or(-2)? = Bore { x, y, radius };
            used += 1;
            Ok(())
        };
        match kind {
            0. if [a, b, c, d] == [0.; 4] => add(x, y)?,
            1. if a >= 2. && b > 0. && d == 0. => {
                let n = count(a)?;
                let start = (c % 360.).to_radians();
                for i in 0..n {
                    let (sin, cos) = libm::sincos(start + TAU * i as f64 / n as f64);
                    add(x + b * 0.5 * cos, y + b * 0.5 * sin)?;
                }
            }
            2. => {
                let (cols, rows) = (count(a)?, count(b)?);
                if c <= 0. || d <= 0. {
                    return Err(-1);
                }
                for row in 0..rows {
                    for col in 0..cols {
                        add(
                            x + (col as f64 - (a - 1.) * 0.5) * c,
                            y + (row as f64 - (b - 1.) * 0.5) * d,
                        )?;
                    }
                }
            }
            _ => return Err(-1),
        }
    }
    Ok(used)
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some((header, data)) = packet.split_first_chunk_mut::<8>() else {
        return -1;
    };
    let [width, height, depth, bevel, web, segments, groups, round] = *header;
    if !header.iter().all(|v| v.is_finite())
        || width <= 0.
        || height <= 0.
        || web < 0.
        || !(8.0..=128.).contains(&segments)
        || segments % 4. != 0.
        || !matches!(round, 0. | 1.)
        || (round == 1. && width != height)
    {
        return -1;
    }
    if bevel < 0. || depth <= 2. * bevel {
        return -4;
    }
    let groups = match count(groups) {
        Ok(n) => n,
        Err(code) => return code,
    };
    let Some((input, out)) = data.split_at_mut_checked(8 * groups) else {
        return -1;
    };
    let mut storage = [Bore::default(); MAX_HOLES];
    let holes = match expand(input, &mut storage) {
        Ok(n) => &storage[..n],
        Err(code) => return code,
    };
    let n = segments as usize;
    let outer = if round == 1. { n } else { 4 };
    let vertices = outer + n * holes.len();
    if vertices > MAX_VERTICES {
        return -2;
    }
    if out.len() < 4 + 2 * vertices {
        return -1;
    }

    // Offsetting a regular polygon by bevel moves its corners farther
    // than its edges. Bound each cap opening by the expanded circumcircle.
    let (w, h) = (width * 0.5, height * 0.5);
    let cosine = libm::cos(PI / segments);
    let growth = bevel / cosine;
    let mut gap = f64::INFINITY;
    let mut limiting = (0, -1.);
    for (i, hole) in holes.iter().enumerate() {
        let edge = if round == 1. {
            w * cosine - libm::hypot(hole.x, hole.y)
        } else {
            (w - hole.x.abs()).min(h - hole.y.abs())
        };
        let radius = hole.radius + growth;
        let boundary = edge - bevel - radius;
        if boundary < gap {
            gap = boundary;
            limiting = (i, -1.);
        }
        for (j, other) in holes.iter().enumerate().skip(i + 1) {
            let distance = libm::hypot(hole.x - other.x, hole.y - other.y);
            let between = distance - (radius + (other.radius + growth));
            if between < gap {
                gap = between;
                limiting = (i, j as f64);
            }
        }
    }
    if !gap.is_finite() {
        return -1;
    }
    out[..4].copy_from_slice(&[holes.len() as f64, gap, limiting.0 as f64, limiting.1]);
    if gap <= 0. || gap < web {
        return -3;
    }

    let (rim, bores) = out[4..].split_at_mut(2 * outer);
    if round == 0. {
        rim.copy_from_slice(&[-w, -h, w, -h, w, h, -w, h]);
    }
    // Share the same angular samples across all loops.
    for k in 0..n {
        let (sin, cos) = libm::sincos(TAU * k as f64 / segments);
        let offset = 2 * k;
        if round == 1. {
            rim[offset..offset + 2].copy_from_slice(&[w * cos, w * sin]);
        }
        for (hole, ring) in holes.iter().zip(bores.chunks_exact_mut(2 * n)) {
            ring[offset..offset + 2]
                .copy_from_slice(&[hole.x + hole.radius * cos, hole.y + hole.radius * sin]);
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    const SINGLE: [f64; 8] = [0., 0., 0., 4., 0., 0., 0., 0.];

    fn packet(groups: &[[f64; 8]]) -> Vec<f64> {
        let mut p = vec![100., 80., 6., 0., 0., 8., groups.len() as f64, 0.];
        for group in groups {
            p.extend(group);
        }
        p.resize(p.len() + 4 + 2 * MAX_VERTICES, 0.);
        p
    }

    #[test]
    fn mixed_patterns_preserve_input_and_loop_order() {
        let mut p = packet(&[
            SINGLE,
            [1., 0., 0., 4., 4., 20., 90., 0.],
            [2., 30., 0., 4., 2., 2., 8., 10.],
        ]);
        let input = p[..32].to_vec();
        p.truncate(32 + 4 + 2 * (4 + 9 * 8));
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[..32], input);
        assert_eq!(p[32..36], [9., 4., 5., 6.]);
        assert_eq!(p[36..44], [-50., -40., 50., -40., 50., 40., -50., 40.]);
        let centers = [
            (0., 0.),
            (0., 10.),
            (-10., 0.),
            (0., -10.),
            (10., 0.),
            (26., -5.),
            (34., -5.),
            (26., 5.),
            (34., 5.),
        ];
        for (ring, (x, y)) in p[44..].chunks_exact(16).zip(centers) {
            assert!((ring[0] - x - 2.).abs() < 1e-12 && (ring[1] - y).abs() < 1e-12);
            assert!(ring[2] < ring[0] && ring[3] > ring[1]);
        }
    }

    #[test]
    fn disk_uses_apothem_and_both_bevel_offsets() {
        let mut p = packet(&[SINGLE]);
        p[1] = 100.;
        p[3] = 1.;
        p[7] = 1.;
        p[9] = 40.;
        let cos = libm::cos(PI / 8.);
        let gap = 50. * cos - 40. - 1. - (2. + 1. / cos);
        p[4] = gap + 0.01;
        assert_eq!(run(&mut p), -3);
        assert_eq!(p[16..20], [1., gap, 0., -1.]);
        p[4] = gap;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[20..22], [50., 0.]);
        assert_eq!(p[36..38], [42., 0.]);
    }

    #[test]
    fn reports_worst_pair_even_after_boundary_failure() {
        let mut p = packet(&[SINGLE, SINGLE, SINGLE]);
        p[9] = 49.;
        p[25] = 1.;
        p[3] = 1.;
        assert_eq!(run(&mut p), -3);
        assert_eq!(
            p[32..36],
            [3., 1. - 2. * (2. + 1. / libm::cos(PI / 8.)), 1., 2.]
        );
        p[3] = 0.;
        p[9] = 48.;
        p[25] = 10.;
        assert_eq!(run(&mut p), -3);
        assert_eq!(p[32..36], [3., 0., 0., -1.]);
    }

    #[test]
    fn limits_apply_to_expanded_layer() {
        let mut p = packet(&[[2., 0., 0., 1., 8., 4., 5., 5.]]);
        assert_eq!(run(&mut p), 0);
        p[12] = 9.;
        assert_eq!(run(&mut p), -2);
        p[12] = 8.;
        p[5] = 32.;
        assert_eq!(run(&mut p), -2);
        p[1] = 100.;
        p[7] = 1.;
        p[12] = 31.;
        p[13] = 1.;
        p[14] = 2.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[16], 31.);
        assert_ne!(*p.last().unwrap(), 0.);
    }

    #[test]
    fn rejects_invalid_packets_and_collapsed_depth() {
        for (index, value) in [
            (0, 0.),
            (4, -1.),
            (5, 10.),
            (5, 132.),
            (6, 0.),
            (6, 1.5),
            (7, 1.),
            (7, 2.),
            (8, 3.),
            (9, f64::NAN),
            (11, 0.),
            (15, 1.),
        ] {
            let mut p = packet(&[SINGLE]);
            p[index] = value;
            assert_eq!(run(&mut p), -1);
        }
        let mut p = packet(&[SINGLE]);
        for len in [0, 7, 15, 43] {
            assert_eq!(run(&mut p[..len]), -1);
        }
        p[3] = 3.;
        assert_eq!(run(&mut p), -4);
    }
}
