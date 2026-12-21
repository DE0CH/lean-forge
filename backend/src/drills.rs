use crate::fsrs::{
    compute_node_status, current_retrievability, MemoryState, NodeStatus,
    PREREQ_DECAY_WARMUP_THRESHOLD,
};
use anyhow::{bail, Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DrillMode {
    TermForge,
    Bridge,
    BuildCore,
    Diagnose,
    Predict,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StageMeta {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConceptNode {
    pub id: String,
    pub stage_id: String,
    pub title: String,
    #[serde(default)]
    pub prereqs: Vec<String>,
    pub primer: String,
    pub example_code: String,
    #[serde(default)]
    pub lesson: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DrillVariant {
    pub label: String,
    pub replacements: Vec<[String; 2]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Drill {
    pub id: String,
    pub node_id: String,
    pub title: String,
    pub mode: DrillMode,
    #[serde(default)]
    pub capstone: bool,
    pub prompt: String,
    pub starter_code: String,
    #[serde(default)]
    pub verify_decl: Option<String>,
    #[serde(default)]
    pub expected_type: Option<String>,
    #[serde(default)]
    pub verify_footer: Option<String>,
    #[serde(default)]
    pub forbid_tactics: bool,
    #[serde(default)]
    pub allowed_axioms: Vec<String>,
    #[serde(default)]
    pub hints: Vec<String>,
    pub reference_solution: String,
    #[serde(default)]
    pub explanation: Option<String>,
    #[serde(default)]
    pub predict_question: Option<String>,
    #[serde(default)]
    pub predict_choices: Vec<String>,
    #[serde(default)]
    pub predict_answer_index: Option<usize>,
    #[serde(default)]
    pub variants: Vec<DrillVariant>,
}

#[derive(Debug, Deserialize)]
struct StageFile {
    stage: StageMeta,
    nodes: Vec<RawNode>,
    drills: Vec<Drill>,
}

#[derive(Debug, Deserialize)]
struct RawNode {
    id: String,
    title: String,
    #[serde(default)]
    prereqs: Vec<String>,
    primer: String,
    example_code: String,
}

#[derive(Debug, Clone)]
pub struct DrillBank {
    pub stages: Vec<StageMeta>,
    pub nodes: Vec<ConceptNode>,
    pub drills: Vec<Drill>,
    node_index: HashMap<String, usize>,
    drill_index: HashMap<String, usize>,
    node_drills: HashMap<String, Vec<usize>>,
}

impl DrillBank {
    pub fn load_from_dir(dir: &Path) -> Result<Self> {
        let stages_dir = dir.join("stages");
        let mut entries: Vec<_> = std::fs::read_dir(&stages_dir)
            .with_context(|| format!("reading stages directory {}", stages_dir.display()))?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("toml"))
            .collect();
        entries.sort();

        if entries.is_empty() {
            bail!("no stage .toml files found in {}", stages_dir.display());
        }

        let mut stages = Vec::new();
        let mut nodes = Vec::new();
        let mut drills = Vec::new();

        let lessons_dir = dir.join("lessons");

        for path in entries {
            let raw = std::fs::read_to_string(&path)
                .with_context(|| format!("reading {}", path.display()))?;
            let parsed: StageFile =
                toml::from_str(&raw).with_context(|| format!("parsing {}", path.display()))?;
            let stage_id = parsed.stage.id.clone();
            stages.push(parsed.stage);
            for rn in parsed.nodes {
                let lesson_path = lessons_dir.join(format!("{}.md", rn.id));
                let lesson = if lesson_path.exists() {
                    let md = std::fs::read_to_string(&lesson_path)
                        .with_context(|| format!("reading lesson {}", lesson_path.display()))?;
                    let trimmed = md.trim().to_string();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed)
                    }
                } else {
                    None
                };
                nodes.push(ConceptNode {
                    id: rn.id,
                    stage_id: stage_id.clone(),
                    title: rn.title,
                    prereqs: rn.prereqs,
                    primer: rn.primer.trim().to_string(),
                    example_code: rn.example_code.trim().to_string(),
                    lesson,
                });
            }
            drills.extend(parsed.drills);
        }

        stages.sort_by_key(|s| s.number);

        let mut node_index = HashMap::new();
        for (i, n) in nodes.iter().enumerate() {
            if node_index.insert(n.id.clone(), i).is_some() {
                bail!("duplicate node id: {}", n.id);
            }
        }

        let mut drill_index = HashMap::new();
        let mut node_drills: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, d) in drills.iter().enumerate() {
            if drill_index.insert(d.id.clone(), i).is_some() {
                bail!("duplicate drill id: {}", d.id);
            }
            if !node_index.contains_key(&d.node_id) {
                bail!("drill {} references unknown node {}", d.id, d.node_id);
            }
            node_drills.entry(d.node_id.clone()).or_default().push(i);
        }

        let bank = Self {
            stages,
            nodes,
            drills,
            node_index,
            drill_index,
            node_drills,
        };
        bank.validate_dag()?;
        Ok(bank)
    }

    pub fn validate_dag(&self) -> Result<()> {
        // Verify all prerequisites exist
        for node in &self.nodes {
            for prereq in &node.prereqs {
                if !self.node_index.contains_key(prereq) {
                    bail!("node {} has unknown prereq {}", node.id, prereq);
                }
            }
            if self.drills_for_node(&node.id).is_empty() {
                bail!("node {} has zero drills", node.id);
            }
        }
        // Check acyclicity via DFS
        let mut state: HashMap<&str, u8> = HashMap::new(); // 0=unvisited, 1=visiting, 2=done
        fn dfs<'a>(
            id: &'a str,
            bank: &'a DrillBank,
            state: &mut HashMap<&'a str, u8>,
        ) -> Result<()> {
            state.insert(id, 1);
            if let Some(node) = bank.get_node(id) {
                for p in &node.prereqs {
                    match state.get(p.as_str()).copied().unwrap_or(0) {
                        1 => bail!("cycle detected in concept DAG involving {} -> {}", id, p),
                        0 => dfs(p.as_str(), bank, state)?,
                        _ => {}
                    }
                }
            }
            state.insert(id, 2);
            Ok(())
        }
        for node in &self.nodes {
            if state.get(node.id.as_str()).copied().unwrap_or(0) == 0 {
                dfs(&node.id, self, &mut state)?;
            }
        }
        Ok(())
    }

    pub fn get_node(&self, id: &str) -> Option<&ConceptNode> {
        self.node_index.get(id).map(|&i| &self.nodes[i])
    }

    pub fn get_drill(&self, id: &str) -> Option<&Drill> {
        self.drill_index.get(id).map(|&i| &self.drills[i])
    }

    pub fn drills_for_node(&self, node_id: &str) -> Vec<&Drill> {
        self.node_drills
            .get(node_id)
            .map(|idxs| idxs.iter().map(|&i| &self.drills[i]).collect())
            .unwrap_or_default()
    }
}

