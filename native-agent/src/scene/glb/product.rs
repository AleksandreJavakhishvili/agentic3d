//! Select evaluated instances while preserving the complete frame for rendering.
use super::{detail, json, Buffer, Value};
use crate::scene::{extents, Frame, Geometry, Instance, Key};
use std::collections::{BTreeMap, BTreeSet};

pub fn schema() -> Value {
    let names = json!({"type":"array","minItems":1,"maxItems":100000,"items":{"type":"string","minLength":1}});
    json!({"type":"object","description":"GLB only. Include or exclude evaluated IDs. Scale to height in mm or rotate around bounds.","additionalProperties":false,"properties":{
        "maxDeviationMm":{"type":"number","exclusiveMinimum":0,"description":"Reduce grids and tubes within output tolerance. Keep height extrema."},
        "review":{"type":"boolean","description":"Offline HTML viewer with embedded GLB"},"include":names,"exclude":names,"heightMm":{"type":"number","exclusiveMinimum":0},
        "turntableSeconds":{"type":"number","minimum":0.1,"maximum":3600}
    }})
}

pub(super) struct Product<'a> {
    pub reduced: BTreeMap<Key<'a>, Geometry>,
    pub report: Value,
    pub unit: f64,
    center: [f64; 2],
}

impl<'a> Product<'a> {
    pub fn select(
        frame: &Frame<'a>,
        ordered: &mut Vec<&Instance<'a>>,
        options: &Value,
    ) -> Result<Self, String> {
        let fields = schema();
        if !options
            .as_object()
            .is_some_and(|o| o.keys().all(|k| fields["properties"].get(k).is_some()))
        {
            return Err("Invalid product options".into());
        }
        if options.get("review").is_some_and(|r| !r.is_boolean()) {
            return Err("Expected boolean product.review".into());
        }
        let include = options.get("include");
        let exclude = options.get("exclude");
        if include.is_some() && exclude.is_some() {
            return Err("Choose product.include or product.exclude".into());
        }
        if let Some(ids) = include.or(exclude) {
            let ids = ids
                .as_array()
                .filter(|a| (1..=100000).contains(&a.len()))
                .ok_or("Expected product IDs")?;
            let mut remaining = BTreeSet::new();
            for id in ids {
                remaining.insert(
                    id.as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or("Invalid product ID")?,
                );
            }
            ordered.retain(|p| remaining.remove(p.name.as_ref()) == include.is_some());
            if let Some(name) = remaining.first() {
                return Err(format!("Unknown product object {name}"));
            }
        }
        if ordered.is_empty() {
            return Err("Empty product selection".into());
        }
        let limit = options
            .get("maxDeviationMm")
            .map(|v| {
                v.as_f64()
                    .filter(|x| x.is_finite() && *x > 0.)
                    .ok_or("Expected positive maxDeviationMm")
            })
            .transpose()?;
        let mut groups = BTreeMap::<_, detail::Group>::new();
        let mut low = [f64::INFINITY; 3];
        let mut high = [f64::NEG_INFINITY; 3];
        for part in ordered.iter() {
            let (a, b, _) = extents(frame, part);
            if limit.is_some() {
                groups.entry(part.mesh).or_default().add(part, a[2], b[2]);
            }
            for k in 0..3 {
                low[k] = low[k].min(a[k]);
                high[k] = high[k].max(b[k]);
            }
        }
        let height = high[2] - low[2];
        let scale = match options.get("heightMm") {
            Some(v) => v.as_f64().ok_or("Expected numeric heightMm")? / height,
            None => 1.,
        };
        let unit = scale * 0.001;
        if !height.is_finite()
            || !(unit as f32).is_normal()
            || scale <= 0.
            || low
                .iter()
                .chain(&high)
                .any(|v| !((*v * unit) as f32).is_finite())
        {
            return Err("Invalid product height".into());
        }
        if options
            .get("turntableSeconds")
            .is_some_and(|s| !s.as_f64().is_some_and(|n| (0.1..=3600.).contains(&n)))
        {
            return Err("Expected turntableSeconds from 0.1 to 3600".into());
        }
        let mut report = options.clone();
        report["sourceHeightMm"] = json!(height);
        report["scale"] = json!(scale);
        report["instances"] = json!(ordered.len());
        let mut reduced = BTreeMap::new();
        if let Some(limit) = limit {
            report["detail"] =
                detail::reduce(frame, groups, [low[2], high[2]], scale, limit, &mut reduced)?;
        }
        Ok(Self {
            reduced,
            report,
            unit,
            center: std::array::from_fn(|k| (low[k] + high[k]) * 0.5),
        })
    }

    pub fn animate(&self, nodes: &mut Vec<Value>, buffer: &mut Buffer, doc: &mut Value) {
        let Some(seconds) = self.report["turntableSeconds"].as_f64() else {
            return;
        };
        // Parent is in glTF metres after the root converts Z-up to Y-up.
        let [x, y] = self.center;
        let pivot = [x * self.unit, 0., -y * self.unit];
        nodes[0]["translation"] = json!(pivot.map(|v| -v));
        let parent = nodes.len();
        nodes.push(json!({"name":"Turntable","translation":pivot,"children":[0]}));
        doc["scenes"][0]["nodes"] = json!([parent]);
        let times: [f32; 5] = std::array::from_fn(|k| (seconds * k as f64 / 4.) as f32);
        let h = std::f32::consts::FRAC_1_SQRT_2;
        let turns = [
            0., 0., 0., 1., 0., h, 0., h, 0., 1., 0., 0., 0., h, 0., -h, 0., 0., 0., -1.,
        ];
        let input = buffer.motion_stream(&times, 1);
        let output = buffer.motion_stream(&turns, 4);
        doc["animations"] = json!([{"name":"Turntable","channels":[{"sampler":0,"target":{"node":parent,"path":"rotation"}}],"samplers":[{"input":input,"output":output,"interpolation":"LINEAR"}]}]);
    }
}
