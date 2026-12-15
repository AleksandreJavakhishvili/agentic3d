//! Minimal runtime for renderers with no simulation kernels.
#![cfg(target_arch = "wasm32")]

#[allow(dead_code)]
mod geometry;
mod grid_lod;
#[allow(dead_code)]
mod mesh_packet;
mod packet;
use geometry::dot;