/// Applies variant index (0 = canonical, 1.. = variant[index-1]) cleanly on identifier boundaries.
pub fn apply_variant(drill: &Drill, variant_index: usize) -> (Drill, Option<String>) {
    if variant_index == 0 || drill.variants.is_empty() {
        return (drill.clone(), None);
    }
    let v = &drill.variants[(variant_index - 1) % drill.variants.len()];
    let apply = |text: &str| replace_identifiers(text, &v.replacements);

    let mut out = drill.clone();
    out.prompt = apply(&out.prompt);
    out.starter_code = apply(&out.starter_code);
    out.reference_solution = apply(&out.reference_solution);
    out.verify_decl = out.verify_decl.as_deref().map(apply);
    out.expected_type = out.expected_type.as_deref().map(apply);
    out.verify_footer = out.verify_footer.as_deref().map(apply);
    out.hints = out.hints.iter().map(|h| apply(h)).collect();
    out.explanation = out.explanation.as_deref().map(apply);
    (out, Some(v.label.clone()))
}

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '\''
}

/// Replaces whole Lean identifier tokens simultaneously (single pass so swapping A<->B is safe).
pub fn replace_identifiers(input: &str, replacements: &[[String; 2]]) -> String {
    if replacements.is_empty() {
        return input.to_string();
    }
    let map: HashMap<&str, &str> = replacements
        .iter()
        .map(|[from, to]| (from.as_str(), to.as_str()))
        .collect();

    let mut out = String::with_capacity(input.len());
    let mut chars = input.char_indices().peekable();
    while let Some(&(start, ch)) = chars.peek() {
        if is_ident_char(ch) {
            let mut end = start + ch.len_utf8();
            chars.next();
            while let Some(&(idx, c2)) = chars.peek() {
                if is_ident_char(c2) {
                    end = idx + c2.len_utf8();
                    chars.next();
                } else {
                    break;
                }
            }
            let tok = &input[start..end];
            if let Some(rep) = map.get(tok) {
                out.push_str(rep);
            } else {
                out.push_str(tok);
            }
        } else {
            out.push(ch);
            chars.next();
        }
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionSlotKind {
    PrereqWarmup,
    Review,
    Frontier,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionItem {
    pub drill_id: String,
    pub node_id: String,
    pub variant_index: usize,
    pub kind: SessionSlotKind,
    pub reason: String,
}

/// Plans a daily session of up to `limit` drills (default 8):
/// - ~60% spaced reviews (prioritizing decaying and overdue nodes)
/// - ~40% unlocked frontier drills (injecting a prerequisite warm-up first if any prereq R < 0.85)
pub fn plan_session(
    bank: &DrillBank,
    memory: &HashMap<String, (MemoryState, usize)>,
    solved_drills: &HashMap<String, u32>,
    now: DateTime<Utc>,
    limit: usize,
) -> Vec<SessionItem> {
    let default_mem = MemoryState::default();
    let mut review_candidates: Vec<(&ConceptNode, f64, usize)> = Vec::new();
    let mut frontier_candidates: Vec<&ConceptNode> = Vec::new();

    for node in &bank.nodes {
        let (state, cursor) = memory
            .get(&node.id)
            .map(|(m, c)| (m, *c))
            .unwrap_or((&default_mem, 0));
        let prereq_states: Vec<&MemoryState> = node
            .prereqs
            .iter()
            .map(|p| memory.get(p).map(|(m, _)| m).unwrap_or(&default_mem))
            .collect();
        let status = compute_node_status(state, &prereq_states, now);
        match status {
            NodeStatus::Decaying | NodeStatus::ReviewDue => {
                let r = current_retrievability(state, now);
                review_candidates.push((node, r, cursor));
            }
            NodeStatus::Available | NodeStatus::Learning => {
                frontier_candidates.push(node);
            }
            NodeStatus::Locked | NodeStatus::Mastered => {}
        }
    }

    // Lowest retrievability reviewed first
    review_candidates.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));

    let review_budget = ((limit as f64) * 0.6).round() as usize;
    let mut plan: Vec<SessionItem> = Vec::new();
    let mut used_drills: HashSet<String> = HashSet::new();
    let mut warmed_prereqs: HashSet<String> = HashSet::new();

    // 1. Add due reviews (rotating drills + variants via node cursor)
    for (node, r, cursor) in review_candidates.into_iter().take(review_budget) {
        let drills = bank.drills_for_node(&node.id);
        if drills.is_empty() {
            continue;
        }
        let drill = drills[cursor % drills.len()];
        let variant_idx = if drill.variants.is_empty() {
            0
        } else {
            ((cursor / drills.len()) + 1) % (drill.variants.len() + 1)
        };
        if used_drills.insert(drill.id.clone()) {
            plan.push(SessionItem {
                drill_id: drill.id.clone(),
                node_id: node.id.clone(),
                variant_index: variant_idx,
                kind: SessionSlotKind::Review,
                reason: format!("Review due ({:.0}% estimated recall)", r * 100.0),
            });
        }
    }

    // 2. Fill remaining slots with frontier drills (and prerequisite decay warm-ups)
    for node in frontier_candidates {
        if plan.len() >= limit {
            break;
        }
        // Check if any prerequisite has decayed below warm-up threshold
        for prereq_id in &node.prereqs {
            if plan.len() >= limit {
                break;
            }
            if warmed_prereqs.contains(prereq_id) {
                continue;
            }
            if let Some((pm, pcursor)) = memory.get(prereq_id) {
                let pr = current_retrievability(pm, now);
                if pm.reps > 0 && pr < PREREQ_DECAY_WARMUP_THRESHOLD {
                    let pdrills = bank.drills_for_node(prereq_id);
                    if !pdrills.is_empty() {
                        let pd = pdrills[*pcursor % pdrills.len()];
                        if used_drills.insert(pd.id.clone()) {
                            warmed_prereqs.insert(prereq_id.clone());
                            plan.push(SessionItem {
                                drill_id: pd.id.clone(),
                                node_id: prereq_id.clone(),
                                variant_index: if pd.variants.is_empty() { 0 } else { 1 },
                                kind: SessionSlotKind::PrereqWarmup,
                                reason: format!(
                                    "Warm-up for {} ({} recall at {:.0}%)",
                                    node.id,
                                    prereq_id,
                                    pr * 100.0
                                ),
                            });
                        }
                    }
                }
            }
        }

        if plan.len() >= limit {
            break;
        }

        // Prefer unsolved drills in this frontier node
        let drills = bank.drills_for_node(&node.id);
        for drill in drills {
            if plan.len() >= limit {
                break;
            }
            let solved = solved_drills.get(&drill.id).copied().unwrap_or(0);
            if solved == 0 && used_drills.insert(drill.id.clone()) {
                plan.push(SessionItem {
                    drill_id: drill.id.clone(),
                    node_id: node.id.clone(),
                    variant_index: 0,
                    kind: SessionSlotKind::Frontier,
                    reason: format!("New concept in {}", node.id),
                });
            }
        }
    }

    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_identifier_swap_preserves_substrings() {
        let src = "def flip {α β : Type} (f : α → β) : α_extra → β := fun a => f a";
        let out = replace_identifiers(
            src,
            &[
                ["α".to_string(), "β".to_string()],
                ["β".to_string(), "α".to_string()],
            ],
        );
        assert_eq!(
            out,
            "def flip {β α : Type} (f : β → α) : α_extra → α := fun a => f a"
        );
    }

    #[test]
    fn drill_bank_loads_and_fresh_session_starts_at_s0_1() {
        let bank = DrillBank::load_from_dir(Path::new("../drills")).expect("load drill bank");
        assert_eq!(bank.stages[0].id, "S0");
        assert_eq!(bank.nodes[0].id, "S0.1");
        for node in bank
            .nodes
            .iter()
            .filter(|n| matches!(n.stage_id.as_str(), "S0" | "S1" | "S2" | "S3"))
        {
            let lesson = node
                .lesson
                .as_deref()
                .unwrap_or_else(|| panic!("expected lesson for {}", node.id));
            assert!(lesson.len() > 200, "lesson for {} is too short", node.id);
        }
        let plan = plan_session(&bank, &HashMap::new(), &HashMap::new(), Utc::now(), 8);
        assert!(!plan.is_empty());
        assert!(plan.iter().all(|item| item.node_id == "S0.1"));
    }
}
