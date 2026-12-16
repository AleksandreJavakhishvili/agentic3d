//! Retained indexed geometry with one instanced draw per mesh.
mod present;
use super::draw_data::{DrawData, Shot};
use super::{Pose, View, HEIGHT, SHADOW, WIDTH};
use bytemuck::cast_slice;
use present::Presenter;
use wgpu::{self as w, util::DeviceExt};

const FORMAT: w::TextureFormat = w::TextureFormat::Bgra8Unorm;
const DEPTH: w::TextureFormat = w::TextureFormat::Depth32Float;
const SIZE: w::Extent3d = w::Extent3d {
    width: WIDTH as u32,
    height: HEIGHT as u32,
    depth_or_array_layers: 1,
};
const _: () = assert!((WIDTH * 4) % w::COPY_BYTES_PER_ROW_ALIGNMENT as usize == 0);
const SAMPLES: u32 = 4;
struct Pass {
    pipeline: w::RenderPipeline,
    group: w::BindGroup,
    depth: w::TextureView,
}
pub(super) struct Renderer {
    presenter: Option<Presenter>,
    instance: w::Instance,
    adapter: w::Adapter,
    device: w::Device,
    queue: w::Queue,
    camera: Pass,
    light: Pass,
    vertices: w::Buffer,
    indices: w::Buffer,
    instances: w::Buffer,
    data: DrawData,
    uniform: w::Buffer,
    color: w::TextureView,
    output: w::Texture,
    resolve: w::TextureView,
    readback: w::Buffer,
}
fn texture(
    device: &w::Device,
    format: w::TextureFormat,
    size: w::Extent3d,
    sample_count: u32,
    usage: w::TextureUsages,
) -> w::Texture {
    device.create_texture(&w::TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count,
        dimension: w::TextureDimension::D2,
        format,
        usage: w::TextureUsages::RENDER_ATTACHMENT | usage,
        view_formats: &[],
    })
}
fn pipeline(device: &w::Device, shader: &w::ShaderModule, shadow: bool) -> w::RenderPipeline {
    const POINT: [w::VertexAttribute; 2] = w::vertex_attr_array![0=>Float32x3,1=>Float32x3];
    const INSTANCE: [w::VertexAttribute; 5] =
        w::vertex_attr_array![2=>Float32x4,3=>Float32x4,4=>Float32x4,5=>Float32x4,6=>Float32x4];
    let targets = [Some(FORMAT.into())];
    device.create_render_pipeline(&w::RenderPipelineDescriptor {
        label: Some(if shadow { "Shadow" } else { "Surface" }),
        layout: None,
        vertex: w::VertexState {
            module: shader,
            entry_point: Some(if shadow { "depth" } else { "surface" }),
            compilation_options: Default::default(),
            buffers: &[
                w::VertexBufferLayout {
                    array_stride: 24,
                    step_mode: w::VertexStepMode::Vertex,
                    attributes: &POINT,
                },
                w::VertexBufferLayout {
                    array_stride: 80,
                    step_mode: w::VertexStepMode::Instance,
                    attributes: &INSTANCE,
                },
            ],
        },
        primitive: Default::default(),
        depth_stencil: Some(w::DepthStencilState {
            format: DEPTH,
            depth_write_enabled: true,
            depth_compare: w::CompareFunction::Less,
            stencil: Default::default(),
            bias: if shadow {
                w::DepthBiasState {
                    constant: 2,
                    slope_scale: 1.8,
                    clamp: 0.,
                }
            } else {
                Default::default()
            },
        }),
        multisample: w::MultisampleState {
            count: if shadow { 1 } else { SAMPLES },
            ..Default::default()
        },
        fragment: (!shadow).then_some(w::FragmentState {
            module: shader,
            entry_point: Some("shade"),
            targets: &targets,
            compilation_options: Default::default(),
        }),
        multiview: None,
        cache: None,
    })
}
impl Renderer {
    pub(super) fn new(view: &View) -> Result<Self, String> {
        let instance = w::Instance::default();
        let adapter = pollster::block_on(instance.request_adapter(&w::RequestAdapterOptions {
            power_preference: w::PowerPreference::HighPerformance,
            ..Default::default()
        }))
        .ok_or("No graphics adapter")?;
        let info = adapter.get_info();
        if info.device_type == w::DeviceType::Cpu {
            return Err("Only a software graphics adapter was found".into());
        }
        for format in [FORMAT, DEPTH] {
            if !adapter
                .get_texture_format_features(format)
                .flags
                .sample_count_supported(SAMPLES)
            {
                return Err("4x multisampling unavailable".into());
            }
        }
        let (device, queue) = pollster::block_on(adapter.request_device(&Default::default(), None))
            .map_err(|e| e.to_string())?;
        device.push_error_scope(w::ErrorFilter::Validation);
        let shader = device.create_shader_module(w::include_wgsl!("preview.wgsl"));
        let light_pipeline = pipeline(&device, &shader, true);
        let camera_pipeline = pipeline(&device, &shader, false);
        if let Some(error) = pollster::block_on(device.pop_error_scope()) {
            return Err(error.to_string());
        }
        let uniform = device.create_buffer(&w::BufferDescriptor {
            label: Some("Shot"),
            size: std::mem::size_of::<Shot>() as u64,
            usage: w::BufferUsages::UNIFORM | w::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let (data, points, faces) = DrawData::new(view)?;
        let shadow_size = w::Extent3d {
            width: SHADOW as u32,
            height: SHADOW as u32,
            depth_or_array_layers: 1,
        };
        let depth = texture(
            &device,
            DEPTH,
            shadow_size,
            1,
            w::TextureUsages::TEXTURE_BINDING,
        )
        .create_view(&Default::default());
        let sampler = device.create_sampler(&w::SamplerDescriptor {
            compare: Some(w::CompareFunction::LessEqual),
            mag_filter: w::FilterMode::Linear,
            min_filter: w::FilterMode::Linear,
            ..Default::default()
        });
        let binding = w::BindGroupEntry {
            binding: 0,
            resource: uniform.as_entire_binding(),
        };
        let camera_group = device.create_bind_group(&w::BindGroupDescriptor {
            label: None,
            layout: &camera_pipeline.get_bind_group_layout(0),
            entries: &[
                binding.clone(),
                w::BindGroupEntry {
                    binding: 1,
                    resource: w::BindingResource::TextureView(&depth),
                },
                w::BindGroupEntry {
                    binding: 2,
                    resource: w::BindingResource::Sampler(&sampler),
                },
            ],
        });
        let light_group = device.create_bind_group(&w::BindGroupDescriptor {
            label: None,
            layout: &light_pipeline.get_bind_group_layout(0),
            entries: &[binding],
        });
        let light = Pass {
            pipeline: light_pipeline,
            group: light_group,
            depth,
        };
        let camera = Pass {
            pipeline: camera_pipeline,
            group: camera_group,
            depth: texture(&device, DEPTH, SIZE, SAMPLES, w::TextureUsages::empty())
                .create_view(&Default::default()),
        };
        let color = texture(&device, FORMAT, SIZE, SAMPLES, w::TextureUsages::empty())
            .create_view(&Default::default());
        let output = texture(
            &device,
            FORMAT,
            SIZE,
            1,
            w::TextureUsages::COPY_SRC | w::TextureUsages::COPY_DST,
        );
        let resolve = output.create_view(&Default::default());
        let readback = device.create_buffer(&w::BufferDescriptor {
            label: Some("Window pixels"),
            size: (WIDTH * HEIGHT * 4) as u64,
            usage: w::BufferUsages::COPY_DST | w::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let upload = |contents: &[u8], usage| {
            device.create_buffer_init(&w::util::BufferInitDescriptor {
                label: None,
                contents,
                usage,
            })
        };
        let vertices = upload(cast_slice(&points), w::BufferUsages::VERTEX);
        let indices = upload(cast_slice(&faces), w::BufferUsages::INDEX);
        let instances = upload(
            cast_slice(&data.rows),
            w::BufferUsages::VERTEX | w::BufferUsages::COPY_DST,
        );
        eprintln!(
            "Agentic3D viewport: {:?} on {}, instances={}, mesh batches={}",
            info.backend,
            info.name,
            data.rows.len(),
            data.batches.len()
        );
        Ok(Self {
            presenter: None,
            instance,
            adapter,
            device,
            queue,
            camera,
            light,
            vertices,
            indices,
            instances,
            data,
            uniform,
            color,
            output,
            resolve,
            readback,
        })
    }
    pub(super) unsafe fn attach(&mut self, window: &minifb::Window) -> Result<(), String> {
        self.presenter = Some(unsafe { Presenter::new(self, window) }?);
        Ok(())
    }
    pub(super) fn draw(
        &mut self,
        center: [f64; 3],
        transforms: &[Option<Pose>],
        pixels: &mut [u32],
        hud_changed: bool,
        capture: bool,
    ) -> Result<(), String> {
        self.data.update(center, transforms);
        self.queue
            .write_buffer(&self.uniform, 0, cast_slice(&self.data.shot));
        self.queue
            .write_buffer(&self.instances, 0, cast_slice(&self.data.rows));
        let mut encoder = self.device.create_command_encoder(&Default::default());
        let frame = match &mut self.presenter {
            Some(presenter) => presenter.acquire(&self.device)?,
            None => None,
        };
        // Resolve MSAA straight into the drawable. When surface capture is
        // unsupported, use the offscreen target just for the requested PNG.
        let drawable = frame
            .as_ref()
            .map(|f| &f.texture)
            .filter(|t| !capture || t.usage().contains(w::TextureUsages::COPY_SRC));
        let target = drawable.unwrap_or(&self.output);
        let surface_view = drawable.map(|t| t.create_view(&Default::default()));
        let colors = [Some(w::RenderPassColorAttachment {
            view: &self.color,
            resolve_target: Some(surface_view.as_ref().unwrap_or(&self.resolve)),
            ops: w::Operations {
                load: w::LoadOp::Clear(w::Color {
                    r: 11. / 255.,
                    g: 20. / 255.,
                    b: 34. / 255.,
                    a: 1.,
                }),
                store: w::StoreOp::Discard,
            },
        })];
        for (stage, attachments) in [(&self.light, &[][..]), (&self.camera, &colors[..])] {
            let mut pass = encoder.begin_render_pass(&w::RenderPassDescriptor {
                label: None,
                color_attachments: attachments,
                depth_stencil_attachment: Some(w::RenderPassDepthStencilAttachment {
                    view: &stage.depth,
                    depth_ops: Some(w::Operations {
                        load: w::LoadOp::Clear(1.),
                        store: w::StoreOp::Store,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&stage.pipeline);
            pass.set_bind_group(0, &stage.group, &[]);
            pass.set_vertex_buffer(0, self.vertices.slice(..));
            pass.set_vertex_buffer(1, self.instances.slice(..));
            pass.set_index_buffer(self.indices.slice(..), w::IndexFormat::Uint32);
            for &[first, end, start, limit] in &self.data.draws {
                pass.draw_indexed(first..end, 0, start..limit);
            }
        }
        if let Some(presenter) = &mut self.presenter {
            presenter.overlay(
                &self.queue,
                &mut encoder,
                target,
                hud_changed.then_some(pixels),
            );
            if let Some(f) = frame.as_ref().filter(|_| drawable.is_none()) {
                encoder.copy_texture_to_texture(
                    target.as_image_copy(),
                    f.texture.as_image_copy(),
                    SIZE,
                );
            }
        }
        let read = self.presenter.is_none() || capture;
        if read {
            encoder.copy_texture_to_buffer(
                target.as_image_copy(),
                w::TexelCopyBufferInfo {
                    buffer: &self.readback,
                    layout: w::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(WIDTH as u32 * 4),
                        rows_per_image: None,
                    },
                },
                SIZE,
            );
        }
        drop(surface_view);
        self.queue.submit([encoder.finish()]);
        if let Some(target) = frame {
            target.present();
        }
        if !read {
            return Ok(());
        }
        if self.presenter.is_some() {
            eprintln!("Agentic3D presentation: capture readback");
        }
        let slice = self.readback.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(w::MapMode::Read, move |result| {
            let _ = tx.send(result);
        });
        self.device.poll(w::Maintain::Wait);
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        {
            let bytes = slice.get_mapped_range();
            for (out, &bgra) in pixels.iter_mut().zip(cast_slice::<u8, u32>(&bytes)) {
                *out = u32::from_le(bgra) & 0xffffff;
            }
        }
        self.readback.unmap();
        Ok(())
    }
}
