// Shared deterministic runner. Time and inputs are integer ticks, independent of display FPS.
use crate::quad;
pub const STATE: usize = 40;
pub const HEADER: usize = 19;
const MAX_CONFIG: usize = HEADER + 6 * 64;

fn valid(c: &[f64]) -> bool {
    (HEADER..=MAX_CONFIG).contains(&c.len())
        && (c.len() - HEADER).is_multiple_of(6)
        && c.iter().all(|x| x.is_finite())
        && c[0] > 0.
        && c[1] > 0.
        && (c[10] == 0. || c[10] == 1.)
        && c[11] > 0.
        && c[14] > 0.
        && c[15] >= 0.
        && c[17] >= 1.
}

// Packet: config length, sample stride (0 = final only), config, segments [ticks, four axes].
// Output starts with peak height, peak speed, RMS height change and path length.
pub fn run(packet: &[f64]) -> Option<Vec<f64>> {
    let (&len, rest) = packet.split_first()?;
    let (&stride, rest) = rest.split_first()?;
    let n = len as usize;
    if n > rest.len() || len != n as f64 || stride != stride as usize as f64 {
        return None;
    }
    let (config, segments) = rest.split_at(n);
    if !valid(config) || segments.is_empty() || !segments.len().is_multiple_of(5) {
        return None;
    }
    let mut total = 0;
    for group in segments.chunks_exact(5) {
        let ticks = group[0] as usize;
        if ticks == 0
            || ticks > 72000
            || ticks as f64 != group[0]
            || group[1..].iter().any(|v| !(-1.0..=1.0).contains(v))
        {
            return None;
        }
        total += ticks;
        if total > 72000 {
            return None;
        }
    }
    let stride = stride as usize;
    let mut state = [0.; STATE];
    quad::reset(&mut state, config);
    let mut out = vec![state[2], 0., 0., 0.];
    if stride > 0 {
        if total / stride > 4096 {
            return None;
        }
        out.extend(state);
    }
    let mut tick = 0;
    for group in segments.chunks_exact(5) {
        for _ in 0..group[0] as usize {
            let previous = [state[0], state[1], state[2]];
            quad::step(&mut state, config, &group[1..]);
            tick += 1;
            out[0] = out[0].max(state[2]);
            out[1] = out[1].max(state[3..6].iter().map(|x| x * x).sum::<f64>().sqrt());
            out[2] += (state[2] - config[9]).powi(2);
            out[3] += (0..3)
                .map(|i| (state[i] - previous[i]).powi(2))
                .sum::<f64>()
                .sqrt();
            if tick == total || (stride > 0 && tick % stride == 0) {
                out.extend(state)
            }
        }
    }
    out[2] = (out[2] / total as f64).sqrt();
    out.iter().all(|x| x.is_finite()).then_some(out)
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    // Separate instance per live simulation. JS writes config followed by four controls.
    thread_local! {
    static INPUT:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};
    static OUTPUT:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};
    }
    #[no_mangle]
    pub extern "C" fn flight_buffer_v2(n: usize) -> usize {
        if !(HEADER..=361000).contains(&n) {
            return 0;
        }
        INPUT.with_borrow_mut(|v| {
            v.resize(n, 0.);
            v.as_mut_ptr() as usize
        })
    }
    #[no_mangle]
    pub extern "C" fn flight_run_v2() -> usize {
        INPUT.with_borrow(|input| {
            let Some(output) = run(input) else { return 0 };
            OUTPUT.with_borrow_mut(|o| {
                *o = output;
                o.as_ptr() as usize
            })
        })
    }
    #[no_mangle]
    pub extern "C" fn flight_tick_v2(reset: u32) -> usize {
        INPUT.with_borrow(|input| {
            let (config, control) = input.split_at(input.len() - 4);
            if !valid(config) {
                return 0;
            }
            OUTPUT.with_borrow_mut(|state| {
                if reset != 0 {
                    state.resize(STATE, 0.);
                    state.fill(0.);
                    quad::reset(state, config)
                } else if state.len() == STATE {
                    quad::step(state, config, control)
                } else {
                    return 0;
                }
                state.as_ptr() as usize
            })
        })
    }
}
