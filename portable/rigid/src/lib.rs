//! Shared simulation and geometry kernels for Rust, Node and WebAssembly.
// Library consumers link a subset of the kernels without any host bindings.
#![cfg_attr(
    all(not(feature = "node"), not(target_arch = "wasm32")),
    allow(dead_code)
)]
pub mod controller;
pub mod game;
pub mod walk;
pub mod world;
use std::cell::RefCell;
mod packet;
use geometry::dot;
use packet::LIMIT;
/// A finite integer in the inclusive range 0..=max.
fn packet_index(x: f64, max: usize) -> Option<usize> {
    (x >= 0. && x <= max as f64 && x.fract() == 0.).then_some(x as usize)
}

const PAD: f64 = 2e-8;
#[derive(Default)]
struct Sweep {
    entries: Vec<(f64, f64, usize)>,
    pairs: Vec<(u32, u32)>,
}
impl Sweep {
    // Both compact bounds and world rows put the center first and reach last.
    fn collect(&mut self, data: &[f64], stride: usize, fixed: usize) -> i32 {
        let n = data.len() / stride;
        self.entries.clear();
        self.pairs.clear();
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for row in data.chunks_exact(stride) {
            if row[stride - 1] < 0. {
                continue;
            }
            for k in 0..3 {
                lo[k] = lo[k].min(row[k]);
                hi[k] = hi[k].max(row[k]);
            }
        }
        let mut axis = 0;
        for k in 1..3 {
            if hi[k] - lo[k] > hi[axis] - lo[axis] {
                axis = k
            }
        }
        for (i, row) in data.chunks_exact(stride).enumerate() {
            if row[stride - 1] >= 0. {
                self.entries.push((
                    row[axis] - row[stride - 1] - PAD,
                    row[axis] + row[stride - 1] + PAD,
                    i,
                ));
            }
        }
        self.entries.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        for (idx, &(_, end, i)) in self.entries.iter().enumerate() {
            for &(start, _, j) in &self.entries[idx + 1..] {
                if start > end {
                    break;
                }
                let (low, high) = (i.min(j), i.max(j));
                if high < fixed {
                    continue;
                }
                let r = data[i * stride + stride - 1] + data[j * stride + stride - 1] + PAD;
                if (0..3).any(|k| (data[i * stride + k] - data[j * stride + k]).abs() > r) {
                    continue;
                }
                if self.pairs.len() >= 32 * (n - fixed) {
                    return -1;
                }
                let (a, b) = if low < fixed {
                    (high, low)
                } else {
                    (low, high)
                };
                self.pairs.push(((a - fixed) as u32, b as u32));
            }
        }
        self.pairs.sort_unstable();
        self.pairs.len() as i32
    }
    fn run(&mut self, data: &[f64], fixed: usize, out: &mut [u32]) -> i32 {
        let n = data.len() / 4;
        if data.len() != 4 * n || n > LIMIT || fixed > n || out.len() < 33 * (n - fixed) + 1 {
            return -2;
        }
        if data
            .chunks_exact(4)
            .any(|row| !(row[3] < 0. || row.iter().all(|x| x.is_finite())))
        {
            return -2;
        }
        let count = self.collect(data, 4, fixed);
        if count < 0 {
            return count;
        }
        // Absolute row offsets followed by fixed-first collider indices.
        let start = n - fixed + 1;
        let mut next = 0;
        for (k, &(row, column)) in self.pairs.iter().enumerate() {
            while next <= row as usize {
                out[next] = (start + k) as u32;
                next += 1;
            }
            out[start + k] = column;
        }
        out[next..start].fill((start + self.pairs.len()) as u32);
        self.pairs.len() as i32
    }
}
thread_local! {static SCRATCH:RefCell<Sweep>=RefCell::new(Sweep::default());}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "sweep_v1")]
pub fn sweep_v1(
    data: napi::bindgen_prelude::Float64Array,
    fixed: u32,
    mut out: napi::bindgen_prelude::Uint32Array,
) -> i32 {
    let a = data.as_ptr_range();
    let b = out.as_ptr_range();
    if (a.start as usize) < b.end as usize && (b.start as usize) < a.end as usize {
        return -2;
    }
    SCRATCH.with_borrow_mut(|s| s.run(&data, fixed as usize, &mut out))
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    thread_local! {
      static DATA:RefCell<Vec<f64>>=const{RefCell::new(Vec::new())};
      static OUT:RefCell<Vec<u32>>=const{RefCell::new(Vec::new())};
    }
    #[no_mangle]
    pub extern "C" fn input_v1(n: usize) -> usize {
        if n == 0 || n > LIMIT {
            return 0;
        }
        DATA.with_borrow_mut(|d| {
            d.resize(4 * n, 0.);
            d.as_ptr() as usize
        })
    }
    #[no_mangle]
    pub extern "C" fn output_v1(m: usize) -> usize {
        if m == 0 || m > LIMIT {
            return 0;
        }
        OUT.with_borrow_mut(|o| {
            o.resize(33 * m + 1, 0);
            o.as_ptr() as usize
        })
    }
    #[no_mangle]
    pub extern "C" fn sweep_v1(fixed: usize) -> i32 {
        SCRATCH
            .with_borrow_mut(|s| DATA.with_borrow(|d| OUT.with_borrow_mut(|o| s.run(d, fixed, o))))
    }
}

