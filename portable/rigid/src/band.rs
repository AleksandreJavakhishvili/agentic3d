//! Banded partial pivoting with a dense border for shared body velocities.
//! Store column j of row i at band + j - i. Pivoting can double the upper band.
pub fn stride(band: usize) -> usize {
    3 * band + 1
}

fn local(a: &mut [f64], rhs: &mut [f64], b: usize, w: usize) -> bool {
    let n = rhs.len();
    let tail = stride(b);
    let pitch = tail + w;
    for i in 0..n {
        let below = b.min(n - 1 - i);
        let right = (2 * b).min(n - 1 - i);
        let r = i * pitch;
        let mut pivot = 0;
        let at = |d: usize| r + d * pitch + b - d;
        for d in 1..=below {
            if a[at(d)].abs() > a[at(pivot)].abs() {
                pivot = d;
            }
        }
        if a[at(pivot)].abs() <= 1e-13 || !a[at(pivot)].is_finite() {
            return false;
        }
        if pivot != 0 {
            for k in 0..=right {
                a.swap(r + b + k, at(pivot) + k);
            }
            for k in tail..pitch {
                a.swap(r + k, r + pivot * pitch + k);
            }
            rhs.swap(i, i + pivot);
        }
        for d in 1..=below {
            let ratio = a[at(d)] / a[r + b];
            if ratio == 0. {
                continue;
            }
            rhs[i + d] -= ratio * rhs[i];
            for k in tail..pitch {
                a[r + d * pitch + k] -= ratio * a[r + k];
            }
            for k in 1..=right {
                a[at(d) + k] -= ratio * a[r + b + k];
            }
        }
    }
    for i in (0..n).rev() {
        let r = i * pitch;
        let right = (2 * b).min(n - 1 - i);
        for d in 1..=right {
            rhs[i] -= a[r + b + d] * rhs[i + d];
        }
        for k in tail..pitch {
            for d in 1..=right {
                a[r + k] -= a[r + b + d] * a[r + d * pitch + k];
            }
            a[r + k] /= a[r + b];
        }
        rhs[i] /= a[r + b];
        if !rhs[i].is_finite() {
            return false;
        }
    }
    true
}

// Solve (A + U Vᵀ)x = rhs. U follows each row of A, changes holds V.
pub fn eliminate(
    a: &mut [f64],
    rhs: &mut [f64],
    b: usize,
    w: usize,
    changes: &[f64],
    direct: &[usize],
) -> bool {
    if w == 0 {
        return direct.is_empty() && local(a, rhs, b, 0);
    }
    let tail = stride(b);
    let pitch = tail + w;
    let size = w + direct.len();
    let center = size - 1;
    let row = stride(center);
    let mut reduced = vec![0.; size * row];
    let mut z = vec![0.; size];
    // Equations with only shared endpoints have no local velocity
    // response. Move their entire diagonal block into the border.
    for (slot, &i) in direct.iter().enumerate() {
        let r = w + slot;
        let offset = r * row + center - r;
        for k in 0..w {
            reduced[offset + k] = a[i * pitch + tail + k];
            reduced[k * row + center + r - k] = -changes[i * w + k];
        }
        for (other, &j) in direct.iter().enumerate() {
            if j.abs_diff(i) <= b {
                reduced[offset + w + other] = a[i * pitch + b + j - i];
            }
        }
        let eq = &mut reduced[r * row..(r + 1) * row];
        let scale = eq.iter().fold(0f64, |m, v| m.max(v.abs()));
        if scale == 0. || !scale.is_finite() {
            return false;
        }
        for v in eq {
            *v /= scale;
        }
        z[r] = rhs[i] / scale;
        a[i * pitch..(i + 1) * pitch].fill(0.);
        a[i * pitch + b] = 1.;
        rhs[i] = 0.;
    }
    if !local(a, rhs, b, w) {
        return false;
    }
    // Substitute local x = rhs - W z into the shared velocity equations.
    for i in 0..w {
        reduced[i * row + center] = 1.;
        for (j, &load) in rhs.iter().enumerate() {
            let v = changes[j * w + i];
            if v == 0. {
                continue;
            }
            z[i] += v * load;
            for k in 0..w {
                reduced[i * row + center + k - i] += v * a[j * pitch + tail + k];
            }
        }
    }
    if !local(&mut reduced, &mut z, center, 0) {
        return false;
    }
    for (j, x) in rhs.iter_mut().enumerate() {
        for k in 0..w {
            *x -= a[j * pitch + tail + k] * z[k];
        }
        if !x.is_finite() {
            return false;
        }
    }
    for (slot, &i) in direct.iter().enumerate() {
        rhs[i] = z[w + slot];
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pivot_fill() {
        for b in [1, 2, 5, 11, 23] {
            let n = 8 * b;
            let mut rhs = vec![0.; n];
            let mut a = vec![0.; n * stride(b)];
            let expected = |j: usize| ((j + 1) as f64).sin();
            for (i, x) in rhs.iter_mut().enumerate() {
                let pivot = if i % (2 * b) < b { i + b } else { i - b };
                for j in i.saturating_sub(b)..=(i + b).min(n - 1) {
                    let v = if j == pivot {
                        4.
                    } else {
                        ((i * 17 + j * 3) as f64).cos() / b as f64
                    };
                    a[i * stride(b) + b + j - i] = v;
                    *x += v * expected(j);
                }
            }
            assert!(eliminate(&mut a, &mut rhs, b, 0, &[], &[]));
            for (j, x) in rhs.iter().enumerate() {
                assert!((x - expected(j)).abs() < 1e-12);
            }
        }
    }
    #[test]
    fn border_pivots_and_singularity() {
        let n = 25;
        let mut rhs = vec![0.; n];
        let mut a = vec![0.; 10 * n];
        let v: Vec<_> = (0..6 * n)
            .map(|i| ((2 * (i / 6) + i % 6) as f64).sin() / 7.)
            .collect();
        for (i, x) in rhs.iter_mut().enumerate() {
            let j = if i < 2 { 1 - i } else { i };
            a[10 * i + 1 + j - i] = 2.;
            *x = 2. * (j as f64).cos();
            for k in 0..6 {
                let u = ((i + 3 * k) as f64).cos() / 9.;
                a[10 * i + 4 + k] = u;
                for m in 0..n {
                    *x += u * v[6 * m + k] * (m as f64).cos();
                }
            }
        }
        assert!(eliminate(&mut a, &mut rhs, 1, 6, &v, &[]));
        for (j, x) in rhs.iter().enumerate() {
            assert!((x - (j as f64).cos()).abs() < 1e-12);
        }
        assert!(!eliminate(&mut [1., -1.], &mut [2.], 0, 1, &[1.], &[]));
    }
}
