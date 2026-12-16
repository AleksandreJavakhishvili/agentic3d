//! Optional native desktop front end. Input is sampled on the fixed simulation
//! clock. The display can skip frames without changing recorded commands.
use super::{duration, load, Axes, Object, Session, Value};
use crate::scene::viewport::{View, FOOTER, HEADER, HEIGHT, WIDTH};
use font8x8::{UnicodeFonts, BASIC_FONTS};
use minifb::{Key, KeyRepeat, Window, WindowOptions};
use std::{fs, io::BufWriter, path::PathBuf, time::Instant};

pub(crate) fn bundled() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    if dir.file_name()? != "MacOS" || dir.parent()?.file_name()? != "Contents" {
        return None;
    }
    let file = dir.parent()?.join("Resources/game.json");
    file.is_file().then_some(file)
}
fn read(path: PathBuf) -> Result<Value, String> {
    let file = fs::File::open(&path).map_err(|e| format!("{}: {e}", path.display()))?;
    if file.metadata().map_err(|e| e.to_string())?.len() > crate::MAX_SOURCE as u64 {
        return Err("Game file exceeds 32 MB".into());
    }
    serde_json::from_reader(std::io::BufReader::new(file)).map_err(|e| e.to_string())
}
fn text(pixels: &mut [u32], x: usize, y: usize, scale: usize, color: u32, message: &str) {
    for (i, ch) in message.chars().enumerate() {
        let left = x + i * 9 * scale;
        if left + 8 * scale > WIDTH || y + 8 * scale > HEIGHT {
            break;
        }
        let glyph = BASIC_FONTS
            .get(ch)
            .unwrap_or_else(|| BASIC_FONTS.get('?').unwrap());
        for (j, bits) in glyph.iter().enumerate() {
            for k in 0..8 {
                if bits & (1 << k) == 0 {
                    continue;
                }
                for r in 0..scale {
                    let offset = (y + j * scale + r) * WIDTH + left + k * scale;
                    pixels[offset..offset + scale].fill(color);
                }
            }
        }
    }
}
fn hud(pixels: &mut [u32], name: &str, s: &Session, paused: bool) {
    let (state, color) = match s.status {
        "won" => ("WON", 0x65e7c3),
        "lost" => ("LOST", 0xff816f),
        _ if paused => ("PAUSED", 0xffcf69),
        _ => ("LIVE", 0x65e7c3),
    };
    pixels[..WIDTH * HEADER].fill(0x101e30);
    pixels[WIDTH * (HEIGHT - FOOTER)..].fill(0x101e30);
    text(
        pixels,
        28,
        24,
        2,
        0xf3f7ff,
        &name.chars().take(28).collect::<String>(),
    );
    text(pixels, 565, 24, 2, color, state);
    text(
        pixels,
        710,
        28,
        1,
        0xb6cbe2,
        &format!("SCORE  {} / {}", s.state.score, s.game.goal),
    );
    let mut remaining = s.game.instructions.trim();
    let mut y = if remaining.chars().count() <= 67 {
        HEIGHT - 33
    } else {
        HEIGHT - 46
    };
    while !remaining.is_empty() {
        let end = remaining
            .char_indices()
            .nth(67)
            .map_or(remaining.len(), |(idx, _)| {
                // Keep at least 60 characters per full line so 180 fit the footer.
                remaining[..idx]
                    .char_indices()
                    .skip(60)
                    .filter(|(_, c)| c.is_whitespace())
                    .last()
                    .map_or(idx, |(i, _)| i)
            });
        text(pixels, 28, y, 1, 0xd1e3f6, &remaining[..end]);
        remaining = remaining[end..].trim_start();
        y += 15;
    }
    text(
        pixels,
        655,
        HEIGHT - 33,
        1,
        0x94b1d1,
        "P  PAUSE   R  RESET   ESC  EXIT",
    );
}
fn capture(path: &str, pixels: &[u32]) -> Result<(), String> {
    let out = fs::File::create_new(path).map_err(|e| format!("{path}: {e}"))?;
    let mut encoder = png::Encoder::new(BufWriter::new(out), WIDTH as u32, HEIGHT as u32);
    encoder.set_color(png::ColorType::Rgb);
    let mut w = encoder.write_header().map_err(|e| e.to_string())?;
    let rgb: Vec<_> = pixels
        .iter()
        .flat_map(|v| [(v >> 16) as u8, (v >> 8) as u8, *v as u8])
        .collect();
    w.write_image_data(&rgb).map_err(|e| e.to_string())?;
    w.finish().map_err(|e| e.to_string())
}
fn axis(window: &Window, negative: [Key; 2], positive: [Key; 2]) -> f64 {
    let pressed = |keys: [Key; 2]| keys.into_iter().any(|k| window.is_key_down(k)) as u8 as f64;
    pressed(positive) - pressed(negative)
}
pub(crate) fn launch(args: &[String]) -> Result<(), String> {
    let (source, revision, rest) = if args.first().is_some_and(|s| s == "--revision") {
        let id = args
            .get(1)
            .and_then(|v| v.parse::<i64>().ok())
            .filter(|id| (1..=9007199254740991).contains(id))
            .ok_or("Expected positive revision number")?;
        (
            crate::project::revision_scene(id).map_err(|e| e.to_string())?,
            Some(id),
            &args[2..],
        )
    } else {
        let path = args
            .first()
            .map(PathBuf::from)
            .or_else(bundled)
            .ok_or("Missing game path")?;
        (read(path)?, None, args.get(1..).unwrap_or_default())
    };
    if rest.len() > 2 {
        return Err(
            "Use play SCENE [RECORDING [PNG]] or play --revision ID [RECORDING [PNG]]".into(),
        );
    }
    let (scene, game) = load(source)?;
    let mut commands = Vec::new();
    if let Some(file) = rest.first() {
        let recording = read(file.into())?;
        let inputs: Vec<Object<Axes>> =
            serde_json::from_value(recording["inputs"].clone()).map_err(|e| e.to_string())?;
        if !(1..=10000).contains(&duration(&inputs)?) {
            return Err("Expected 1..10000 ticks".into());
        }
        for Object(input) in inputs {
            commands.resize(
                commands.len() + input.ticks as usize,
                (input.axes()?, input.action),
            );
        }
    }
    let steps = commands.len().max(1) as u64;
    let mut session = Session::new(&scene, &game, steps)?;
    let mut window = Window::new(&scene.name, WIDTH, HEIGHT, WindowOptions::default())
        .map_err(|e| e.to_string())?;
    // SAFETY: the view is local, declared after the window (drops first),
    // and the window is never moved out or replaced during the session.
    let mut view = View::player(&scene)?;
    let direct = unsafe { view.attach(&window) }?;
    let mut previous_hud = None;
    window.set_target_fps(60);
    let mut last = Instant::now();
    let dt = session.run.config.dt;
    let mut elapsed = 0.;
    let mut paused = false;
    let mut edge = false;
    while window.is_open() && !window.is_key_down(Key::Escape) {
        let now = Instant::now();
        // minifb 0.28 reports both macOS main-window transitions as inactive.
        // Keep manual pause available there.
        let active = cfg!(target_os = "macos") || window.is_active() || !commands.is_empty();
        if window.is_key_pressed(Key::R, KeyRepeat::No) {
            session = Session::new(&scene, &game, steps)?;
            elapsed = 0.;
            paused = false;
            edge = false;
        }
        if window.is_key_pressed(Key::P, KeyRepeat::No) {
            paused = !paused;
        }
        if active && !paused && session.status == "playing" {
            elapsed += now.duration_since(last).as_secs_f64().min(0.1);
            edge |= window.is_key_pressed(Key::Space, KeyRepeat::No);
            let axes = [
                axis(&window, [Key::Left, Key::A], [Key::Right, Key::D]),
                axis(&window, [Key::Down, Key::S], [Key::Up, Key::W]),
            ];
            // Live play has no finite recording duration. Bound work per display
            // frame instead of exhausting the entire replay budget over time.
            if commands.is_empty() {
                session.run.world.stats.substeps = 0;
                session.work = 0;
            }
            while elapsed >= dt && session.status == "playing" {
                let (xy, action) = if commands.is_empty() {
                    (axes, edge || window.is_key_down(Key::Space))
                } else if let Some(&cmd) = commands.get(session.tick as usize) {
                    cmd
                } else {
                    break;
                };
                session.step(xy, action)?;
                edge = false;
                elapsed -= dt;
            }
        } else {
            edge = false;
        }
        last = now;
        let finished =
            !commands.is_empty() && (session.tick == steps || session.status != "playing");
        let key = (session.status, session.state.score, paused || !active);
        let changed = previous_hud != Some(key);
        if direct && changed {
            hud(&mut view.pixels, &scene.name, &session, key.2);
            previous_hud = Some(key);
        }
        if let Some(camera) = &session.camera {
            view.set_target(camera.translate(scene.camera.0.target));
        }
        view.frame(
            &session.run.names,
            &session.run.world,
            &session.hidden(),
            changed,
            finished && rest.len() == 2,
        )?;
        if direct {
            window.update();
        } else {
            hud(&mut view.pixels, &scene.name, &session, key.2);
            window
                .update_with_buffer(&view.pixels, WIDTH, HEIGHT)
                .map_err(|e| e.to_string())?;
        }
        if finished {
            if let Some(path) = rest.get(1) {
                capture(path, &view.pixels)?;
            }
            break;
        }
    }
    if !commands.is_empty() && session.status == "playing" && session.tick < steps {
        return Err("Window closed before playback finished".into());
    }
    let mut report = session.report();
    if let Some(id) = revision {
        report["revision"] = Value::from(id);
    }
    println!("{report}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::physics::replay;
    use serde_json::json;
    #[test]
    fn live_input_reaches_the_recorded_pose_and_restart_restores_pixels() {
        let source: Value =
            serde_json::from_str(include_str!("../../../../../examples/cargo-push.json")).unwrap();
        let expected = replay::play(
            source.clone(),
            &json!({"inputs":[{"x":1,"y":0,"ticks":240}]}),
        )
        .unwrap();
        let (scene, game) = load(source).unwrap();
        let mut session = Session::new(&scene, &game, 1).unwrap();
        let mut view = View::new(&scene).unwrap();
        view.draw(&session.run.names, &session.run.world).unwrap();
        let start = view.pixels.clone();
        let tug = HEIGHT / 2 * WIDTH + 305;
        let red = |color: u32| color >> 16;
        assert!(red(start[tug]) > 180);
        for _ in 0..240 {
            session.step([1., 0.], false).unwrap();
        }
        assert_eq!(session.report(), expected);
        view.draw(&session.run.names, &session.run.world).unwrap();
        assert!(red(view.pixels[tug]) < 80);
        assert!(red(view.pixels[HEIGHT / 2 * WIDTH + 605]) > 180);
        let reset = Session::new(&scene, &game, 1).unwrap();
        view.draw(&reset.run.names, &reset.run.world).unwrap();
        assert_eq!(reset.tick, 0);
        assert!(reset.events.history.is_empty());
        assert!(start == view.pixels);
    }

    #[test]
    fn hidden_instances_leave_both_passes_and_camera_moves_the_frame() {
        let source: Value =
            serde_json::from_str(include_str!("../../../../../examples/cargo-push.json")).unwrap();
        let (scene, game) = load(source).unwrap();
        let s = Session::new(&scene, &game, 1).unwrap();
        let mut view = View::new(&scene).unwrap();
        check_visibility(&mut view, &s);
    }
    fn check_visibility<'a>(view: &mut View<'a>, s: &Session<'a>) {
        let mut capture = |center, hidden| {
            view.set_target(center);
            view.frame(&s.run.names, &s.run.world, &hidden, false, true)
                .unwrap();
            view.pixels.clone()
        };
        let start = capture([0.; 3], Default::default());
        let hidden = capture([0.; 3], indexmap::IndexSet::from(["tug"]));
        let followed = capture([-40., 0., 4.], Default::default());
        let red = |p: u32| p >> 16;
        let tug = HEIGHT / 2 * WIDTH + 305;
        assert!(red(start[tug]) > 160 && red(hidden[tug]) < 100);
        assert!(red(followed[HEIGHT / 2 * WIDTH + WIDTH / 2]) > 160);
        assert!(start == capture([0.; 3], Default::default()));
    }
    fn blue_fill(power: u32) -> Value {
        json!({"position":[50,30,100],"power":power,"size":50,"color":"#0000ff"})
    }
    #[test]
    fn fill_preserves_other_channels_and_lights_key_shadows() {
        let mut source: Value =
            serde_json::from_str(include_str!("../../../../../examples/cargo-push.json")).unwrap();
        let render = |source: &Value| {
            let (scene, game) = load(source.clone()).unwrap();
            let session = Session::new(&scene, &game, 1).unwrap();
            let mut view = View::new(&scene).unwrap();
            view.draw(&session.run.names, &session.run.world).unwrap();
            view.pixels
        };
        let key = render(&source);
        source["lights"]["fill"] = blue_fill(0);
        assert!(key == render(&source));
        source["lights"]["fill"] = blue_fill(2500);
        let both = render(&source);
        source["lights"]["key"]["power"] = json!(0);
        source["lights"]["fill"] = blue_fill(0);
        let ambient = render(&source);
        let mut in_shadow = 0;
        let mut in_light = 0;
        for ((a, b), c) in key.into_iter().zip(both).zip(ambient) {
            assert_eq!(a >> 8, b >> 8);
            if (b & 255) > (a & 255) + 10 {
                if a == c {
                    in_shadow += 1;
                } else {
                    in_light += 1;
                }
            }
        }
        assert!(
            in_shadow > 100 && in_light > 10000,
            "{in_shadow} {in_light}"
        );
    }

    #[cfg(feature = "gpu")]
    #[test]
    #[ignore = "requires a hardware graphics adapter"]
    fn compare_viewports() {
        for count in [0, 96] {
            let mut source: Value =
                serde_json::from_str(include_str!("../../../../../examples/cargo-push.json"))
                    .unwrap();
            if count > 0 {
                source["lights"]["fill"] = blue_fill(2500);
            }
            for i in 0..count {
                let x = (i % 16) as f64 * 7.5 - 56.25;
                let y = if i < 48 { -25. } else { 13. } + ((i / 16) % 3) as f64 * 6.;
                source["parts"][format!("bead{i}")] = json!({"shape":"sphere","dimensions":[5,5,5],"material":"brass","position":[x,y,2.5]});
            }
            let (scene, game) = load(source).unwrap();
            let mut session = Session::new(&scene, &game, 165).unwrap();
            let mut cpu = View::new(&scene).unwrap();
            let mut gpu = View::with_mode(&scene, "gpu").unwrap();
            if count == 0 {
                check_visibility(&mut gpu, &session);
            }
            let mut timings = [Vec::new(), Vec::new()];
            let mut worst = 0f64;
            for sample in 0..=33 {
                if sample > 0 {
                    for _ in 0..5 {
                        session.step([1., 0.], false).unwrap();
                    }
                }
                for i in [sample % 2, 1 - sample % 2] {
                    let view = if i == 0 { &mut cpu } else { &mut gpu };
                    let start = Instant::now();
                    view.draw(&session.run.names, &session.run.world).unwrap();
                    if sample != 0 {
                        timings[i].push(start.elapsed().as_secs_f64() * 1e3);
                    }
                }
                let mut error = 0u64;
                let mut visible = 0;
                for (&a, &b) in cpu.pixels.iter().zip(&gpu.pixels) {
                    if a == 0x0b1422 && b == a {
                        continue;
                    }
                    visible += 1;
                    for shift in [0, 8, 16] {
                        error += ((a >> shift) & 255u32).abs_diff((b >> shift) & 255u32) as u64;
                    }
                }
                assert!(visible > 100000);
                worst = worst.max(error as f64 / (3. * visible as f64));
            }
            let [cpu_ms, gpu_ms] = timings.map(|mut t| {
                t.sort_by(f64::total_cmp);
                t[t.len() / 2]
            });
            eprintln!("{count} spheres, median CPU {cpu_ms:.3} ms, GPU {gpu_ms:.3} ms, worst foreground RGB MAE {worst:.3}");
            assert!(worst < 5.);
            assert_eq!(session.status, "won");
        }
    }
}
