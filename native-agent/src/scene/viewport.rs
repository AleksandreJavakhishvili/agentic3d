//! Fixed-camera orthographic preview. Meshes and world transforms are
//! shared with the offline renderer. Only the lighting and raster pass differ.
#[cfg(any(feature = "gpu", target_arch = "wasm32"))]
mod draw_data;
#[cfg(feature = "gpu")]
mod gpu;
use super::{
    asset::{cross, unit},
    color, evaluate,
    projection::{basis, fill_normals},
    world_pose, Frame, Pose, Scene, Vector,
};
use crate::display::srgb;
use crate::scene::dot;
use agentic3d_rigid::world::World;

pub(super) const WIDTH: usize = 960;
pub(super) const HEIGHT: usize = 640;
pub(super) const HEADER: usize = 64;
pub(super) const FOOTER: usize = 54;
const SHADOW: usize = 512;
const MAX_LIGHTS: usize = 32;
// Compress highlights smoothly without clipping individual channels.
fn display(x: f64) -> Result<f64, String> {
    let excess = (x - 0.5).max(0.);
    Ok(srgb(x.min(0.5) + excess / (1. + 2. * excess))? as f64)
}
struct Directional {
    direction: Vector,
    half: Vector,
    rgb: Vector,
}
struct Projection {
    axes: [Vector; 3],
    center: Vector,
    scale: f64,
    width: usize,
    height: usize,
}
impl Projection {
    fn project(&self, p: Vector) -> Vector {
        let delta = std::array::from_fn(|k| p[k] - self.center[k]);
        let [x, y, z] = self.axes.map(|a| dot(delta, a) * self.scale);
        [self.width as f64 * 0.5 + x, self.height as f64 * 0.5 - y, z]
    }
}
#[derive(Clone, Copy)]
struct Vertex {
    screen: Vector,
    shadow: Vector,
    rgb: Vector,
    shaded: Vector,
}
pub(super) struct View<'a> {
    #[cfg(feature = "gpu")]
    gpu: Option<gpu::Renderer>,
    transforms: Vec<Option<Pose>>,
    frame: Frame<'a>,
    scene: &'a Scene,
    camera: Projection,
    light: Projection,
    lights: Vec<Directional>,
    depth: Vec<f64>,
    shadow: Vec<f64>,
    pub pixels: Vec<u32>,
    vertices: Vec<Vertex>,
    indices: Vec<[usize; 3]>,
}
impl<'a> View<'a> {
    #[cfg(feature = "desktop")]
    pub fn player(scene: &'a Scene) -> Result<Self, String> {
        let mode = std::env::var("AGENTIC3D_VIEWPORT").unwrap_or_else(|_| "auto".into());
        Self::with_mode(scene, &mode)
    }
    #[cfg(feature = "desktop")]
    pub fn with_mode(scene: &'a Scene, mode: &str) -> Result<Self, String> {
        if !matches!(mode, "auto" | "cpu" | "gpu") {
            return Err("Expected AGENTIC3D_VIEWPORT=auto, gpu or cpu".into());
        }
        #[cfg(not(feature = "gpu"))]
        if mode == "gpu" {
            return Err("Rebuild with --features gpu".into());
        }
        #[cfg(feature = "gpu")]
        if mode != "cpu" {
            let mut view = Self::prepare(scene)?;
            match gpu::Renderer::new(&view) {
                Ok(renderer) => {
                    view.gpu = Some(renderer);
                    return Ok(view);
                }
                Err(e) if mode == "auto" => eprintln!("GPU unavailable ({e}), falling back to CPU"),
                Err(e) => return Err(e),
            }
            view.cpu_buffers();
            return Ok(view);
        }
        Self::new(scene)
    }
    fn cpu_buffers(&mut self) {
        eprintln!("Agentic3D viewport: CPU");
        self.depth.resize(WIDTH * HEIGHT, 0.);
        self.shadow.resize(SHADOW * SHADOW, 0.);
    }
    pub fn new(scene: &'a Scene) -> Result<Self, String> {
        let mut view = Self::prepare(scene)?;
        view.cpu_buffers();
        Ok(view)
    }
    fn prepare(scene: &'a Scene) -> Result<Self, String> {
        let mut frame = evaluate(scene, None)?;
        let mut triangles = 0;
        let mut vertices = 0;
        for part in &frame.instances {
            let mesh = &frame.meshes[&part.mesh];
            triangles += mesh.indices.len() / 3;
            vertices += mesh.positions.len();
        }
        if triangles > 500000 || vertices > 1000000 {
            return Err("Desktop preview exceeds mesh budget".into());
        }
        for mesh in frame.meshes.values_mut() {
            fill_normals(mesh);
        }
        let c = &scene.camera.0;
        let camera = Projection {
            axes: basis(c.eye, c.target, 0.)?,
            center: c.target,
            scale: HEIGHT as f64 / c.span,
            width: WIDTH,
            height: HEIGHT,
        };
        // Stable order resolves power ties by name. Only the key casts shadows.
        let mut sources: Vec<_> = scene.lights.values().filter(|l| l.power > 0.).collect();
        sources.sort_by(|a, b| b.power.total_cmp(&a.power));
        if sources.len() > MAX_LIGHTS {
            return Err(format!(
                "Desktop preview supports up to {MAX_LIGHTS} active lights"
            ));
        }
        let mut axes = basis([-1., -1., 2.], [0.; 3], 0.)?;
        let mut lights = Vec::new();
        let mut add = |forward: Vector, rgb: Vector| {
            let direction = forward.map(|x| -x);
            let half =
                unit(std::array::from_fn(|k| direction[k] - camera.axes[2][k])).unwrap_or_default();
            lights.push(Directional {
                direction,
                half,
                rgb,
            });
        };
        if scene.lights.is_empty() {
            add(axes[2], [1.; 3]);
        }
        for (i, l) in sources.into_iter().enumerate() {
            let frame = basis(l.position, l.target, l.roll)?;
            if i == 0 {
                axes = frame;
            }
            let strength = (l.power / 4000.).sqrt().min(3.);
            let [r, g, b, _] = color(&l.color)?;
            add(frame[2], [r, g, b].map(|x| x * strength));
        }
        // Limit total directional irradiance in the preview. Area-source
        // powers can be much higher than the corresponding distant lights.
        let budget: f64 = lights
            .iter()
            .map(|l| l.rgb.into_iter().fold(0., f64::max))
            .sum();
        if budget > 2. {
            for light in &mut lights {
                light.rgb = light.rgb.map(|x| x * (2. / budget));
            }
        }
        let light = Projection {
            axes,
            center: c.target,
            scale: SHADOW as f64 / (c.span * 2.),
            width: SHADOW,
            height: SHADOW,
        };
        Ok(Self {
            scene,
            #[cfg(feature = "gpu")]
            gpu: None,
            transforms: Vec::with_capacity(frame.instances.len()),
            frame,
            camera,
            light,
            lights,
            depth: Vec::new(),
            shadow: Vec::new(),
            pixels: vec![0; WIDTH * HEIGHT],
            vertices: Vec::new(),
            indices: Vec::new(),
        })
    }
    /// Safety: the window must remain alive until this view drops.
    #[cfg(feature = "desktop")]
    pub unsafe fn attach(&mut self, window: &minifb::Window) -> Result<bool, String> {
        let mode = std::env::var("AGENTIC3D_PRESENT").unwrap_or_else(|_| "auto".into());
        if mode == "readback" {
            return Ok(false);
        }
        if !matches!(mode.as_str(), "auto" | "direct") {
            return Err("Expected AGENTIC3D_PRESENT=auto, direct or readback".into());
        }
        #[cfg(not(feature = "gpu"))]
        {
            let _ = window;
            if mode == "direct" {
                return Err("Direct presentation requires --features gpu".into());
            }
            Ok(false)
        }
        #[cfg(feature = "gpu")]
        {
            let result = match self.gpu.as_mut() {
                Some(gpu) => unsafe { gpu.attach(window) },
                None if mode == "auto" => return Ok(false),
                None => Err("Direct presentation requires a hardware GPU".into()),
            };
            match result {
                Ok(()) => {
                    eprintln!("Agentic3D presentation: direct");
                    Ok(true)
                }
                Err(e) if mode == "auto" => {
                    eprintln!("Direct presentation unavailable ({e}), using readback");
                    Ok(false)
                }
                Err(e) => Err(e),
            }
        }
    }
    #[cfg(all(test, feature = "desktop"))]
    pub fn draw(&mut self, names: &[&'a str], world: &World) -> Result<(), String> {
        self.frame(names, world, &Default::default(), false, true)
    }
    pub fn set_target(&mut self, target: Vector) {
        self.camera.center = target;
        self.light.center = target;
    }
    fn poses(
        &mut self,
        names: &[&'a str],
        world: &World,
        hidden: &indexmap::IndexSet<&str>,
    ) -> Result<(), String> {
        let mut poses = super::physics::body_poses(names, world);
        self.transforms.clear();
        for part in &self.frame.instances {
            self.transforms
                .push(if hidden.contains(part.name.as_ref()) {
                    None
                } else {
                    Some(world_pose(&part.name, &self.scene.parts, &mut poses)?)
                });
        }

        Ok(())
    }
    pub fn frame(
        &mut self,
        names: &[&'a str],
        world: &World,
        hidden: &indexmap::IndexSet<&str>,
        hud_changed: bool,
        capture: bool,
    ) -> Result<(), String> {
        #[cfg(not(feature = "gpu"))]
        let _ = (hud_changed, capture);
        self.vertices.clear();
        self.indices.clear();
        self.poses(names, world, hidden)?;
        #[cfg(feature = "gpu")]
        if let Some(renderer) = &mut self.gpu {
            return renderer.draw(
                self.camera.center,
                &self.transforms,
                &mut self.pixels,
                hud_changed,
                capture,
            );
        }
        let exposure = self.scene.exposure.exp2();
        for (part, &pose) in self.frame.instances.iter().zip(&self.transforms) {
            let Some(pose) = pose else { continue };
            let mesh = &self.frame.meshes[&part.mesh];
            let mat = &self.scene.materials[part.material];
            let [r, g, b, _] = color(&mat.color)?;
            let base = [r, g, b];
            let start = self.vertices.len();
            for i in 0..mesh.positions.len() {
                let (p, n) = mesh.vertex_world(i, pose, part.dimensions);
                let mut lit = base.map(|v| v * (0.28 + 0.1 * n[2]));
                let mut key = [0.; 3];
                for (index, l) in self.lights.iter().enumerate() {
                    let diffuse = dot(n, l.direction);
                    if diffuse <= 0. {
                        continue;
                    }
                    let spec = dot(n, l.half).max(0.).powf(8. + 80. * (1. - mat.roughness))
                        * if mat.kind == "metal" { 0.5 } else { 0.06 };
                    for k in 0..3 {
                        let contribution = (base[k] * 0.83 * diffuse + spec) * l.rgb[k];
                        if index == 0 {
                            key[k] = contribution;
                        }
                        lit[k] += contribution;
                    }
                }
                // Cache both endpoints so the raster loop only blends display colors.
                let mut rgb = [0.; 3];
                let mut shaded = [0.; 3];
                for k in 0..3 {
                    rgb[k] = display(lit[k] * exposure)?;
                    shaded[k] = display((lit[k] - key[k]).max(0.) * exposure)?;
                }
                self.vertices.push(Vertex {
                    screen: self.camera.project(p),
                    shadow: self.light.project(p),
                    rgb,
                    shaded,
                });
            }
            for t in mesh.indices.chunks_exact(3) {
                self.indices
                    .push([t[0], t[1], t[2]].map(|i| start + i as usize));
            }
        }
        self.shadow.fill(f64::INFINITY);
        self.depth.fill(f64::INFINITY);
        self.pixels.fill(0x0b1422);
        for &ids in &self.indices {
            raster(
                &self.light,
                ids.map(|i| self.vertices[i].shadow),
                &mut self.shadow,
                |_, _| {},
            );
        }
        for &ids in &self.indices {
            let v = ids.map(|i| self.vertices[i]);
            // Compare each shadow tap to the receiver plane at the sample
            // center. A fixed bias alone leaves stripes on oblique surfaces.
            let [nx, ny, nz] = cross(v[0].shadow, v[1].shadow, v[2].shadow);
            let slope = if nz.abs() > 1e-9 {
                [-nx / nz, -ny / nz]
            } else {
                [0.; 2]
            };

            raster(
                &self.camera,
                v.map(|a| a.screen),
                &mut self.depth,
                |idx, w| {
                    let interpolate = |a: Vector, b: Vector, c: Vector| -> Vector {
                        std::array::from_fn(|k| a[k] * w[0] + b[k] * w[1] + c[k] * w[2])
                    };
                    let [x, y, z] = interpolate(v[0].shadow, v[1].shadow, v[2].shadow);
                    let mut occlusion = 0.;
                    if x >= 1. && y >= 1. && x < (SHADOW - 1) as f64 && y < (SHADOW - 1) as f64 {
                        for row in y as usize - 1..=y as usize + 1 {
                            let row_z = z + slope[1] * (row as f64 + 0.5 - y);
                            for col in x as usize - 1..=x as usize + 1 {
                                let receiver = row_z + slope[0] * (col as f64 + 0.5 - x);
                                if receiver > self.shadow[row * SHADOW + col] + 0.03 {
                                    occlusion += 1. / 9.;
                                }
                            }
                        }
                    }
                    let mut rgb = interpolate(v[0].rgb, v[1].rgb, v[2].rgb);
                    if occlusion > 0. {
                        let shaded = interpolate(v[0].shaded, v[1].shaded, v[2].shaded);
                        for k in 0..3 {
                            rgb[k] += (shaded[k] - rgb[k]) * occlusion;
                        }
                    }
                    let [r, g, b] = rgb.map(|c| c.round() as u32);
                    self.pixels[idx] = (r << 16) | (g << 8) | b;
                },
            );
        }
        Ok(())
    }
}

// Orthographic projection preserves barycentric weights in screen space.
fn raster(
    view: &Projection,
    [a, b, c]: [Vector; 3],
    depth: &mut [f64],
    mut write: impl FnMut(usize, Vector),
) {
    let det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if det.abs() < 1e-10 {
        return;
    }
    let bound = |k: usize, max: usize| {
        (a[k].min(b[k]).min(c[k]) as usize)..(a[k].max(b[k]).max(c[k]).ceil() as usize).min(max)
    };
    for y in bound(1, view.height) {
        let dy = y as f64 + 0.5 - c[1];
        for x in bound(0, view.width) {
            let dx = x as f64 + 0.5 - c[0];
            let u = ((b[1] - c[1]) * dx + (c[0] - b[0]) * dy) / det;
            let v = ((c[1] - a[1]) * dx + (a[0] - c[0]) * dy) / det;
            let w = 1. - u - v;
            if u.min(v).min(w) < -1e-9 {
                continue;
            }
            let z = u * a[2] + v * b[2] + w * c[2];
            let idx = y * view.width + x;
            if z < depth[idx] {
                depth[idx] = z;
                write(idx, [u, v, w]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn depth_clipping_and_reversed_winding() {
        let projection = Projection {
            axes: [[0.; 3]; 3],
            center: [0.; 3],
            scale: 1.,
            width: 4,
            height: 4,
        };
        let mut depth = [f64::INFINITY; 16];
        let mut pixels = [0; 16];
        for (z, tag) in [(4., 1), (1., 2), (3., 3)] {
            let mut triangle = [[-1., -1., z], [4., -1., z], [-1., 4., z]];
            if tag == 2 {
                triangle.reverse();
            }
            raster(&projection, triangle, &mut depth, |i, w| {
                assert!((w.iter().sum::<f64>() - 1.).abs() < 1e-12);
                pixels[i] = tag;
            });
        }
        assert_eq!(pixels[0], 2);
        assert_eq!(pixels[15], 0);
        raster(&projection, [[1.; 3]; 3], &mut depth, |_, _| {
            panic!("degenerate triangle")
        });
    }
}

#[cfg(target_arch = "wasm32")]
pub(super) struct WebBuffers {
    data: draw_data::DrawData,
    points: Vec<[[f32; 3]; 2]>,
    faces: Vec<u32>,
}
#[cfg(target_arch = "wasm32")]
impl WebBuffers {
    pub fn new(view: &View) -> Result<Box<Self>, String> {
        let (data, points, faces) = draw_data::DrawData::new(view)?;
        Ok(Box::new(Self {
            data,
            points,
            faces,
        }))
    }
    // The draw list has capacity for one range per instance. Its pointer,
    // the uniform in this box and the instance allocation never move.
    pub fn layout(&self) -> serde_json::Value {
        fn buffer<T>(values: &[T]) -> [usize; 2] {
            [values.as_ptr() as usize, std::mem::size_of_val(values)]
        }
        serde_json::json!({
            "vertices":buffer(&self.points),"indices":buffer(&self.faces),
            "instances":buffer(&self.data.rows),"uniform":buffer(&self.data.shot),
            "draws":self.data.draws.as_ptr() as usize,"shadow":SHADOW,"header":HEADER,"footer":FOOTER,
            "shader":include_str!("viewport/preview.wgsl")
        })
    }
    pub fn update<'a>(
        &mut self,
        view: &mut View<'a>,
        names: &[&'a str],
        world: &World,
        hidden: &indexmap::IndexSet<&str>,
    ) -> Result<usize, String> {
        self.points = Vec::new();
        self.faces = Vec::new();
        view.poses(names, world, hidden)?;
        self.data.update(view.camera.center, &view.transforms);
        Ok(self.data.draws.len())
    }
}
