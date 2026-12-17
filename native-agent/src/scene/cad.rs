//! Native, millimetre-scale mesh exchange. Preserve separate instances and
//! connected components. No boolean union or analytic surface fitting.
mod shell;
mod step;

use super::{
    asset::{cross, unit},
    evaluate, parse,
};
use serde_json::{json, Value};
use shell::Shell;
use std::{
    fs,
    io::{BufWriter, Seek, SeekFrom, Write},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn stl(out: &mut impl Write, shell: &Shell) -> Result<()> {
    for face in &shell.faces {
        // Compute normals at the same precision as the exported coordinates.
        let [a, b, c] = face.map(|i| shell.points[i].map(|v| v as f32 as f64));
        let normal = unit(cross(a, b, c)).ok_or("Collapsed face at STL precision")?;
        for v in [normal, a, b, c].into_iter().flatten() {
            if !v.is_finite() {
                return Err("Invalid STL coordinate".into());
            }
            out.write_all(&(v as f32).to_le_bytes())?;
        }
        out.write_all(&[0, 0])?;
    }
    Ok(())
}

pub fn export(revision: i64, source: &Value, args: &Value) -> Result<Value> {
    let format = match args["format"].as_str() {
        Some(f @ ("step" | "stl")) => f,
        _ => return Err("Expected format step or stl".into()),
    };
    let material = args
        .get("material")
        .map(|v| v.as_str().ok_or("Expected material name"))
        .transpose()?;
    let scene = parse(&source.to_string())?;
    let frame = evaluate(&scene, None)?;
    let selected = || {
        frame
            .instances
            .iter()
            .filter(|p| material.is_none_or(|m| m == p.material))
    };
    let objects = selected().count();
    if objects == 0 {
        return Err("No matching parts".into());
    }
    let limit = if format == "step" { 200_000 } else { 1_000_000 };
    if selected()
        .map(|p| frame.meshes[&p.mesh].indices.len() / 3)
        .sum::<usize>()
        > limit
    {
        return Err(
            format!("CAD export exceeds {limit} input triangles. Filter by material.").into(),
        );
    }
    let dir = crate::output_dir("exports", &format!("r{revision}"))?;
    let path = dir.join(format!("model.{format}"));
    let result = (|| -> Result<Value> {
        let mut out = BufWriter::new(fs::File::create(&path)?);
        let mut step = step::Writer::default();
        if format == "step" {
            step.start(&mut out)?
        } else {
            let mut header = [0; 84];
            let label = b"Agentic3D mm";
            header[..label.len()].copy_from_slice(label);
            out.write_all(&header)?;
        }
        let mut triangles = 0u32;
        let mut solids = 0;
        for part in selected() {
            let mesh = &frame.meshes[&part.mesh];
            let points: Vec<_> = mesh
                .positions
                .iter()
                .map(|&p| part.pose.position(p, part.dimensions))
                .collect();
            let shells =
                shell::shells(&points, &mesh.indices).map_err(|e| format!("{}: {e}", part.name))?;
            for shell in shells {
                solids += 1;
                triangles += shell.faces.len() as u32;
                if format == "step" {
                    step.solid(&mut out, &part.name, &shell)?
                } else {
                    stl(&mut out, &shell)?
                }
            }
        }
        if format == "step" {
            step.finish(&mut out)?
        } else {
            out.seek(SeekFrom::Start(80))?;
            out.write_all(&triangles.to_le_bytes())?;
        }
        out.flush()?;
        Ok(
            json!({"revision":revision,"format":format,"representation":"faceted","units":"mm","objects":objects,"solids":solids,"triangles":triangles,"path":path}),
        )
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(dir);
    }
    result
}
