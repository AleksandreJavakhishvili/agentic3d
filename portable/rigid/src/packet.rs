pub(crate) const LIMIT: usize = 65536;

#[cfg(target_arch = "wasm32")]
pub(crate) mod wasm {
    use super::LIMIT;
    use crate::grid_lod;
    use std::cell::RefCell;

    thread_local! {pub(crate) static PACKET:RefCell<Vec<f64>>=const {RefCell::new(Vec::new())};}
    #[no_mangle]
    pub extern "C" fn packet_v1(len: usize) -> usize {
        if len == 0 || len > 1 + 263 * LIMIT {
            return 0;
        }
        PACKET.with_borrow_mut(|p| {
            p.resize(len, 0.);
            p.as_ptr() as usize
        })
    }
    #[no_mangle]
    pub extern "C" fn screen_lod_v1() -> i32 {
        PACKET.with_borrow_mut(|p| grid_lod::screen(p))
    }
    #[no_mangle]
    pub extern "C" fn grid_lod_v1() -> i32 {
        PACKET.with_borrow_mut(|p| grid_lod::run(p))
    }
}