// Synchronous single-buffer calls borrow the typed array for the call only.
// The alias lets napi-derive use FromNapiValue for the slice.
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
type Packet<'a> = &'a mut [f64];

mod normal;
thread_local! {static NORMAL:RefCell<normal::Solver>=RefCell::new(normal::Solver::default());}
#[cfg(not(test))]
fn solve(packet: &mut [f64], refine: bool) -> i32 {
    NORMAL.with_borrow_mut(|s| s.run(packet, refine).map_or(-1, |peak| peak as i32))
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "spring_v1")]
pub fn spring_v1(packet: Packet<'_>) -> i32 {
    relax::refinement::links::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "normal_v3")]
pub fn normal_v3(packet: Packet<'_>) -> i32 {
    relax::refinement::run(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "normal_v2")]
pub fn normal_v2(packet: Packet<'_>, refine: bool) -> i32 {
    solve(packet, refine)
}

#[cfg(target_arch = "wasm32")]
mod solver_wasm {
    use crate::packet::wasm::PACKET;
    #[no_mangle]
    pub extern "C" fn point_response_v1() -> i32 {
        PACKET.with_borrow_mut(|p| point::response(p))
    }
    #[no_mangle]
    pub extern "C" fn point_friction_v1() -> i32 {
        PACKET.with_borrow_mut(|p| point::friction(p))
    }
    #[no_mangle]
    pub extern "C" fn fibers_v1() -> i32 {
        PACKET.with_borrow_mut(|p| fibers::run(p))
    }
    #[no_mangle]
    pub extern "C" fn pairs_v1() -> i32 {
        PACKET.with_borrow_mut(|p| pairs::run(p))
    }
    #[no_mangle]
    pub extern "C" fn link_sweep_v1() -> i32 {
        PACKET.with_borrow_mut(|p| sphere::sweep::run(p))
    }
    #[no_mangle]
    pub extern "C" fn segment_arc_v1() -> i32 {
        PACKET.with_borrow_mut(|p| sphere::arc::run(p))
    }
    #[no_mangle]
    pub extern "C" fn strand_v1() -> i32 {
        PACKET.with_borrow_mut(|p| sphere::strand::run(p))
    }
    #[no_mangle]
    pub extern "C" fn sphere_v1() -> i32 {
        PACKET.with_borrow_mut(|p| sphere::run(p))
    }
    #[no_mangle]
    pub extern "C" fn cylinders_v1() -> i32 {
        PACKET.with_borrow_mut(|p| crossing::poly::pair::run(p))
    }
    #[no_mangle]
    pub extern "C" fn mesh_v2() -> i32 {
        PACKET.with_borrow_mut(|p| crossing::mesh::run(p))
    }
    #[no_mangle]
    pub extern "C" fn contact_frame_v2() -> i32 {
        PACKET.with_borrow_mut(|p| contact_frame::run_v2(p))
    }
    #[no_mangle]
    pub extern "C" fn contact_frame_v1() -> i32 {
        PACKET.with_borrow_mut(|p| contact_frame::run(p))
    }
    #[no_mangle]
    pub extern "C" fn targets_v1() -> i32 {
        PACKET.with_borrow_mut(|p| contacts::targets(p))
    }
    #[no_mangle]
    pub extern "C" fn sheet_v1() -> i32 {
        PACKET.with_borrow_mut(|p| sheet::run(p))
    }
    #[no_mangle]
    pub extern "C" fn contacts_v3() -> i32 {
        PACKET.with_borrow_mut(|p| contacts::run(p))
    }
    #[no_mangle]
    pub extern "C" fn earliest_v2() -> i32 {
        PACKET.with_borrow_mut(|p| crossing::world::run(p))
    }
    #[no_mangle]
    pub extern "C" fn crossing_v1() -> i32 {
        PACKET.with_borrow_mut(|p| crossing::run(p))
    }
    #[no_mangle]
    pub extern "C" fn boxes_v1() -> i32 {
        PACKET.with_borrow_mut(|p| boxes::run(p))
    }
    #[no_mangle]
    pub extern "C" fn path_v1() -> i32 {
        PACKET.with_borrow_mut(|p| motion::path::run(p))
    }
    #[no_mangle]
    pub extern "C" fn two_bone_v1() -> i32 {
        PACKET.with_borrow_mut(|p| ik::run(p))
    }
    #[no_mangle]
    pub extern "C" fn swivel_v1() -> i32 {
        PACKET.with_borrow_mut(|p| ik::swivel(p))
    }
    #[no_mangle]
    pub extern "C" fn chain_motion_v1() -> i32 {
        PACKET.with_borrow_mut(|p| chain::run(p))
    }
    #[no_mangle]
    pub extern "C" fn skin_v1() -> i32 {
        PACKET.with_borrow_mut(|p| skin::run(p))
    }
    #[no_mangle]
    pub extern "C" fn surface_gap_v1() -> i32 {
        PACKET.with_borrow_mut(|p| surface_gap::run(p))
    }
    #[no_mangle]
    pub extern "C" fn self_contact_v1() -> i32 {
        PACKET.with_borrow_mut(|p| self_contact::run(p))
    }
    #[no_mangle]
    pub extern "C" fn self_sweep_v1() -> i32 {
        PACKET.with_borrow_mut(|p| self_contact::sweep::run(p))
    }
    #[no_mangle]
    pub extern "C" fn skin_world_v1() -> i32 {
        PACKET.with_borrow_mut(|p| skin::world(p))
    }
    #[no_mangle]
    pub extern "C" fn contact_swing_v1() -> i32 {
        PACKET.with_borrow_mut(|p| contact_fit::swing(p))
    }
    #[no_mangle]
    pub extern "C" fn contact_fit_v1() -> i32 {
        PACKET.with_borrow_mut(|p| contact_fit::run(p))
    }
    #[no_mangle]
    pub extern "C" fn skin_oriented_v1() -> i32 {
        PACKET.with_borrow_mut(|p| skin::oriented(p))
    }
    #[no_mangle]
    pub extern "C" fn visibility_v1() -> i32 {
        PACKET.with_borrow_mut(|p| visibility::run(p))
    }
    #[no_mangle]
    pub extern "C" fn mesh_extents_v1() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::extents(p))
    }
    #[no_mangle]
    pub extern "C" fn mesh_drift_v1() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::drift(p))
    }
    #[no_mangle]
    pub extern "C" fn morph_v1() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::morph(p))
    }
    #[no_mangle]
    pub extern "C" fn trajectory_v1() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::trajectory(p))
    }
    #[no_mangle]
    pub extern "C" fn trajectory_v2() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::trajectory_timed(p))
    }
    #[no_mangle]
    pub extern "C" fn trajectory_v3() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::trajectory_rates(p))
    }
    #[no_mangle]
    pub extern "C" fn trajectory_v4() -> i32 {
        PACKET.with_borrow_mut(|p| mesh_packet::trajectory_loop(p))
    }
    #[no_mangle]
    pub extern "C" fn pin_source_v1() -> i32 {
        PACKET.with_borrow_mut(|p| playback::interval::pins::source_errors(p))
    }
    #[no_mangle]
    pub extern "C" fn pin_intervals_v1() -> i32 {
        PACKET.with_borrow_mut(|p| playback::interval::pins::run(p))
    }
    #[no_mangle]
    pub extern "C" fn gap_intervals_v1() -> i32 {
        PACKET.with_borrow_mut(|p| playback::interval::run(p))
    }
    #[no_mangle]
    pub extern "C" fn route_v1() -> i32 {
        PACKET.with_borrow_mut(|p| route::run(p))
    }
    #[no_mangle]
    pub extern "C" fn compare_poses_v1() -> i32 {
        PACKET.with_borrow_mut(|p| playback::compare::run(p))
    }
    #[no_mangle]
    pub extern "C" fn playback_v1() -> i32 {
        PACKET.with_borrow_mut(|p| playback::run(p))
    }
    #[no_mangle]
    pub extern "C" fn playback_v2() -> i32 {
        PACKET.with_borrow_mut(|p| playback::run_xyz(p))
    }
    #[no_mangle]
    pub extern "C" fn support_friction_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::friction::run(p))
    }
    #[no_mangle]
    pub extern "C" fn support_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::run(p))
    }
    #[no_mangle]
    pub extern "C" fn support_margin_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::margin(p))
    }
    #[no_mangle]
    pub extern "C" fn support_balance_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::balance(p))
    }
    #[no_mangle]
    pub extern "C" fn support_motion_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::motion(p))
    }
    #[no_mangle]
    pub extern "C" fn support_reaction_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::reaction::run(p))
    }
    #[no_mangle]
    pub extern "C" fn support_keys_v1() -> i32 {
        PACKET.with_borrow_mut(|p| support::keyframes::run(p))
    }
    #[no_mangle]
    pub extern "C" fn skin_audit_v1() -> i32 {
        PACKET.with_borrow_mut(|p| skin::audit(p))
    }
    #[no_mangle]
    pub extern "C" fn lattice_v1() -> i32 {
        PACKET.with_borrow_mut(|p| lattice::run(p))
    }
    #[no_mangle]
    pub extern "C" fn crush_body_v2() -> i32 {
        PACKET.with_borrow_mut(|p| crush::paired(p))
    }
    #[no_mangle]
    pub extern "C" fn crush_body_v1() -> i32 {
        PACKET.with_borrow_mut(|p| crush::body(p))
    }
    #[no_mangle]
    pub extern "C" fn crush_v1() -> i32 {
        PACKET.with_borrow_mut(|p| crush::run(p))
    }
    #[no_mangle]
    pub extern "C" fn vehicle_v3() -> i32 {
        PACKET.with_borrow_mut(|p| relax::vehicle::run(p))
    }
    #[no_mangle]
    pub extern "C" fn groom_v1() -> i32 {
        PACKET.with_borrow_mut(|p| groom::run(p))
    }
    #[no_mangle]
    pub extern "C" fn loft_v1() -> i32 {
        PACKET.with_borrow_mut(|p| loft::run(p))
    }
    #[no_mangle]
    pub extern "C" fn geometry_v1() -> i32 {
        PACKET.with_borrow_mut(|p| agentic3d_geometry::geometry_v1(p))
    }
    #[no_mangle]
    pub extern "C" fn plate_v1() -> i32 {
        PACKET.with_borrow_mut(|p| plate::run(p))
    }
    #[no_mangle]
    pub extern "C" fn pair_reference_v1() -> i32 {
        PACKET.with_borrow_mut(|p| pair_reference::run(p))
    }
    #[no_mangle]
    pub extern "C" fn rolling_reference_v1() -> i32 {
        PACKET.with_borrow_mut(|p| rolling_reference::run(p))
    }
    #[no_mangle]
    pub extern "C" fn ballistic_v1() -> i32 {
        PACKET.with_borrow_mut(|p| ballistic::run(p))
    }
    #[no_mangle]
    pub extern "C" fn resample_v1() -> i32 {
        PACKET.with_borrow_mut(|p| motion::resample::run(p))
    }
    #[no_mangle]
    pub extern "C" fn amplitude_v1() -> i32 {
        PACKET.with_borrow_mut(|p| motion::amplitude::run(p))
    }
    #[no_mangle]
    pub extern "C" fn bounds_v1() -> i32 {
        PACKET.with_borrow_mut(|p| motion::bounds::run(p))
    }
    #[no_mangle]
    pub extern "C" fn game_v1() -> i32 {
        PACKET.with_borrow_mut(|p| game::run(p))
    }
    #[no_mangle]
    pub extern "C" fn walk_v1() -> i32 {
        PACKET.with_borrow_mut(|p| walk::run(p))
    }
    #[no_mangle]
    pub extern "C" fn walk_push_v1() -> i32 {
        PACKET.with_borrow_mut(|p| walk::run_push(p))
    }
    #[no_mangle]
    pub extern "C" fn walk_lift_v1() -> i32 {
        PACKET.with_borrow_mut(|p| walk::run_lift(p))
    }
    #[no_mangle]
    pub extern "C" fn walk_turn_v1() -> i32 {
        PACKET.with_borrow_mut(|p| walk::run_turn(p))
    }
    #[no_mangle]
    pub extern "C" fn controller_v1() -> i32 {
        PACKET.with_borrow_mut(|p| controller::run(p))
    }
    #[no_mangle]
    pub extern "C" fn impulse_v1() -> i32 {
        PACKET.with_borrow_mut(|p| world::impulse::run(p))
    }
    #[no_mangle]
    pub extern "C" fn world_v4() -> i32 {
        PACKET.with_borrow_mut(|p| world::packet::run_v4(p))
    }
    #[no_mangle]
    pub extern "C" fn world_v3() -> i32 {
        PACKET.with_borrow_mut(|p| world::packet::run_v3(p))
    }
    #[no_mangle]
    pub extern "C" fn world_v2() -> i32 {
        PACKET.with_borrow_mut(|p| world::packet::run_v2(p))
    }
    #[no_mangle]
    pub extern "C" fn world_v1() -> i32 {
        PACKET.with_borrow_mut(|p| world::packet::run(p))
    }
    #[no_mangle]
    pub extern "C" fn schedule_v3() -> i32 {
        PACKET.with_borrow_mut(|p| motion::schedule::run_v3(p))
    }
    #[no_mangle]
    pub extern "C" fn schedule_v2() -> i32 {
        PACKET.with_borrow_mut(|p| motion::schedule::run(p))
    }
    #[no_mangle]
    pub extern "C" fn rolling_v3() -> i32 {
        PACKET.with_borrow_mut(|p| motion::rolling::run(p))
    }
    #[no_mangle]
    pub extern "C" fn travel_v1() -> i32 {
        PACKET.with_borrow_mut(|p| joint::travel::run(p))
    }
    #[no_mangle]
    pub extern "C" fn motion_v1() -> i32 {
        PACKET.with_borrow_mut(|p| motion::run(p))
    }
    #[no_mangle]
    pub extern "C" fn islands_v1() -> i32 {
        PACKET.with_borrow_mut(|p| islands::run(p))
    }
    #[no_mangle]
    pub extern "C" fn coupled_v1() -> i32 {
        PACKET.with_borrow_mut(|p| relax::coupled::run(p))
    }
    #[no_mangle]
    pub extern "C" fn coupled_v2() -> i32 {
        PACKET.with_borrow_mut(|p| relax::coupled::run_v2(p))
    }
    #[no_mangle]
    pub extern "C" fn mount_v2() -> i32 {
        PACKET.with_borrow_mut(|p| joint::mount::run_v2(p))
    }
    #[no_mangle]
    pub extern "C" fn mount_v1() -> i32 {
        PACKET.with_borrow_mut(|p| joint::mount::run(p))
    }
    #[no_mangle]
    pub extern "C" fn projection_v2() -> i32 {
        PACKET.with_borrow_mut(|p| joint::projection::run_v2(p))
    }
    #[no_mangle]
    pub extern "C" fn projection_v1() -> i32 {
        PACKET.with_borrow_mut(|p| joint::projection::run(p))
    }
    #[no_mangle]
    pub extern "C" fn project_v1() -> i32 {
        PACKET.with_borrow_mut(|p| joint::pose::project(p))
    }
    #[no_mangle]
    pub extern "C" fn displace_v1() -> i32 {
        PACKET.with_borrow_mut(|p| joint::pose::displace(p))
    }
    #[no_mangle]
    pub extern "C" fn joint_v6() -> i32 {
        PACKET.with_borrow_mut(|p| joint::run_v6(p))
    }
    #[no_mangle]
    pub extern "C" fn joint_v5() -> i32 {
        PACKET.with_borrow_mut(|p| joint::run_v5(p))
    }
    #[no_mangle]
    pub extern "C" fn joint_v4() -> i32 {
        PACKET.with_borrow_mut(|p| joint::run_v4(p))
    }
    #[no_mangle]
    pub extern "C" fn joint_v3() -> i32 {
        PACKET.with_borrow_mut(|p| joint::run_v3(p))
    }
    #[no_mangle]
    pub extern "C" fn joint_v2() -> i32 {
        PACKET.with_borrow_mut(|p| joint::run_v2(p))
    }
    #[no_mangle]
    pub extern "C" fn joint_v1() -> i32 {
        PACKET.with_borrow_mut(|p| joint::run(p))
    }
    #[no_mangle]
    pub extern "C" fn drive_v1() -> i32 {
        PACKET.with_borrow_mut(|p| drive::run(p))
    }
    #[no_mangle]
    pub extern "C" fn relax_v2() -> i32 {
        PACKET.with_borrow_mut(|p| relax::independent::run(p))
    }
    #[no_mangle]
    pub extern "C" fn relax_v1() -> i32 {
        PACKET.with_borrow_mut(|p| relax::run(p))
    }
    #[no_mangle]
    pub extern "C" fn friction_v1(refine: i32) -> i32 {
        PACKET.with_borrow_mut(|p| friction_solve(p, refine != 0))
    }
    use super::*;
    #[no_mangle]
    pub extern "C" fn spring_v1() -> i32 {
        PACKET.with_borrow_mut(|p| relax::refinement::links::run(p))
    }
    #[no_mangle]
    pub extern "C" fn normal_v3() -> i32 {
        PACKET.with_borrow_mut(|p| relax::refinement::run(p))
    }
    #[no_mangle]
    pub extern "C" fn normal_v2(refine: i32) -> i32 {
        PACKET.with_borrow_mut(|p| solve(p, refine != 0))
    }
}

