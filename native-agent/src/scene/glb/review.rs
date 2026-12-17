//! The browser app is shared with the SDK. Regenerate via tools/native-review.mjs.
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
};

pub const FILE: &str = "review.html";

pub fn write(path: &Path, glb: &[u8]) -> io::Result<String> {
    let mut template = String::new();
    GzDecoder::new(&include_bytes!("review.html.gz")[..]).read_to_string(&mut template)?;
    let (start, end) = template
        .split_once("AGENTIC3D_GLB_PAYLOAD")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Invalid review template"))?;
    let mut file = File::create(path)?;
    let mut digest = Sha256::new();
    let mut append = |bytes: &[u8]| -> io::Result<()> {
        file.write_all(bytes)?;
        digest.update(bytes);
        Ok(())
    };
    append(start.as_bytes())?;
    // Only the last block may have base64 padding. Avoid copying a whole large model.
    let mut encoded = String::with_capacity(65536);
    for block in glb.chunks(3 * 16384) {
        encoded.clear();
        STANDARD.encode_string(block, &mut encoded);
        append(encoded.as_bytes())?;
    }
    append(end.as_bytes())?;
    Ok(format!("{:x}", digest.finalize()))
}
