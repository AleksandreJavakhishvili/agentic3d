mod optics;

// ABI v1: one contiguous XYZ triangle soup per request and one byte per ray.
pub fn valid(length: usize, size: usize, ior: f64) -> bool {
    (9..=1_800_000).contains(&length)
        && length.is_multiple_of(9)
        && (1..=4096).contains(&size)
        && ior.is_finite()
        && ior >= 1.0
}

pub use optics::trace as analyze;

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;
    thread_local! {
        static INPUT: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
        static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    // Caller writes length doubles before tracing and copies results before reuse.
    #[no_mangle]
    pub extern "C" fn triangles_v1(length: usize) -> usize {
        if !super::valid(length, 1, 1.0) {
            return 0;
        }
        INPUT.with_borrow_mut(|values| {
            values.resize(length, 0.0);
            values.as_mut_ptr() as usize
        })
    }

    #[no_mangle]
    pub extern "C" fn trace_v1(size: usize, ior: f64) -> usize {
        let result = INPUT.with_borrow(|values| super::analyze(values, size, ior));
        match result {
            None => 0,
            Some(map) => OUTPUT.with_borrow_mut(|pixels| {
                *pixels = map;
                pixels.as_ptr() as usize
            }),
        }
    }
}

pub mod components;
pub mod dynamics;
pub mod flight;
mod quad;

pub mod contact;
pub mod environment;

pub mod cloth;
pub mod water;

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn surface_v1(
    kind: u32,
    n: usize,
    steps: usize,
    stride: usize,
    value: f64,
) -> usize {
    thread_local! {static FRAMES:std::cell::RefCell<Vec<f64>>=const{std::cell::RefCell::new(Vec::new())};}
    let data = match kind {
        0 => cloth::simulate(n, steps, stride, value),
        1 => water::simulate(n, steps, stride, value),
        _ => None,
    };
    let Some(data) = data else { return 0 };
    FRAMES.with_borrow_mut(|frames| {
        *frames = data;
        frames.as_ptr() as usize
    })
}