mod band;
mod contact_frame;
mod contacts;
mod friction;
mod sheet;
thread_local! {static FRICTION:RefCell<friction::Solver>=RefCell::new(friction::Solver::default());}
fn friction_solve(packet: &mut [f64], refine: bool) -> i32 {
    FRICTION.with_borrow_mut(|s| s.run(packet, refine))
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "friction_v1")]
pub fn friction_v1(packet: Packet<'_>, refine: bool) -> i32 {
    friction_solve(packet, refine)
}

mod chain;
mod contact_fit;
mod crush;
mod grid_lod;
mod ik;
mod lattice;
mod mesh_packet;
mod playback;
mod relax;
mod route;
mod self_contact;
mod skin;
mod support;
mod surface_gap;
mod triangle_tree;
pub mod visibility;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "relax_v2")]
pub fn relax_v2(packet: Packet<'_>) -> i32 {
    relax::independent::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "relax_v1")]
pub fn relax_v1(packet: Packet<'_>) -> i32 {
    relax::run(packet)
}

// Identical scaled Euclidean norm on native and WASM, independent of libm.
fn hypot(x: f64, y: f64) -> f64 {
    let high = x.abs().max(y.abs());
    if high == 0. {
        return 0.;
    }
    let low = x.abs().min(y.abs()) / high;
    high * (1. + low * low).sqrt()
}

