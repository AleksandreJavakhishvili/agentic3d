use super::Session;
use crate::scene::viewport::{FOOTER, HEADER, HEIGHT, WIDTH};
use font8x8::{UnicodeFonts, BASIC_FONTS};
fn text(pixels: &mut [u32], x: usize, y: usize, scale: usize, color: u32, message: &str) {
    for (i, ch) in message.chars().enumerate() {
        let left = x + i * 9 * scale;
        if left + 8 * scale > WIDTH || y + 8 * scale > HEIGHT {
            break;
        }
        let glyph = match ch {
            '•' => [0, 0, 0x18, 0x3c, 0x3c, 0x18, 0, 0],
            '·' => [0, 0, 0, 0x18, 0x18, 0, 0, 0],
            '–' | '—' => BASIC_FONTS.get('-').unwrap(),
            _ => BASIC_FONTS
                .get(ch)
                .unwrap_or_else(|| BASIC_FONTS.get('?').unwrap()),
        };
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
pub(super) fn hud(pixels: &mut [u32], name: &str, s: &Session, paused: bool, browser: bool) {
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
        if browser {
            "P PAUSE  R RESET  T SAVE"
        } else {
            "P PAUSE  R RESET  T SAVE  ESC END"
        },
    );
}

pub(super) fn browser_frame<'a>(
    view: &mut crate::scene::viewport::View<'a>,
    s: &Session<'a>,
    paused: bool,
) -> Result<(), String> {
    if let Some(camera) = &s.camera {
        view.set_target(camera.translate(s.scene.camera.0.target));
    }
    view.frame(&s.run, &s.hidden(), true, true)?;
    hud(&mut view.pixels, &s.scene.name, s, paused, true);
    Ok(())
}
