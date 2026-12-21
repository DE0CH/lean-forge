use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};

/// FSRS-5 default parameter weights (19 weights, standard defaults).
const W: [f64; 19] = [
    0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925,
    1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];

/// Power forgetting curve decay constants (FSRS-4.5 / FSRS-5).
const DECAY: f64 = -0.5;
const FACTOR: f64 = 19.0 / 81.0;

/// Desired retention target (90%).
pub const DEFAULT_DESIRED_RETENTION: f64 = 0.90;

/// Minimum prerequisite stability (in days) before dependent frontier nodes unlock.
pub const PREREQ_UNLOCK_STABILITY_DAYS: f64 = 2.0;

/// Below this retrievability, a prerequisite triggers an automatic warm-up drill before frontier work.
pub const PREREQ_DECAY_WARMUP_THRESHOLD: f64 = 0.85;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Rating {
    Again = 1,
    Hard = 2,
    Good = 3,
    Easy = 4,
}

impl Rating {
    pub fn as_f64(self) -> f64 {
        (self as u8) as f64
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemoryState {
    pub stability: f64,
    pub difficulty: f64,
    pub reps: u32,
    pub lapses: u32,
    pub last_reviewed_at: Option<DateTime<Utc>>,
    pub due_at: Option<DateTime<Utc>>,
}

impl Default for MemoryState {
    fn default() -> Self {
        Self {
            stability: 0.0,
            difficulty: 0.0,
            reps: 0,
            lapses: 0,
            last_reviewed_at: None,
            due_at: None,
        }
    }
}

/// Computes current retrievability R(t, S) in [0, 1].
pub fn retrievability(elapsed_days: f64, stability: f64) -> f64 {
    if stability <= 0.0 {
        return 0.0;
    }
    if elapsed_days <= 0.0 {
        return 1.0;
    }
    (1.0 + FACTOR * elapsed_days / stability).powf(DECAY)
}

/// Computes current retrievability at `now` for a memory state.
pub fn current_retrievability(state: &MemoryState, now: DateTime<Utc>) -> f64 {
    match state.last_reviewed_at {
        Some(last) if state.stability > 0.0 => {
            let elapsed_secs = (now - last).num_seconds().max(0) as f64;
            retrievability(elapsed_secs / 86_400.0, state.stability)
        }
        _ => 0.0,
    }
}

/// Computes next interval in days for a given stability and desired retention.
pub fn next_interval_days(stability: f64, desired_retention: f64) -> f64 {
    let r = desired_retention.clamp(0.70, 0.99);
    let interval = (stability / FACTOR) * (r.powf(1.0 / DECAY) - 1.0);
    interval.max(0.25)
}

fn init_stability(rating: Rating) -> f64 {
    W[(rating as usize) - 1].max(0.1)
}

fn init_difficulty(rating: Rating) -> f64 {
    let g = rating.as_f64();
    let d0 = W[4] - (W[5] * (g - 1.0)).exp() + 1.0;
    d0.clamp(1.0, 10.0)
}

fn next_difficulty(d: f64, rating: Rating) -> f64 {
    let g = rating.as_f64();
    let delta_d = -W[6] * (g - 3.0);
    let damped = d + delta_d * (10.0 - d) / 9.0;
    // Mean reversion toward initial difficulty of Easy/Good (W[4])
    let d0_easy = init_difficulty(Rating::Easy);
    let reverted = W[7] * d0_easy + (1.0 - W[7]) * damped;
    reverted.clamp(1.0, 10.0)
}

fn next_recall_stability(d: f64, s: f64, r: f64, rating: Rating) -> f64 {
    let hard_penalty = if rating == Rating::Hard { W[15] } else { 1.0 };
    let easy_bonus = if rating == Rating::Easy { W[16] } else { 1.0 };
    let growth = 1.0
        + W[8].exp()
            * (11.0 - d)
            * s.powf(-W[9])
            * ((W[10] * (1.0 - r)).exp() - 1.0)
            * hard_penalty
            * easy_bonus;
    (s * growth).max(0.1)
}

fn next_forget_stability(d: f64, s: f64, r: f64) -> f64 {
    let s_new = W[11]
        * d.powf(-W[12])
        * ((s + 1.0).powf(W[13]) - 1.0)
        * (W[14] * (1.0 - r)).exp();
    s_new.min(s).max(0.1)
}

fn short_term_stability(s: f64, rating: Rating) -> f64 {
    let g = rating.as_f64();
    (s * (W[17] * (g - 3.0 + W[18])).exp()).max(0.1)
}

/// Applies one FSRS-5 review transition to a node's memory state.
pub fn review(
    state: &MemoryState,
    rating: Rating,
    now: DateTime<Utc>,
    desired_retention: f64,
) -> MemoryState {
    let (new_s, new_d, new_lapses) = if state.reps == 0 || state.stability <= 0.0 {
        let s = init_stability(rating);
        let d = init_difficulty(rating);
        let lapses = if rating == Rating::Again { 1 } else { 0 };
        (s, d, state.lapses + lapses)
    } else {
        let elapsed_days = state
            .last_reviewed_at
            .map(|t| (now - t).num_seconds().max(0) as f64 / 86_400.0)
            .unwrap_or(0.0);
        let r = retrievability(elapsed_days, state.stability);
        let d = next_difficulty(state.difficulty, rating);
        let s = if elapsed_days < 0.5 {
            // Same-day review uses FSRS-5 short-term stability update
            short_term_stability(state.stability, rating)
        } else if rating == Rating::Again {
            next_forget_stability(state.difficulty, state.stability, r)
        } else {
            next_recall_stability(state.difficulty, state.stability, r, rating)
        };
        let lapses = if rating == Rating::Again { 1 } else { 0 };
        (s, d, state.lapses + lapses)
    };

    let interval_secs = if rating == Rating::Again {
        // Re-test quickly in 10 minutes
        600
    } else {
        (next_interval_days(new_s, desired_retention) * 86_400.0).round() as i64
    };

    MemoryState {
        stability: new_s,
        difficulty: new_d,
        reps: state.reps + 1,
        lapses: new_lapses,
        last_reviewed_at: Some(now),
        due_at: Some(now + Duration::seconds(interval_secs)),
    }
}

/// Suggests an FSRS rating based on objective attempt telemetry (attempts, hints used, elapsed seconds).
pub fn suggest_rating(attempts: u32, hints_used: u32, elapsed_secs: u64) -> Rating {
    if hints_used >= 2 || attempts >= 5 {
        Rating::Hard
    } else if hints_used == 1 || attempts >= 3 || elapsed_secs > 180 {
        Rating::Good
    } else if attempts <= 1 && hints_used == 0 && elapsed_secs <= 45 {
        Rating::Easy
    } else {
        Rating::Good
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeStatus {
    Locked,
    Available,
    Learning,
    Mastered,
    ReviewDue,
    Decaying,
}

/// Derives a concept node's display & gating status from its own memory state and its prerequisites.
pub fn compute_node_status(
    state: &MemoryState,
    prereq_states: &[&MemoryState],
    now: DateTime<Utc>,
) -> NodeStatus {
    let prereqs_met = prereq_states
        .iter()
        .all(|p| p.reps > 0 && p.stability >= PREREQ_UNLOCK_STABILITY_DAYS);

    if state.reps == 0 {
        return if prereqs_met {
            NodeStatus::Available
        } else {
            NodeStatus::Locked
        };
    }

    let r = current_retrievability(state, now);
    let is_due = state.due_at.map(|due| now >= due).unwrap_or(false);

    if r < PREREQ_DECAY_WARMUP_THRESHOLD {
        NodeStatus::Decaying
    } else if is_due {
        NodeStatus::ReviewDue
    } else if state.stability >= 7.0 {
        NodeStatus::Mastered
    } else {
        NodeStatus::Learning
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_good_rating_sets_reasonable_interval() {
        let now = Utc::now();
        let s0 = MemoryState::default();
        let s1 = review(&s0, Rating::Good, now, DEFAULT_DESIRED_RETENTION);
        assert_eq!(s1.reps, 1);
        assert_eq!(s1.lapses, 0);
        assert!(s1.stability > 2.0 && s1.stability < 5.0);
        let due = s1.due_at.unwrap();
        let days = (due - now).num_seconds() as f64 / 86_400.0;
        assert!(days > 2.0 && days < 5.0);
    }

    #[test]
    fn repeated_good_reviews_grow_stability_monotonically() {
        let mut now = Utc::now();
        let mut state = MemoryState::default();
        let mut prev_s = 0.0;
        for _ in 0..5 {
            state = review(&state, Rating::Good, now, DEFAULT_DESIRED_RETENTION);
            assert!(state.stability > prev_s);
            prev_s = state.stability;
            now = state.due_at.unwrap();
        }
        assert!(state.stability > 20.0);
    }

    #[test]
    fn again_rating_reduces_stability_and_increments_lapses() {
        let t0 = Utc::now();
        let s1 = review(
            &MemoryState::default(),
            Rating::Easy,
            t0,
            DEFAULT_DESIRED_RETENTION,
        );
        let t1 = t0 + Duration::days(10);
        let s2 = review(&s1, Rating::Again, t1, DEFAULT_DESIRED_RETENTION);
        assert_eq!(s2.lapses, 1);
        assert!(s2.stability < s1.stability);
        assert_eq!((s2.due_at.unwrap() - t1).num_seconds(), 600);
    }

    #[test]
    fn retrievability_decays_over_time() {
        let r0 = retrievability(0.0, 5.0);
        let r_at_s = retrievability(5.0, 5.0);
        let r_late = retrievability(25.0, 5.0);
        assert!((r0 - 1.0).abs() < 1e-9);
        assert!((r_at_s - 0.9).abs() < 1e-6);
        assert!(r_late < 0.7);
    }

    #[test]
    fn prereq_gating_locks_until_stability_reached() {
        let now = Utc::now();
        let empty = MemoryState::default();
        assert_eq!(compute_node_status(&empty, &[], now), NodeStatus::Available);

        let weak_prereq = review(&empty, Rating::Again, now, DEFAULT_DESIRED_RETENTION);
        assert_eq!(
            compute_node_status(&empty, &[&weak_prereq], now),
            NodeStatus::Locked
        );

        let strong_prereq = review(&empty, Rating::Good, now, DEFAULT_DESIRED_RETENTION);
        assert_eq!(
            compute_node_status(&empty, &[&strong_prereq], now),
            NodeStatus::Available
        );
    }

    #[test]
    fn rating_suggestion_reflects_effort() {
        assert_eq!(suggest_rating(1, 0, 30), Rating::Easy);
        assert_eq!(suggest_rating(2, 0, 75), Rating::Good);
        assert_eq!(suggest_rating(1, 2, 40), Rating::Hard);
        assert_eq!(suggest_rating(5, 0, 40), Rating::Hard);
    }
}
