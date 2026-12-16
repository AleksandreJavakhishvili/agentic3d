//! Transport the foot point with the support, keeping the walker upright.
//! The host supplies poses along the authored path, including long turns.
use super::super::{Rigid, Shape, World};
use super::surface::Target;
use crate::{
    geometry::{add, length, lerp, local, rotate, scale, short_arc_spin, sub, Q, V},
    walk::{lift_fraction, translation_push, turn_push, Command, Hit, Motion, Push},
};

type Result<T> = std::result::Result<T, &'static str>;
#[derive(Clone, Copy)]
pub struct PlatformPose {
    pub position: V,
    pub orientation: Q,
}
pub struct PlatformPath {
    pub id: usize,
    pub poses: Vec<PlatformPose>,
}
impl PlatformPose {
    fn validate(self) -> Result<()> {
        let q2 = self.orientation.iter().map(|x| x * x).sum::<f64>();
        if !(length(self.position).is_finite() && (q2 - 1.).abs() < 1e-6) {
            return Err("Invalid platform pose");
        }
        Ok(())
    }
    fn apply(self, b: &mut Rigid) -> Result<()> {
        self.validate()?;
        b.body.position = self.position;
        b.body.orientation = self.orientation;
        Ok(())
    }
}
impl World {
    /// Prescribe a constant twist for the next interval. The body remains
    /// infinite mass, so impulses can change only its contact partners.
    pub fn drive_platform(&mut self, id: usize, end: PlatformPose, h: f64) -> Result<()> {
        if !(h.is_finite() && h > 0.) {
            return Err("Invalid drive interval");
        }
        end.validate()?;
        let body = &mut self.platform(id)?.body;
        let start = *body;
        let v = scale(sub(end.position, start.position), 1. / h);
        let spin = short_arc_spin(start.orientation, end.orientation, h).1;
        if !length(v).is_finite() || !length(spin).is_finite() {
            return Err("Invalid drive speed");
        }
        body.velocity = v;
        body.spin = spin;
        Ok(())
    }
    fn platform(&mut self, id: usize) -> Result<&mut Rigid> {
        if id >= self.fixed || self.spawns.contains_key(&id) || self.bodies[id].sensor {
            return Err("Expected a solid platform");
        }
        Ok(&mut self.bodies[id])
    }
    pub fn move_platform(&mut self, id: usize, pose: PlatformPose) -> Result<()> {
        pose.apply(self.platform(id)?)
    }
}

fn seat(
    surface: Target<'_>,
    probe: &mut Rigid,
    platform: &Rigid,
    p: V,
    skin: f64,
) -> Result<Option<(f64, Hit)>> {
    let range = probe.bound + surface.bound() + 5. * skin;
    probe.body.position = [p[0], p[1], platform.body.position[2] + range];
    let Some(hit) = surface.cast_below(probe, platform, [0., 0., -2. * range], p[2] + 5. * skin)?
    else {
        return Ok(None);
    };
    let n = hit.normal;
    if n[2] <= 1e-7 {
        return Ok(None);
    }
    let height = probe.body.position[2] - hit.fraction * 2. * range + skin / n[2];
    if surface.mesh.is_some() {
        probe.body.position[2] = height;
        if surface
            .penetration(probe, platform)?
            .is_some_and(|(gap, _)| gap < -1e-9)
        {
            return Err("Walking character trapped inside platform");
        }
    }
    Ok(Some((height, hit)))
}

// Undo the part of the predicted fall that took place after contact,
// then cast the actual ride from the contact pose to the destination.
fn catch_lift(
    probe: &Rigid,
    speed: f64,
    travel: V,
    depth: f64,
    command: &Command,
    motion: &mut Motion,
) -> Option<Push> {
    if !command.ballistic || motion.blocked || motion.stepped {
        return None;
    }
    let drop = probe.body.position[2] - motion.position[2];
    let remaining = lift_fraction(
        drop,
        depth,
        -travel[2],
        command.dt,
        command.gravity,
        speed,
        command.skin,
    )?;
    let rise = -travel[2] * remaining;
    motion.position[2] += depth - rise;
    Some(Push {
        correction: [0., 0., rise],
        carry: scale([travel[0], travel[1], 0.], -remaining),
        vertical: true,
    })
}

