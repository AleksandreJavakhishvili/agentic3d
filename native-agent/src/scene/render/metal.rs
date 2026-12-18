//! Native Metal bridge. The Swift host owns all Metal resources for a dispatch.
use super::Guide;
use std::sync::LazyLock;

static SOURCE: LazyLock<String> = LazyLock::new(|| {
    include_str!("../../../../native/trace.metal")
        .replace(
            "#include \"sampling.h\"",
            include_str!("../../../../native/sampling.h"),
        )
        .replace(
            "#include \"surface.h\"",
            include_str!("../../../../native/surface.h"),
        )
});

unsafe extern "C" {
    fn agentic_trace_metal(
        data: *const u32,
        words: usize,
        shader: *const u8,
        shader_len: usize,
        out: *mut f32,
        pixels: usize,
        guides: *mut f32,
        edges: bool,
        error: *mut u8,
        capacity: usize,
    ) -> i32;
}

pub(super) fn render(
    packet: &mut [u32],
    shading: usize,
    area: usize,
    pixels: &mut [[f32; 4]],
    mut guides: Option<&mut [Guide]>,
    edges: bool,
) -> Result<usize, String> {
    const _: () = assert!(std::mem::size_of::<Guide>() == 24);
    if guides.as_ref().is_some_and(|g| g.len() != pixels.len()) {
        return Err("Incomplete Metal guides".into());
    }
    let mut builds = 0;
    let passes = pixels.len() / area;
    let stride = (packet.len() - shading) / passes;
    let (first, rest) = packet.split_at_mut(shading + stride);
    for (index, output) in pixels.chunks_exact_mut(area).enumerate() {
        // The host consumes a contiguous scene. Swap only shading records,
        // then restore their order for any subsequent lighting verification.
        let swap = |first: &mut [u32], rest: &mut [u32]| {
            if index > 0 {
                first[shading..].swap_with_slice(&mut rest[(index - 1) * stride..index * stride]);
            }
        };
        let guide = guides.as_deref_mut().map_or(std::ptr::null_mut(), |g| {
            g[index * area..(index + 1) * area].as_mut_ptr().cast()
        });
        let mut error = [0u8; 1024];
        swap(first, rest);
        // SAFETY: Swift checks the packet dimensions against output.len() and
        // returns synchronously. Each guide buffer contains six floats per pixel.
        let ok = unsafe {
            agentic_trace_metal(
                first.as_ptr(),
                first.len(),
                SOURCE.as_ptr(),
                SOURCE.len(),
                output.as_mut_ptr().cast(),
                output.len(),
                guide,
                edges,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        swap(first, rest);
        // Swift returns 1 for a fresh acceleration structure and 2 for reuse.
        if ok == 1 {
            builds += 1;
        } else if ok != 2 {
            return Err(String::from_utf8_lossy(&error)
                .trim_end_matches('\0')
                .to_string());
        }
    }
    Ok(builds)
}