// Relative speed on axis a from a unit impulse on b. Endpoint zero is fixed.
fn response(a: &[f64], b: &[f64], shared: usize) -> f64 {
    let linear = dot(&a[4..], &b[4..]);
    let mut value = 0.;
    for i in 0..2 {
        if a[i] <= shared as f64 {
            continue;
        }
        for j in 0..2 {
            if a[i] == b[j] {
                let term = a[2 + i] * linear + dot(&a[7 + 3 * i..], &b[13 + 3 * j..]);
                value += if i == j { term } else { -term };
            }
        }
    }
    value
}

mod entry;
mod fibers;
mod pairs;
mod point;
mod sphere;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "point_response_v1")]
pub fn point_response_v1(packet: Packet<'_>) -> i32 {
    point::response(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "point_friction_v1")]
pub fn point_friction_v1(packet: Packet<'_>) -> i32 {
    point::friction(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "fibers_v1")]
pub fn fibers_v1(packet: Packet<'_>) -> i32 {
    fibers::run(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "pairs_v1")]
pub fn pairs_v1(packet: Packet<'_>) -> i32 {
    pairs::run(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "link_sweep_v1")]
pub fn link_sweep_v1(packet: Packet<'_>) -> i32 {
    sphere::sweep::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "segment_arc_v1")]
