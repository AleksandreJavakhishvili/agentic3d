//! Optional native desktop front end. Input is sampled on the fixed simulation
//! clock. The display can skip frames without changing recorded commands.
use super::overlay::hud;
use super::{load, tape::Tape, Session, Value};
use crate::scene::viewport::{View, HEIGHT, WIDTH};
use minifb::{Key, KeyRepeat, Window, WindowOptions};
use std::{fs, path::PathBuf, time::Instant};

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
fn axis(window: &Window, negative: [Key; 2], positive: [Key; 2]) -> f64 {
    let pressed = |keys: [Key; 2]| keys.into_iter().any(|k| window.is_key_down(k)) as u8 as f64;
    pressed(positive) - pressed(negative)
}
fn source(args: &[String]) -> Result<(Value, Option<i64>, &[String]), String> {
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
    Ok((source, revision, rest))
}

pub(crate) fn package(args: &[String]) -> Result<(), String> {
    let (source, revision, rest) = source(args)?;
    let [player, output] = rest else {
        return Err("Use package_web SCENE|--revision ID PLAYER.wasm OUTPUT.html".into());
    };
    let html = super::package::build(source, player.as_ref(), None)?.html;
    super::package::write(output.as_ref(), html.as_bytes())?;
    println!(
        "{}",
        serde_json::json!({"path":output,"bytes":html.len(),"revision":revision})
    );
    Ok(())
}

fn save_recording(tape: &Tape, tick: u64, path: Option<PathBuf>) -> Result<PathBuf, String> {
    if tick == 0 {
        return Err("No input ticks yet".into());
    }
    let data = tape.snapshot(tick)?.to_string();
    let file = match path {
        Some(file) => file,
        None => crate::output_dir("recordings", "game")
            .map_err(|e| e.to_string())?
            .join("inputs.json"),
    };
    super::package::write(&file, data.as_bytes())?;
    Ok(file)
}

pub(crate) fn launch(args: &[String]) -> Result<(), String> {
    let (record, args) = match args {
        [flag, path, rest @ ..] if flag == "--record" => (Some(path), rest),
        _ => (None, args),
    };
    let (source, revision, rest) = source(args)?;
    if rest.len() > 2 {
        return Err(
            "Use play SCENE [RECORDING [PNG]] or play --revision ID [RECORDING [PNG]]".into(),
        );
    }
    let (scene, game) = load(source)?;
    let playback = !rest.is_empty();
    let mut tape = if let Some(file) = rest.first() {
        let mut recording = read(file.into())?;
        Tape::parse(serde_json::from_value(recording["inputs"].take()).map_err(|e| e.to_string())?)?
    } else {
        Tape::default()
    };
    let steps = tape.len().max(1);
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
        let active = cfg!(target_os = "macos") || window.is_active() || playback;
        if window.is_key_pressed(Key::R, KeyRepeat::No) {
            session = Session::new(&scene, &game, steps)?;
            if !playback {
                tape = Tape::default();
            }
            elapsed = 0.;
            paused = false;
            edge = false;
        }
        if !playback && window.is_key_pressed(Key::Backspace, KeyRepeat::No) {
            let tick = session
                .tick
                .min(tape.len())
                .saturating_sub((1. / dt).round() as u64);
            match tape.seek(&mut session, tick) {
                Ok(()) => {
                    paused = true;
                    elapsed = 0.;
                    edge = false;
                }
                Err(err) => eprintln!("Cannot rewind: {err}"),
            }
        }
        if !playback && window.is_key_pressed(Key::T, KeyRepeat::No) {
            match save_recording(&tape, session.tick, None) {
                Ok(path) => {
                    window.set_title(&format!("{} - Saved {}", scene.name, path.display()));
                    eprintln!("Saved {}", path.display());
                }
                Err(err) => window.set_title(&format!("{} - {err}", scene.name)),
            }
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
            if !playback {
                session.run.world.stats.substeps = 0;
                session.work = 0;
            }
            while elapsed >= dt && session.status == "playing" {
                if playback {
                    let Some((xy, action)) = tape.get(session.tick) else {
                        break;
                    };
                    session.step(xy, action)?;
                } else {
                    tape.step(&mut session, axes, edge || window.is_key_down(Key::Space))?;
                }
                edge = false;
                elapsed -= dt;
            }
        } else {
            edge = false;
        }
        last = now;
        let finished = playback && (session.tick == steps || session.status != "playing");
        let key = (session.status, session.state.score, paused || !active);
        let changed = previous_hud != Some(key);
        if direct && changed {
            hud(&mut view.pixels, &scene.name, &session, key.2, false);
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
            hud(&mut view.pixels, &scene.name, &session, key.2, false);
            window
                .update_with_buffer(&view.pixels, WIDTH, HEIGHT)
                .map_err(|e| e.to_string())?;
        }
        if finished {
            if let Some(path) = rest.get(1) {
                super::package::capture(path.as_ref(), &view.pixels)?;
            }
            break;
        }
    }
    if playback && session.status == "playing" && session.tick < steps {
        return Err("Window closed before playback finished".into());
    }
    let mut report = session.report();
    if let Some(id) = revision {
        report["revision"] = Value::from(id);
    }
    if let Some(path) = record {
        save_recording(&tape, session.tick, Some(path.into()))?;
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
