//! Shortlist measured light rigs, retaining the original panels as a control.
use super::{meter, settings, Settings};
use crate::display::{meter::Meter, Image};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    width: u32,
    height: u32,
    samples: u32,
    #[serde(default = "one")]
    alternatives: usize,
}
fn one() -> usize {
    1
}

pub(super) struct Verification {
    pub settings: Settings,
    pub meter: Meter,
    count: usize,
}

impl Verification {
    pub fn prepare(
        args: &Value,
        scene: &super::Scene,
        frame: &super::super::Frame<'_>,
        meters: &[Option<Meter>],
        passes: usize,
    ) -> Result<Option<Self>, String> {
        let Some(value) = args.get("verify") else {
            return Ok(None);
        };
        if args.get("lighting").is_none() || !value.is_object() {
            return Err("verify requires a lighting search and final quality settings".into());
        }
        let request = Request::deserialize(value).map_err(|e| format!("verify: {e}"))?;
        if !(1..=6).contains(&request.alternatives) {
            return Err("Expected 1–6 lighting alternatives".into());
        }
        let count = passes.min(1 + request.alternatives);
        let mut quality =
            json!({"width":request.width,"height":request.height,"samples":request.samples});
        for k in ["sampler", "sampleSeed", "adaptive"] {
            if let Some(v) = args.get(k) {
                quality[k] = v.clone()
            }
        }
        let (settings, _) = settings(&quality)?;
        if settings.width as usize * settings.height as usize * count > 4_194_304 {
            return Err("Lighting verification exceeds 4194304 total pixels".into());
        }
        let meter = meter::single(
            scene,
            frame,
            settings.width as usize,
            settings.height as usize,
            args,
            meters[0].as_ref(),
        )?
        .ok_or("Verification requires a meter")?;
        Ok(Some(Self {
            settings,
            meter,
            count,
        }))
    }

    pub fn shortlist(&self, images: &[Image]) -> (usize, Vec<usize>) {
        let score = |i: usize| images[i].1["metering"]["score"].as_f64().unwrap();
        let mut order: Vec<_> = (1..images.len()).collect();
        order.sort_by(|&a, &b| score(b).total_cmp(&score(a)));
        let winner = if score(order[0]) > score(0) {
            order[0]
        } else {
            0
        };
        order.truncate(self.count - 1);
        order.push(0);
        order.sort_unstable();
        (winner, order)
    }
}

// The geometry and camera are invariant. Compact fixed-stride shading records
// in ascending source order so no move can overwrite a record still needed.
pub(super) fn repack(
    packet: &mut Vec<u32>,
    start: usize,
    passes: usize,
    indices: &[usize],
    settings: &Settings,
) {
    let stride = (packet.len() - start) / passes;
    for (to, &from) in indices.iter().enumerate() {
        packet.copy_within(
            start + from * stride..start + (from + 1) * stride,
            start + to * stride,
        );
    }
    packet.truncate(start + stride * indices.len());
    packet[3] = settings.width;
    packet[4] = settings.height;
    packet[5] = (packet[5] & !0xfff) | settings.samples;
}