pub fn segment_arc_v1(packet: Packet<'_>) -> i32 {
    sphere::arc::run(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "strand_v1")]
pub fn strand_v1(packet: Packet<'_>) -> i32 {
    sphere::strand::run(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "sphere_v1")]
pub fn sphere_v1(packet: Packet<'_>) -> i32 {
    sphere::run(packet)
}

mod ballistic;
mod boxes;
mod crossing;
mod geometry;
mod groom;
mod loft;
#[cfg(any(feature = "node", target_arch = "wasm32", test))]
use agentic3d_geometry::plate;
mod pair_reference;
mod rolling_reference;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "cylinders_v1")]
pub fn cylinders_v1(packet: Packet<'_>) -> i32 {
    crossing::poly::pair::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "mesh_v2")]
pub fn mesh_v2(packet: Packet<'_>) -> i32 {
    crossing::mesh::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "contact_frame_v2")]
pub fn contact_frame_v2(packet: Packet<'_>) -> i32 {
    contact_frame::run_v2(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "contact_frame_v1")]
pub fn contact_frame_v1(packet: Packet<'_>) -> i32 {
    contact_frame::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "targets_v1")]
pub fn targets_v1(packet: Packet<'_>) -> i32 {
    contacts::targets(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "sheet_v1")]
pub fn sheet_v1(packet: Packet<'_>) -> i32 {
    sheet::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "contacts_v3")]