pub(super) fn carry(
    surface: Target<'_>,
    probe: &Rigid,
    speed: f64,
    path: &PlatformPath,
    command: &Command,
    motion: &mut Motion,
    mut cast: impl FnMut(V, V) -> Result<Option<Hit>>,
) -> Result<()> {
    let initial = surface.initial;
    if let [pose] = path.poses.as_slice() {
        if pose.orientation == initial.body.orientation && motion.normal[2] >= 1. - 1e-7 {
            let travel = sub(initial.body.position, pose.position);
            if let Some(push) = catch_lift(probe, speed, travel, -travel[2], command, motion) {
                let face = motion.triangle;
                displace(path.id, push, motion, command, &mut cast)?;
                motion.triangle = face;
                return Ok(());
            }
        }
    }
    let mut rider = probe.clone();
    let mut platform = initial.clone();
    let skin = command.skin;
    let tolerance = 5. * skin;
    let mut p = motion.position;
    let offset = (rider.body.reach(motion.normal) + skin) / motion.normal[2];
    let foot = add(p, [0., 0., -1.], offset);
    let anchor = local(initial.body.orientation, sub(foot, initial.body.position));
    for &pose in &path.poses {
        pose.apply(&mut platform)?;
        let mut target = add(pose.position, rotate(pose.orientation, anchor), 1.);
        target[2] += offset;
        let Some((height, _)) = seat(surface, &mut rider, &platform, target, skin)? else {
            break;
        };
        target[2] = height;
        let travel = sub(target, p);
        if let Some(hit) = cast(p, travel)? {
            p = add(p, travel, hit.fraction);
            motion.blocked = true;
            break;
        }
        p = target;
    }
    path.poses
        .last()
        .ok_or("Empty platform path")?
        .apply(&mut platform)?;
    motion.grounded = false;
    if let Some((height, hit)) = seat(surface, &mut rider, &platform, p, skin)? {
        if height > p[2] + tolerance {
            if cast(p, [0., 0., height - p[2]])?.is_some() {
                return Err("Walking character trapped above platform");
            }
            p[2] = height;
        }
        motion.triangle = hit.triangle;
        motion.grounded = hit.normal[2] >= command.min_up - 1e-7 && p[2] - height <= tolerance;
    }
    motion.position = p;
    Ok(())
}

