//! AP214 planar B-reps. Adjacent faces must reference the same EDGE_CURVE
//! with opposite orientations for importers to recover a sewn solid.
use super::{cross, unit, Result, Shell};
use std::{
    collections::HashMap,
    io::{self, Write},
};

#[derive(Default)]
pub(super) struct Writer {
    next: usize,
    solids: Vec<usize>,
}

fn references(out: &mut impl Write, ids: &[usize]) -> io::Result<()> {
    for (i, id) in ids.iter().enumerate() {
        if i > 0 {
            write!(out, ",")?
        }
        if i % 12 == 0 {
            writeln!(out)?
        }
        write!(out, "#{id}")?;
    }
    Ok(())
}

impl Writer {
    pub fn start(&mut self, out: &mut impl Write) -> io::Result<()> {
        // Fixed epoch for reproducible artifacts. IDs 1..16 are metadata.
        self.next = 17;
        out.write_all(b"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Agentic3D planar mesh'),'2;1');
FILE_NAME('model.step','1970-01-01T00:00:00',('Agentic3D'),('Agentic3D'),'Agentic3D','Agentic3D','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#2);
#2=APPLICATION_CONTEXT('core data for automotive mechanical design processes');
#3=SHAPE_DEFINITION_REPRESENTATION(#4,#10);
#4=PRODUCT_DEFINITION_SHAPE('','',#5);
#5=PRODUCT_DEFINITION('design','',#6,#9);
#6=PRODUCT_DEFINITION_FORMATION('','',#7);
#7=PRODUCT('model','model','',(#8));
#8=PRODUCT_CONTEXT('',#2,'mechanical');
#9=PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');
#11=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#15))
GLOBAL_UNIT_ASSIGNED_CONTEXT((#12,#13,#14)) REPRESENTATION_CONTEXT('','3D'));
#12=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));
#13=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));
#14=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());
#15=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#12,'distance_accuracy_value','');
#16=PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#7));
")
    }

    pub fn solid(&mut self, out: &mut impl Write, name: &str, shell: &Shell) -> Result<()> {
        let mut edges = HashMap::new();
        let mut faces = Vec::with_capacity(shell.faces.len());
        macro_rules! entity {
            ($($arg:tt)*) => {{
                let id=self.next;
                self.next+=1;
                writeln!(out,"#{id}={};",format_args!($($arg)*))?;
                id
            }}
        }
        let mut vertices = Vec::with_capacity(shell.points.len());
        for &[x, y, z] in &shell.points {
            let p = entity!("CARTESIAN_POINT('',({x:.16E},{y:.16E},{z:.16E}))");
            vertices.push((p, entity!("VERTEX_POINT('',#{p})")));
        }
        for &[a, b, c] in &shell.faces {
            let mut oriented = [0; 3];
            let mut axis = 0;
            for (k, (i, j)) in [(a, b), (b, c), (c, a)].into_iter().enumerate() {
                let (lo, hi) = (i.min(j), i.max(j));
                let (point, v) = vertices[lo];
                let w = vertices[hi].1;
                let (edge, dir) = if let Some(&pair) = edges.get(&(lo, hi)) {
                    pair
                } else {
                    let [x, y, z] = unit(std::array::from_fn(|n| {
                        shell.points[hi][n] - shell.points[lo][n]
                    }))
                    .ok_or("Zero length edge")?;
                    let dir = entity!("DIRECTION('',({x:.16E},{y:.16E},{z:.16E}))");
                    let vec = entity!("VECTOR('',#{dir},1.)");
                    let line = entity!("LINE('',#{point},#{vec})");
                    let edge = entity!("EDGE_CURVE('',#{v},#{w},#{line},.T.)");
                    edges.insert((lo, hi), (edge, dir));
                    (edge, dir)
                };
                if k == 0 {
                    axis = dir
                }
                let sense = if i == lo { "T" } else { "F" };
                oriented[k] = entity!("ORIENTED_EDGE('',*,*,#{edge},.{sense}.)");
            }
            let [i, j, k] = oriented;
            let ring = entity!("EDGE_LOOP('',(#{i},#{j},#{k}))");
            let bound = entity!("FACE_OUTER_BOUND('',#{ring},.T.)");
            let [x, y, z] = unit(cross(shell.points[a], shell.points[b], shell.points[c]))
                .ok_or("Zero area face")?;
            let normal = entity!("DIRECTION('',({x:.16E},{y:.16E},{z:.16E}))");
            let placement = entity!(
                "AXIS2_PLACEMENT_3D('',#{},#{normal},#{axis})",
                vertices[a].0
            );
            let plane = entity!("PLANE('',#{placement})");
            faces.push(entity!("ADVANCED_FACE('',(#{bound}),#{plane},.T.)"));
        }
        let closed = self.next;
        self.next += 1;
        write!(out, "#{closed}=CLOSED_SHELL('',(")?;
        references(out, &faces)?;
        writeln!(out, "));")?;
        let label: String = name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || "_-.".contains(*c))
            .collect();
        self.solids
            .push(entity!("MANIFOLD_SOLID_BREP('{label}',#{closed})"));
        Ok(())
    }
    pub fn finish(self, out: &mut impl Write) -> io::Result<()> {
        write!(out, "#10=ADVANCED_BREP_SHAPE_REPRESENTATION('',(")?;
        references(out, &self.solids)?;
        writeln!(out, "),#11);\nENDSEC;\nEND-ISO-10303-21;")
    }
}