pub fn contacts_v3(packet: Packet<'_>) -> i32 {
    contacts::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "earliest_v2")]
pub fn earliest_v2(packet: Packet<'_>) -> i32 {
    crossing::world::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "crossing_v1")]
pub fn crossing_v1(packet: Packet<'_>) -> i32 {
    crossing::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "boxes_v1")]
pub fn boxes_v1(packet: Packet<'_>) -> i32 {
    boxes::run(packet)
}

mod motion;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "path_v1")]
pub fn path_v1(packet: Packet<'_>) -> i32 {
    motion::path::run(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "two_bone_v1")]
pub fn two_bone_v1(packet: Packet<'_>) -> i32 {
    ik::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "swivel_v1")]
pub fn swivel_v1(packet: Packet<'_>) -> i32 {
    ik::swivel(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "chain_motion_v1")]
pub fn chain_motion_v1(packet: Packet<'_>) -> i32 {
    chain::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "skin_v1")]
pub fn skin_v1(packet: Packet<'_>) -> i32 {
    skin::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "surface_gap_v1")]
pub fn surface_gap_v1(packet: Packet<'_>) -> i32 {
    surface_gap::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "self_contact_v1")]
pub fn self_contact_v1(packet: Packet<'_>) -> i32 {
    self_contact::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "self_sweep_v1")]
pub fn self_sweep_v1(packet: Packet<'_>) -> i32 {
    self_contact::sweep::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "skin_world_v1")]
pub fn skin_world_v1(packet: Packet<'_>) -> i32 {
    skin::world(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "contact_swing_v1")]
pub fn contact_swing_v1(packet: Packet<'_>) -> i32 {
    contact_fit::swing(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "contact_fit_v1")]
pub fn contact_fit_v1(packet: Packet<'_>) -> i32 {
    contact_fit::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "skin_oriented_v1")]
pub fn skin_oriented_v1(packet: Packet<'_>) -> i32 {
    skin::oriented(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "visibility_v1")]
pub fn visibility_v1(packet: Packet<'_>) -> i32 {
    visibility::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "screen_lod_v1")]