// Resolve each authored pose in sequence, including turns whose endpoints coincide.
pub(super) fn push(
    surface: Target<'_>,
    probe: &Rigid,
    speed: f64,
    path: &PlatformPath,
    command: &Command,
    motion: &mut Motion,
    mut cast: impl FnMut(V, V) -> Result<Option<Hit>>,
) -> Result<()> {
    let initial = surface.initial;
    let mut platform = initial.clone();
    let mut budget = 4096usize;
    for &pose in &path.poses {
        let start = platform.body;
        pose.apply(&mut platform)?;
        let travel = sub(start.position, pose.position);
        // A bounding sphere covers the whole turn. Expand it by the
        // translation distance so fast crossings still reach the solver.
        if length(sub(start.position, motion.position))
            > surface.bound() + probe.bound + 2. * command.skin + length(travel)
        {
            continue;
        }
        let (angle, spin) = short_arc_spin(start.orientation, pose.orientation, 1.);
        if angle < 1e-12 {
            if let Some((mut push, face)) = translation(
                surface,
                probe,
                &Rigid {
                    body: start,
                    ..platform.clone()
                },
                motion.position,
                travel,
                command.skin,
            )? {
                if push.vertical
                    && push.correction[2] > 0.
                    && path.poses.len() == 1
                    && !motion.grounded
                {
                    if let Some(ride) =
                        catch_lift(probe, speed, travel, push.correction[2], command, motion)
                    {
                        push = ride;
                    }
                }
                let rising = push.vertical && push.correction[2] > 0.;
                displace(path.id, push, motion, command, &mut cast)?;
                if rising {
                    motion.triangle = face;
                }
            }
            continue;
        }
        // The walker keeps its world orientation. Limit the angle and
        // the distance any point of the obstacle can travel between tests.
        let radius = probe.body.half.into_iter().fold(f64::INFINITY, f64::min);
        let intervals = (angle.to_degrees() * 2.)
            .max(2. * (length(travel) + angle * surface.bound()) / radius)
            .ceil() as usize;
        let count = intervals
            .checked_next_power_of_two()
            .ok_or("Rotating push exceeds walking sweep budget")?;
        budget = budget
            .checked_sub(count)
            .ok_or("Rotating push exceeds walking sweep budget")?;
        let mut gate = platform.clone();
        let mut full = probe.body;
        full.half = full.half.map(|x| x + command.skin);
        let mut walker = Rigid::new(full)?;
        let step = if walker.body.shape != Shape::Box && spin[0].hypot(spin[1]) < 1e-9 {
            spin[2] / count as f64
        } else {
            0.
        };
        for i in 1..=count {
            let t = i as f64 / count as f64;
            gate.body.position = lerp(start.position, pose.position, t);
            gate.body.orientation = crate::motion::turn(start.orientation, spin, t);
            walker.body.position = motion.position;
            let Some((gap, n)) = surface.penetration(&walker, &gate)? else {
                continue;
            };
            if let Some(push) = turn_push(n, -gap, command.min_up, step) {
                displace(path.id, push, motion, command, &mut cast)?;
            }
        }
    }
    // A turning face can lift the walker and then rotate away before
    // the tick ends. Only the final contact can provide ongoing support.
    if motion.grounded && motion.support == Some(path.id) {
        let mut rider = probe.clone();
        rider.body.position = motion.position;
        let ground = surface
            .cast(&rider, &platform, [0., 0., -5. * command.skin])?
            .filter(|h| h.normal[2] >= command.min_up - 1e-7);
        motion.grounded = ground.is_some();
        motion.support = ground.map(|h| h.id);
        motion.triangle = ground.and_then(|h| h.triangle);
    }
    Ok(())
}

// Sweep the walker in the moving obstacle’s frame.
fn translation(
    surface: Target<'_>,
    probe: &Rigid,
    initial: &Rigid,
    position: V,
    travel: V,
    skin: f64,
) -> Result<Option<(Push, Option<usize>)>> {
    if length(travel) < 1e-9 {
        return Ok(None);
    }
    let mut rider = probe.clone();
    rider.body.position = position;
    let Some(hit) = surface.cast(&rider, initial, travel)? else {
        return Ok(None);
    };
    Ok(translation_push(travel, hit.normal, hit.fraction, skin).map(|push| (push, hit.triangle)))
}

fn displace(
    id: usize,
    Push {
        correction,
        vertical,
        carry,
    }: Push,
    motion: &mut Motion,
    command: &Command,
    cast: &mut impl FnMut(V, V) -> Result<Option<Hit>>,
) -> Result<()> {
    let skin = command.skin;
    let movement = add(correction, carry, 1.);
    let fraction = cast(motion.position, movement)?.map_or(1., |hit| hit.fraction);
    if (1. - fraction) * length(movement) > skin * 0.1 {
        return Err("Walking character trapped by moving obstacle");
    }
    let delta = scale(correction, fraction);
    motion.position = add(motion.position, movement, fraction);
    motion.pushes.push((id, delta));
    let rising = vertical && delta[2] > 0.;
    motion.blocked |= !rising;
    if rising {
        motion.grounded = true;
        motion.support = Some(id);
        motion.triangle = None;
    } else if vertical || motion.grounded {
        let floor = cast(motion.position, [0., 0., -5. * skin])?
            .filter(|h| h.normal[2] >= command.min_up - 1e-7);
        motion.grounded = floor.is_some();
        motion.support = floor.map(|h| h.id);
        motion.triangle = floor.and_then(|h| h.triangle);
    }
    if vertical {
        motion.vertical_speed = if motion.grounded {
            0.
        } else {
            motion.vertical_speed.min(0.)
        }
    }
    Ok(())
}
