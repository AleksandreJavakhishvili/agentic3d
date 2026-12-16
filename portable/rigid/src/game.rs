//! Session-local sandbox state, shared by the standalone player and both game hosts.
//! Trigger detection and world mutations stay with the physics session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Status {
    Playing,
    Won,
    Lost,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Decision {
    Fired,
    Once,
    MinScore,
    Touching,
}

#[derive(Default)]
pub struct State {
    pub score: i64,
    pressed: bool,
    spent: [u64; 4],
    finish: Option<Status>,
}
impl State {
    pub fn begin(&mut self, down: bool) -> bool {
        let action = down && !self.pressed;
        self.pressed = down;
        action
    }
    pub fn gate(&self, index: u8, min_score: i64, touching: bool) -> Decision {
        if self.spent[(index / 64) as usize] & (1 << (index % 64)) != 0 {
            Decision::Once
        } else if self.score < min_score {
            Decision::MinScore
        } else if !touching {
            Decision::Touching
        } else {
            Decision::Fired
        }
    }
    // Commit separately because a host probe can still veto a candidate.
    pub fn spend(&mut self, index: u8) {
        self.spent[(index / 64) as usize] |= 1 << (index % 64);
    }
    pub fn award(&mut self, amount: i32) {
        self.score += i64::from(amount);
    }
    pub fn finish(&mut self, status: Status) {
        self.finish = Some(status);
    }
    // Resolve the goal only after all rules. Explicit finishes take precedence.
    pub fn end(&self, goal: i64) -> Status {
        self.finish.unwrap_or(if self.score >= goal {
            Status::Won
        } else {
            Status::Playing
        })
    }
}

const SAFE: f64 = 9007199254740991.;
// Header [op, arg, minimum, touching, result], then score, pressed, status
// and eight exact 32-bit words. No global state across sessions.
pub(crate) fn run(p: &mut [f64]) -> i32 {
    if p.len() != 16
        || p.iter().any(|x| !(x.abs() <= SAFE && x.fract() == 0.))
        || p[6] < 0.
        || p[6] > 1.
        || p[7] != 0.
        || p[8..]
            .iter()
            .any(|&x| !(0. ..=u32::MAX as f64).contains(&x))
    {
        return -1;
    }
    let mut state = State {
        score: p[5] as i64,
        pressed: p[6] != 0.,
        ..Default::default()
    };
    for (v, words) in state.spent.iter_mut().zip(p[8..].chunks_exact(2)) {
        *v = words[0] as u64 | ((words[1] as u64) << 32);
    }
    let arg = p[1] as i64;
    p[4] = match (p[0] as i64, arg) {
        (0, 0..=1) => state.begin(arg != 0) as u8 as f64,
        (1, 0..=255) if p[3] == 0. || p[3] == 1. => {
            state.gate(arg as u8, p[2] as i64, p[3] != 0.) as u8 as f64
        }
        (2, 0..=255) => {
            state.spend(arg as u8);
            0.
        }
        (3, -10000..=10000) => {
            state.award(arg as i32);
            0.
        }
        (4, 1..=2) => {
            state.finish(if arg == 1 { Status::Won } else { Status::Lost });
            0.
        }
        (5, 1..=1000000) => {
            p[7] = state.end(arg) as u8 as f64;
            0.
        }
        _ => return -1,
    };
    if (state.score as f64).abs() > SAFE {
        return -1;
    }
    p[5] = state.score as f64;
    p[6] = state.pressed as u8 as f64;
    if let Some(status) = state.finish {
        p[7] = status as u8 as f64;
    }
    for (v, words) in state.spent.iter().zip(p[8..].chunks_exact_mut(2)) {
        words[0] = (*v as u32) as f64;
        words[1] = (*v >> 32) as f64;
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_once_bit_survives_roundtrip() {
        let mut p = [0.; 16];
        p[3] = 1.;
        for i in (0..256).rev() {
            p[1] = i as f64;
            p[0] = 1.;
            assert_eq!(run(&mut p), 0);
            assert_eq!(p[4], 0.);
            p[0] = 2.;
            assert_eq!(run(&mut p), 0);
            p[0] = 1.;
            assert_eq!(run(&mut p), 0);
            assert_eq!(p[4], 1.);
        }
        p[1] = 256.;
        assert_eq!(run(&mut p), -1);
    }
    #[test]
    fn ordered_rules() {
        let mut s = State::default();
        assert!(s.begin(true));
        assert!(!s.begin(true));
        assert_eq!(s.gate(0, 1, false), Decision::MinScore);
        s.award(1);
        assert_eq!(s.gate(0, 1, false), Decision::Touching);
        assert_eq!(s.gate(0, 1, true), Decision::Fired);
        s.spend(0);
        assert_eq!(s.gate(0, 2, false), Decision::Once);
        s.finish(Status::Lost);
        assert_eq!(s.end(1), Status::Lost);
    }
}
