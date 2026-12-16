use super::{cross, unit, Vector, MAX_COORDINATE, MAX_TRIANGLES, MAX_VERTICES};
use serde_json::{json, Value};
use std::collections::HashMap;

fn delta(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] - b[i])
}
fn dot(a: Vector, b: Vector) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn convex(points: &[Vector]) -> bool {
    let a = points[0];
    let Some(normal) = unit(cross(a, points[1], points[2])) else {
        return false;
    };
    let radius = points
        .iter()
        .map(|&p| {
            let v = delta(p, a);
            dot(v, v).sqrt()
        })
        .fold(0., f64::max);
    points.iter().enumerate().all(|(i, &p)| {
        let next = (i + 1) % points.len();
        let inward = cross([0.; 3], normal, delta(points[next], p));
        dot(delta(p, a), normal).abs() <= radius * 1e-6
            && points
                .iter()
                .enumerate()
                .all(|(j, &q)| j == i || j == next || dot(delta(q, p), inward) > 0.)
    })
}

fn index(token: &str, count: usize) -> Result<usize, &'static str> {
    let n = token.parse::<i64>().map_err(|_| "Invalid index")?;
    let i = if n < 0 { count as i64 + n } else { n - 1 };
    if !(0..count as i64).contains(&i) {
        return Err("Index out of range");
    }
    Ok(i as usize)
}

#[derive(Default)]
struct Obj {
    vertices: Vec<Vector>,
    normals: Vec<Vector>,
    textures: usize,
    corners: HashMap<(usize, Option<usize>), usize>,
    positions: Vec<f64>,
    shading: Vec<f64>,
    indices: Vec<usize>,
}

impl Obj {
    fn line(&mut self, line: &str) -> Result<(), &'static str> {
        let content = line.split('#').next().unwrap().trim();
        if content.encode_utf16().count() > 16384 {
            return Err("Line too long");
        }
        let mut tokens = content.split_whitespace();
        let Some(kind) = tokens.next() else {
            return Ok(());
        };
        let args: Vec<_> = tokens.collect();
        match kind {
            "o" | "g" | "s" | "usemtl" | "mtllib" => Ok(()),
            "v" | "vn" | "vt" => {
                if !(1..=3).contains(&args.len()) || kind != "vt" && args.len() != 3 {
                    return Err("Invalid component count");
                }
                let mut v = [0.; 3];
                for (x, token) in v.iter_mut().zip(args) {
                    *x = token
                        .parse::<f64>()
                        .ok()
                        .filter(|x| x.abs() <= MAX_COORDINATE)
                        .ok_or("Invalid number")?;
                }
                match kind {
                    "v" => self.vertices.push(v),
                    "vn" => self.normals.push(unit(v).ok_or("Zero normal")?),
                    _ => self.textures += 1,
                }
                if self
                    .vertices
                    .len()
                    .max(self.normals.len())
                    .max(self.textures)
                    > MAX_VERTICES
                {
                    return Err("Too many records");
                }
                Ok(())
            }
            "f" => self.face(&args),
            _ => Err("Unsupported OBJ record"),
        }
    }

    fn face(&mut self, args: &[&str]) -> Result<(), &'static str> {
        if !(3..=256).contains(&args.len()) {
            return Err("Expected 3 to 256 face corners");
        }
        if self.indices.len() / 3 + args.len() - 2 > MAX_TRIANGLES {
            return Err("Too many triangles");
        }
        let mut points = Vec::with_capacity(args.len());
        let mut face = Vec::with_capacity(args.len());
        for token in args {
            let mut fields = token.split('/');
            let v = index(fields.next().unwrap(), self.vertices.len())?;
            let texture = fields.next();
            let normal = fields.next();
            if fields.next().is_some() || token.ends_with('/') {
                return Err("Invalid face corner");
            }
            if let Some(t) = texture.filter(|t| !t.is_empty()) {
                index(t, self.textures)?;
            }
            let n = normal.map(|s| index(s, self.normals.len())).transpose()?;
            if !self.corners.is_empty() && n.is_some() == self.shading.is_empty() {
                return Err("Inconsistent face normals");
            }
            points.push(self.vertices[v]);
            let id = self.corners.len();
            let corner = self.corners.entry((v, n)).or_insert_with(|| {
                self.positions.extend(self.vertices[v]);
                if let Some(i) = n {
                    self.shading.extend(self.normals[i]);
                }
                id
            });
            if *corner >= MAX_VERTICES {
                return Err("Too many mesh vertices");
            }
            face.push(*corner);
        }
        if points.len() > 3 && !convex(&points) {
            return Err("Expected a planar convex polygon");
        }
        for i in 1..face.len() - 1 {
            self.indices.extend([face[0], face[i], face[i + 1]])
        }
        Ok(())
    }
}

// Source coordinates stay editable. The shared scene validation checks the
// final vertex/index arrays, including loss of precision during normalization.
pub fn import_obj(text: &str) -> Result<Value, String> {
    if text.is_empty() || text.encode_utf16().count() > 8_000_000 {
        return Err("Expected OBJ text up to 8M characters".into());
    }
    let mut obj = Obj::default();
    for (i, line) in text.replace("\r\n", "\n").split(['\n', '\r']).enumerate() {
        obj.line(line)
            .map_err(|e| format!("OBJ line {}: {e}", i + 1))?;
    }
    let mut mesh = json!({"positions":obj.positions,"indices":obj.indices});
    if !obj.shading.is_empty() {
        mesh["normals"] = json!(obj.shading);
    }
    Ok(mesh)
}