pub fn screen_lod_v1(packet: Packet<'_>) -> i32 {
    grid_lod::screen(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "grid_lod_v1")]
pub fn grid_lod_v1(packet: Packet<'_>) -> i32 {
    grid_lod::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "mesh_extents_v1")]
pub fn mesh_extents_v1(packet: Packet<'_>) -> i32 {
    mesh_packet::extents(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "mesh_drift_v1")]
pub fn mesh_drift_v1(packet: Packet<'_>) -> i32 {
    mesh_packet::drift(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "morph_v1")]
pub fn morph_v1(packet: Packet<'_>) -> i32 {
    mesh_packet::morph(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "trajectory_v1")]
pub fn trajectory_v1(packet: Packet<'_>) -> i32 {
    mesh_packet::trajectory(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "trajectory_v2")]
pub fn trajectory_v2(packet: Packet<'_>) -> i32 {
    mesh_packet::trajectory_timed(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "trajectory_v3")]
pub fn trajectory_v3(packet: Packet<'_>) -> i32 {
    mesh_packet::trajectory_rates(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "trajectory_v4")]
pub fn trajectory_v4(packet: Packet<'_>) -> i32 {
    mesh_packet::trajectory_loop(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "pin_source_v1")]
pub fn pin_source_v1(packet: Packet<'_>) -> i32 {
    playback::interval::pins::source_errors(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "pin_intervals_v1")]
pub fn pin_intervals_v1(packet: Packet<'_>) -> i32 {
    playback::interval::pins::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "gap_intervals_v1")]
pub fn gap_intervals_v1(packet: Packet<'_>) -> i32 {
    playback::interval::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "route_v1")]
pub fn route_v1(packet: Packet<'_>) -> i32 {
    route::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "compare_poses_v1")]
pub fn compare_poses_v1(packet: Packet<'_>) -> i32 {
    playback::compare::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "playback_v1")]
pub fn playback_v1(packet: Packet<'_>) -> i32 {
    playback::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "playback_v2")]
pub fn playback_v2(packet: Packet<'_>) -> i32 {
    playback::run_xyz(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_friction_v1")]
pub fn support_friction_v1(packet: Packet<'_>) -> i32 {
    support::friction::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_v1")]
pub fn support_v1(packet: Packet<'_>) -> i32 {
    support::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_margin_v1")]
pub fn support_margin_v1(packet: Packet<'_>) -> i32 {
    support::margin(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_balance_v1")]
pub fn support_balance_v1(packet: Packet<'_>) -> i32 {
    support::balance(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_motion_v1")]
pub fn support_motion_v1(packet: Packet<'_>) -> i32 {
    support::motion(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_reaction_v1")]
pub fn support_reaction_v1(packet: Packet<'_>) -> i32 {
    support::reaction::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "support_keys_v1")]
pub fn support_keys_v1(packet: Packet<'_>) -> i32 {
    support::keyframes::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "skin_audit_v1")]
pub fn skin_audit_v1(packet: Packet<'_>) -> i32 {
    skin::audit(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "lattice_v1")]
pub fn lattice_v1(packet: Packet<'_>) -> i32 {
    lattice::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "crush_body_v2")]
pub fn crush_body_v2(packet: Packet<'_>) -> i32 {
    crush::paired(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "crush_body_v1")]
pub fn crush_body_v1(packet: Packet<'_>) -> i32 {
    crush::body(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "crush_v1")]
pub fn crush_v1(packet: Packet<'_>) -> i32 {
    crush::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "vehicle_v3")]
pub fn vehicle_v3(packet: Packet<'_>) -> i32 {
    relax::vehicle::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "groom_v1")]
pub fn groom_v1(packet: Packet<'_>) -> i32 {
    groom::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "loft_v1")]
pub fn loft_v1(packet: Packet<'_>) -> i32 {
    loft::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "geometry_v1")]
pub fn geometry_v1(packet: Packet<'_>) -> i32 {
    agentic3d_geometry::geometry_v1(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "plate_v1")]
pub fn plate_v1(packet: Packet<'_>) -> i32 {
    plate::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "pair_reference_v1")]
pub fn pair_reference_v1(packet: Packet<'_>) -> i32 {
    pair_reference::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "rolling_reference_v1")]
pub fn rolling_reference_v1(packet: Packet<'_>) -> i32 {
    rolling_reference::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "ballistic_v1")]
pub fn ballistic_v1(packet: Packet<'_>) -> i32 {
    ballistic::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "resample_v1")]
pub fn resample_v1(packet: Packet<'_>) -> i32 {
    motion::resample::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "amplitude_v1")]
pub fn amplitude_v1(packet: Packet<'_>) -> i32 {
    motion::amplitude::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "bounds_v1")]
pub fn bounds_v1(packet: Packet<'_>) -> i32 {
    motion::bounds::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "game_v1")]
pub fn game_v1(packet: Packet<'_>) -> i32 {
    game::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "walk_v1")]
