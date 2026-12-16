//! One immutable game per WASM instance. Reset replaces the session, keeping
//! geometry and the framebuffer. Dropping the instance releases all storage.
use super::{load, overlay::browser_frame, tape::Tape, Game, Session};
use crate::scene::{
    viewport::{View, WebBuffers, FOOTER, HEADER, HEIGHT, WIDTH},
    Scene,
};
use std::{cell::RefCell, sync::OnceLock};

static SOURCE: OnceLock<(Scene, Game)> = OnceLock::new();
struct Player {
    tape: Tape,
    session: Session<'static>,
    view: View<'static>,
    rgba: Vec<u8>,
    gpu: Option<Box<WebBuffers>>,
    last_hud: Option<(&'static str, i64, bool)>,
}
thread_local! {
    static PLAYER: RefCell<Option<Player>> = const { RefCell::new(None) };
    static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub fn reserve_input(bytes: usize) -> *mut u8 {
    if bytes > 32_000_000 {
        return std::ptr::null_mut();
    }
    BUFFER.with_borrow_mut(|buf| {
        buf.resize(bytes, 0);
        buf.as_mut_ptr()
    })
}

#[no_mangle]
pub fn message() -> *const u8 {
    BUFFER.with_borrow(|buf| buf.as_ptr())
}
#[no_mangle]
pub fn message_len() -> usize {
    BUFFER.with_borrow(Vec::len)
}

fn checked(f: impl FnOnce() -> Result<usize, String>) -> usize {
    f().unwrap_or_else(|err| {
        BUFFER.with_borrow_mut(|buf| *buf = err.into_bytes());
        0
    })
}

#[no_mangle]
pub fn start_game() -> usize {
    checked(|| {
        let source = BUFFER
            .with_borrow(|b| serde_json::from_slice(b))
            .map_err(|e| e.to_string())?;
        SOURCE
            .set(load(source)?)
            .map_err(|_| "Game already loaded")?;
        let (scene, game) = SOURCE.get().unwrap();
        let player = Player {
            tape: Tape::default(),
            session: Session::new(scene, game, 1)?,
            view: View::new(scene)?,
            gpu: None,
            last_hud: None,
            rgba: vec![255; WIDTH * HEIGHT * 4],
        };
        let dt = player.session.run.config.dt;
        let info = super::json!({"width":WIDTH,"height":HEIGHT,"dt":dt});
        PLAYER.with_borrow_mut(|p| *p = Some(player));
        BUFFER.with_borrow_mut(|buf| *buf = info.to_string().into_bytes());
        Ok(1)
    })
}
fn with_player(f: impl FnOnce(&mut Player) -> Result<usize, String>) -> usize {
    checked(|| PLAYER.with_borrow_mut(|p| f(p.as_mut().ok_or("No game loaded")?)))
}
#[no_mangle]
pub fn reset_game() -> usize {
    with_player(|p| {
        p.session = Session::new(p.session.scene, p.session.game, 1)?;
        p.tape = Tape::default();
        Ok(1)
    })
}
#[no_mangle]
pub fn advance(x: f64, y: f64, action: u32, ticks: u32) -> usize {
    with_player(|p| {
        if ticks > 10000 || ![x, y].iter().all(|v| (-1.0..=1.0).contains(v)) {
            return Err("Invalid game input".into());
        }
        let s = &mut p.session;
        s.run.world.stats.substeps = 0;
        s.work = 0;
        for i in 0..ticks {
            if s.status != "playing" {
                break;
            }
            p.tape
                .step(s, [x, y], action == 1 || (i == 0 && action == 2))?;
        }
        Ok(if s.status == "playing" { 1 } else { 2 })
    })
}
#[no_mangle]
pub fn replay_game() -> usize {
    with_player(|p| {
        let inputs: Vec<super::Object<super::Axes>> = BUFFER
            .with_borrow(|b| serde_json::from_slice(b))
            .map_err(|e| e.to_string())?;
        let mut tape = Tape::parse(inputs)?;
        tape.seek(&mut p.session, tape.len())?;
        tape.trim(p.session.tick);
        p.tape = tape;
        Ok(if p.session.status == "playing" { 1 } else { 2 })
    })
}
#[no_mangle]
pub fn seek_game(tick: u32) -> usize {
    with_player(|p| {
        p.tape.seek(&mut p.session, tick as u64)?;
        Ok(if p.session.status == "playing" { 1 } else { 2 })
    })
}
#[no_mangle]
pub fn game_inputs() -> usize {
    with_player(|p| {
        let recording = p.tape.snapshot(p.session.tick)?;
        BUFFER.with_borrow_mut(|buf| *buf = recording.to_string().into_bytes());
        Ok(1)
    })
}
#[no_mangle]
pub fn game_tick() -> usize {
    PLAYER.with_borrow(|p| p.as_ref().map_or(0, |player| player.session.tick as usize))
}
#[no_mangle]
pub fn recorded_ticks() -> usize {
    PLAYER.with_borrow(|p| p.as_ref().map_or(0, |player| player.tape.len() as usize))
}
#[no_mangle]
pub fn game_report() -> usize {
    with_player(|p| {
        BUFFER.with_borrow_mut(|buf| *buf = p.session.report().to_string().into_bytes());
        Ok(1)
    })
}
#[no_mangle]
pub fn draw_game(paused: bool) -> usize {
    with_player(|p| {
        browser_frame(&mut p.view, &p.session, paused)?;
        for (rgb, pixel) in p.view.pixels.iter().zip(p.rgba.chunks_exact_mut(4)) {
            pixel[..3].copy_from_slice(&rgb.to_be_bytes()[1..]);
        }
        Ok(p.rgba.as_ptr() as usize)
    })
}

#[no_mangle]
pub fn prepare_gpu() -> usize {
    with_player(|p| {
        let buffers = WebBuffers::new(&p.view)?;
        let layout = buffers.layout();
        p.gpu = Some(buffers);
        BUFFER.with_borrow_mut(|buf| *buf = layout.to_string().into_bytes());
        Ok(1)
    })
}

// Return count plus one, reserving zero for errors even with all objects hidden.
#[no_mangle]
pub fn gpu_frame() -> usize {
    with_player(|p| {
        let s = &p.session;
        if let Some(camera) = &s.camera {
            p.view.set_target(camera.translate(s.scene.camera.0.target));
        }
        let gpu = p.gpu.as_mut().ok_or("Missing GPU buffers")?;
        Ok(1 + gpu.update(&mut p.view, &s.run.names, &s.run.world, &s.hidden())?)
    })
}

#[no_mangle]
pub fn gpu_overlay(paused: bool, bgra: bool) -> usize {
    with_player(|p| {
        let s = &p.session;
        let key = (s.status, s.state.score, paused);
        if p.last_hud == Some(key) {
            return Ok(1);
        }
        p.last_hud = Some(key);
        super::overlay::hud(&mut p.view.pixels, &s.scene.name, s, paused, true);
        for range in [0..WIDTH * HEADER, WIDTH * (HEIGHT - FOOTER)..WIDTH * HEIGHT] {
            for i in range {
                let rgb = p.view.pixels[i];
                let pixel = &mut p.rgba[4 * i..4 * i + 3];
                if bgra {
                    pixel.copy_from_slice(&rgb.to_le_bytes()[..3]);
                } else {
                    pixel.copy_from_slice(&rgb.to_be_bytes()[1..]);
                }
            }
        }
        Ok(p.rgba.as_ptr() as usize)
    })
}
