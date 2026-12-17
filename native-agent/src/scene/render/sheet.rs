pub(super) fn sheet(
    images: &[crate::display::Image],
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("shot dimensions must be positive".into());
    }
    let columns = match images.len() {
        2 | 4 => 2,
        3 | 5 | 6 => 3,
        7 | 8 => 4,
        _ => return Err("expected 2 to 8 shots".into()),
    };
    let rows = images.len().div_ceil(columns);
    let shot_stride = width as usize * 4;
    let stride = columns * shot_stride;
    let band_size = stride * height as usize;
    let mut pixels = vec![0; rows * band_size];
    let mut shot = vec![0; shot_stride * height as usize];

    for (band, shots) in pixels
        .chunks_exact_mut(band_size)
        .zip(images.chunks(columns))
    {
        for (column, (bytes, _)) in shots.iter().enumerate() {
            decode(bytes, width, height, &mut shot)?;
            let start = column * shot_stride;
            for (row, source) in band
                .chunks_exact_mut(stride)
                .zip(shot.chunks_exact(shot_stride))
            {
                row[start..start + shot_stride].copy_from_slice(source);
            }
        }
        if shots.len() < columns {
            for row in band.chunks_exact_mut(stride) {
                for pixel in row[shots.len() * shot_stride..].chunks_exact_mut(4) {
                    pixel.copy_from_slice(&[128, 128, 128, 255]);
                }
            }
        }
    }

    encode(&pixels, width * columns as u32, height * rows as u32)
}

pub(super) fn decode(bytes: &[u8], width: u32, height: u32, shot: &mut [u8]) -> Result<(), String> {
    let mut reader = png::Decoder::new(bytes)
        .read_info()
        .map_err(|e| e.to_string())?;
    let info = reader.info();
    if (info.width, info.height) != (width, height)
        || info.color_type != png::ColorType::Rgba
        || info.bit_depth != png::BitDepth::Eight
    {
        return Err(format!("expected a {width}x{height} RGBA8 shot"));
    }
    reader.next_frame(shot).map_err(|e| e.to_string())?;
    Ok(())
}

pub(super) fn encode(pixels: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    writer.write_image_data(pixels).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::sheet;

    fn shot(id: u8) -> crate::display::Image {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 3, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let pixels: Vec<_> = (0..6).flat_map(|i| [id, i % 3, i / 3, 200 + i]).collect();
        writer.write_image_data(&pixels).unwrap();
        writer.finish().unwrap();
        (bytes, serde_json::Value::Null)
    }

    #[test]
    fn packs_every_layout_without_gaps_and_pads_the_last_cell() {
        let images: Vec<_> = (0..8).map(shot).collect();
        for (count, columns, rows) in [
            (2, 2, 1),
            (3, 3, 1),
            (4, 2, 2),
            (5, 3, 2),
            (6, 3, 2),
            (7, 4, 2),
            (8, 4, 2),
        ] {
            let bytes = sheet(&images[..count], 3, 2).unwrap();
            let mut reader = png::Decoder::new(bytes.as_slice()).read_info().unwrap();
            let mut pixels = vec![0; reader.output_buffer_size()];
            let frame = reader.next_frame(&mut pixels).unwrap();
            assert_eq!((frame.width, frame.height), (columns * 3, rows * 2));
            assert_eq!(frame.color_type, png::ColorType::Rgba);
            assert_eq!(frame.bit_depth, png::BitDepth::Eight);
            for y in 0..frame.height {
                for x in 0..frame.width {
                    let id = y / 2 * columns + x / 3;
                    let expected = if id < count as u32 {
                        [
                            id as u8,
                            (x % 3) as u8,
                            (y % 2) as u8,
                            (200 + y % 2 * 3 + x % 3) as u8,
                        ]
                    } else {
                        [128, 128, 128, 255]
                    };
                    let offset = ((y * frame.width + x) * 4) as usize;
                    assert_eq!(
                        &pixels[offset..offset + 4],
                        &expected,
                        "{count} shots at ({x}, {y})"
                    );
                }
            }
        }
    }

    #[test]
    fn rejects_wrong_dimensions_and_invalid_png() {
        let mut images = [shot(0), shot(1)];
        assert!(sheet(&images, 0, 2).is_err());
        assert!(sheet(&images, 2, 3).is_err());
        images[1].0.clear();
        assert!(sheet(&images, 3, 2).is_err());
    }
}
