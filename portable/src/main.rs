use agentic3d_core::{analyze, valid};
use std::io::{self, BufRead, Read, Write};

fn main() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    if std::env::args().nth(1).as_deref() == Some("flight-v2") {
        return flights(input, output);
    }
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

// One packet per weather case. Retain input order regardless of worker completion.
fn flights(mut input: impl BufRead, mut output: impl Write) -> io::Result<()> {
    let mut jobs = Vec::new();
    let mut total = 0;
    while !input.fill_buf()?.is_empty() {
        let mut header = [0; 4];
        input.read_exact(&mut header)?;
        let n = u32::from_le_bytes(header) as usize;
        total += n;
        if n > 361000 || total > 4000000 || jobs.len() >= 256 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut bytes = vec![0; n * 8];
        input.read_exact(&mut bytes)?;
        let packet = bytes
            .chunks_exact(8)
            .map(|b| f64::from_le_bytes(b.try_into().unwrap()))
            .collect::<Vec<_>>();
        jobs.push(packet);
    }
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(8);
    let chunk = jobs.len().div_ceil(workers).max(1);
    std::thread::scope(|scope| {
        let workers: Vec<_> = jobs
            .chunks(chunk)
            .map(|cases| {
                scope.spawn(move || {
                    cases
                        .iter()
                        .map(|packet| agentic3d_core::flight::run(packet))
                        .collect::<Option<Vec<_>>>()
                })
            })
            .collect();
        for worker in workers {
            let result = worker
                .join()
                .map_err(|_| io::ErrorKind::Other)?
                .ok_or(io::ErrorKind::InvalidInput)?;
            for log in result {
                for value in log {
                    output.write_all(&value.to_le_bytes())?
                }
            }
        }
        Ok(())
    })
}