pub fn walk_v1(packet: Packet<'_>) -> i32 {
    walk::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "walk_push_v1")]
pub fn walk_push_v1(packet: Packet<'_>) -> i32 {
    walk::run_push(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "walk_lift_v1")]
pub fn walk_lift_v1(packet: Packet<'_>) -> i32 {
    walk::run_lift(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "walk_turn_v1")]
pub fn walk_turn_v1(packet: Packet<'_>) -> i32 {
    walk::run_turn(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "controller_v1")]
pub fn controller_v1(packet: Packet<'_>) -> i32 {
    controller::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "impulse_v1")]
pub fn impulse_v1(packet: Packet<'_>) -> i32 {
    world::impulse::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "world_v4")]
pub fn world_v4(packet: Packet<'_>) -> i32 {
    world::packet::run_v4(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "world_v3")]
pub fn world_v3(packet: Packet<'_>) -> i32 {
    world::packet::run_v3(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "world_v2")]
pub fn world_v2(packet: Packet<'_>) -> i32 {
    world::packet::run_v2(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "world_v1")]
pub fn world_v1(packet: Packet<'_>) -> i32 {
    world::packet::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "schedule_v3")]
pub fn schedule_v3(packet: Packet<'_>) -> i32 {
    motion::schedule::run_v3(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "schedule_v2")]
pub fn schedule_v2(packet: Packet<'_>) -> i32 {
    motion::schedule::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "rolling_v3")]
pub fn rolling_v3(packet: Packet<'_>) -> i32 {
    motion::rolling::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "travel_v1")]
pub fn travel_v1(packet: Packet<'_>) -> i32 {
    joint::travel::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "motion_v1")]
pub fn motion_v1(packet: Packet<'_>) -> i32 {
    motion::run(packet)
}

mod drive;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "drive_v1")]
pub fn drive_v1(packet: Packet<'_>) -> i32 {
    drive::run(packet)
}

mod islands;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "islands_v1")]
pub fn islands_v1(packet: Packet<'_>) -> i32 {
    islands::run(packet)
}

mod joint;
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "coupled_v1")]
pub fn coupled_v1(packet: Packet<'_>) -> i32 {
    relax::coupled::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "coupled_v2")]
pub fn coupled_v2(packet: Packet<'_>) -> i32 {
    relax::coupled::run_v2(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "mount_v2")]
pub fn mount_v2(packet: Packet<'_>) -> i32 {
    joint::mount::run_v2(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "mount_v1")]
pub fn mount_v1(packet: Packet<'_>) -> i32 {
    joint::mount::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "projection_v2")]
pub fn projection_v2(packet: Packet<'_>) -> i32 {
    joint::projection::run_v2(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "projection_v1")]
pub fn projection_v1(packet: Packet<'_>) -> i32 {
    joint::projection::run(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "project_v1")]
pub fn project_v1(packet: Packet<'_>) -> i32 {
    joint::pose::project(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "displace_v1")]
pub fn displace_v1(packet: Packet<'_>) -> i32 {
    joint::pose::displace(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "joint_v6")]
pub fn joint_v6(packet: Packet<'_>) -> i32 {
    joint::run_v6(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "joint_v5")]
pub fn joint_v5(packet: Packet<'_>) -> i32 {
    joint::run_v5(packet)
}
#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "joint_v4")]
pub fn joint_v4(packet: Packet<'_>) -> i32 {
    joint::run_v4(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "joint_v3")]
pub fn joint_v3(packet: Packet<'_>) -> i32 {
    joint::run_v3(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "joint_v2")]
pub fn joint_v2(packet: Packet<'_>) -> i32 {
    joint::run_v2(packet)
}

#[cfg(all(feature = "node", not(target_arch = "wasm32"), not(test)))]
#[napi_derive::napi(js_name = "joint_v1")]
pub fn joint_v1(packet: Packet<'_>) -> i32 {
    joint::run(packet)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounds_and_order() {
        let mut s = Sweep::default();
        let mut out = [0; 128];
        let mut rows = [
            0., 0., 0., 1., 2., 0., 0., 1., 1., 0., 0., 1., 1., 1., 1., -1.,
        ];
        assert_eq!(s.run(&rows, 2, &mut out), 2);
        assert_eq!(&out[..5], &[3, 5, 5, 0, 1]);
        rows[15] = 1.;
        assert_eq!(s.run(&rows, 2, &mut out), 5);
        assert_eq!(&out[..8], &[3, 6, 8, 0, 1, 3, 0, 1]);
        assert_eq!(s.run(&rows, 5, &mut out), -2);
        assert_eq!(s.run(&rows, 2, &mut out[..1]), -2);
        rows[1] = f64::NAN;
        assert_eq!(s.run(&rows, 2, &mut out), -2);
        assert_eq!(s.run(&[0.; 400], 0, &mut [0; 6400]), -1);
    }
}
