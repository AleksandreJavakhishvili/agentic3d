use exploratium_core::{analyze, valid};
use std::io::{self, BufRead, Read, Write};

fn main() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut header = [0; 16];
    while !input.fill_buf()?.is_empty() {
        input.read_exact(&mut header)?;
        let len = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
        let size = u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize;
        let ior = f64::from_le_bytes(header[8..].try_into().unwrap());
        if !valid(len, size, ior) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut data = Vec::with_capacity(len);
        let mut bytes = [0; 8];
        for _ in 0..len {
            input.read_exact(&mut bytes)?;
            data.push(f64::from_le_bytes(bytes));
        }
        let pixels = analyze(&data, size, ior).ok_or(io::ErrorKind::InvalidData)?;
        output.write_all(&pixels)?;
    }
    Ok(())
}
