//! GPU presentation for the fixed-size native player. The HUD is opaque and
//! confined to two bands. Keep those rows resident between score changes.
use super::{w, Renderer, FORMAT, HEIGHT, SIZE, WIDTH};
use crate::scene::viewport::{FOOTER, HEADER};

const STRIDE: u32 = WIDTH as u32 * 4;
pub(super) struct Presenter {
    surface: w::Surface<'static>,
    config: w::SurfaceConfiguration,
    hud: w::Buffer,
    frames: u64,
    uploads: u64,
}
impl Presenter {
    /// Safety: the caller keeps the window alive until this presenter drops.
    pub(super) unsafe fn new(renderer: &Renderer, window: &minifb::Window) -> Result<Self, String> {
        let target =
            unsafe { w::SurfaceTargetUnsafe::from_window(window) }.map_err(|e| e.to_string())?;
        let surface = unsafe { renderer.instance.create_surface_unsafe(target) }
            .map_err(|e| e.to_string())?;
        let caps = surface.get_capabilities(&renderer.adapter);
        let mut config = surface
            .get_default_config(&renderer.adapter, SIZE.width, SIZE.height)
            .ok_or("No presentation configuration")?;
        if !caps.formats.contains(&FORMAT) || !caps.usages.contains(w::TextureUsages::COPY_DST) {
            return Err("Surface cannot receive BGRA frames".into());
        }
        config.format = FORMAT;
        config.usage |= w::TextureUsages::COPY_DST;
        config.usage |= caps.usages & w::TextureUsages::COPY_SRC;
        config.present_mode = w::PresentMode::Fifo;
        surface.configure(&renderer.device, &config);
        let hud = renderer.device.create_buffer(&w::BufferDescriptor {
            label: Some("HUD strips"),
            size: (HEADER + FOOTER) as u64 * STRIDE as u64,
            usage: w::BufferUsages::COPY_SRC | w::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Ok(Self {
            surface,
            config,
            hud,
            frames: 0,
            uploads: 0,
        })
    }
    pub(super) fn overlay(
        &mut self,
        queue: &w::Queue,
        encoder: &mut w::CommandEncoder,
        output: &w::Texture,
        hud: Option<&[u32]>,
    ) {
        if hud.is_some() {
            self.uploads += 1;
        }
        for (row, height, start) in [(0, HEADER, 0), (HEIGHT - FOOTER, FOOTER, HEADER)] {
            let offset = start as u64 * STRIDE as u64;
            if let Some(pixels) = hud {
                let mut dst = queue
                    .write_buffer_with(
                        &self.hud,
                        offset,
                        w::BufferSize::new(height as u64 * STRIDE as u64).unwrap(),
                    )
                    .unwrap();
                for (out, &p) in dst
                    .chunks_exact_mut(4)
                    .zip(&pixels[row * WIDTH..(row + height) * WIDTH])
                {
                    out.copy_from_slice(&(p | 0xff000000).to_le_bytes());
                }
            }
            let mut target = output.as_image_copy();
            target.origin.y = row as u32;
            encoder.copy_buffer_to_texture(
                w::TexelCopyBufferInfo {
                    buffer: &self.hud,
                    layout: w::TexelCopyBufferLayout {
                        offset,
                        bytes_per_row: Some(STRIDE),
                        rows_per_image: None,
                    },
                },
                target,
                w::Extent3d {
                    height: height as u32,
                    ..SIZE
                },
            );
        }
    }
    pub(super) fn acquire(
        &mut self,
        device: &w::Device,
    ) -> Result<Option<w::SurfaceTexture>, String> {
        let mut frame = self.surface.get_current_texture();
        if matches!(
            frame,
            Err(w::SurfaceError::Outdated | w::SurfaceError::Lost)
        ) {
            self.surface.configure(device, &self.config);
            frame = self.surface.get_current_texture();
        }
        match frame {
            Ok(frame) => {
                self.frames += 1;
                Ok(Some(frame))
            }
            Err(w::SurfaceError::Timeout) => Ok(None),
            Err(e) => Err(format!("Surface acquisition failed: {e}")),
        }
    }
}
impl Drop for Presenter {
    fn drop(&mut self) {
        eprintln!(
            "Agentic3D presentation: {} frames, {} HUD uploads",
            self.frames, self.uploads
        );
    }
}
