use crate::drills::Drill;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XRayInfo {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: String,
    pub value: Option<String>,
    pub explicit_value: Option<String>,
    pub axioms: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Diagnostic {
    pub line: u32,
    pub character: u32,
    pub severity: u32, // 1=error, 2=warning, 3=info, 4=hint
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckResponse {
    pub ok: bool,
    pub passed: bool,
    pub status_message: String,
    pub diagnostics: Vec<Diagnostic>,
    pub goal: Option<String>,
    pub term_goal: Option<String>,
    pub xray: Option<XRayInfo>,
    pub rule_violations: Vec<String>,
    pub elapsed_ms: u64,
}

/// Strips Lean 4 comments (`-- ...` and nested `/- ... -/`) and string literals,
/// returning standalone identifier/keyword tokens outside strings and comments.
pub fn extract_code_tokens(src: &str) -> Vec<String> {
    let bytes = src.as_bytes();
    let mut i = 0;
    let mut block_depth: usize = 0;
    let mut tokens = Vec::new();

    while i < bytes.len() {
        // Inside nested block comment `/- ... -/`
        if block_depth > 0 {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'-' {
                block_depth += 1;
                i += 2;
            } else if i + 1 < bytes.len() && bytes[i] == b'-' && bytes[i + 1] == b'/' {
                block_depth -= 1;
                i += 2;
            } else {
                i += 1;
            }
            continue;
        }

        // Start of line comment `--`
        if i + 1 < bytes.len() && bytes[i] == b'-' && bytes[i + 1] == b'-' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Start of block comment `/-`
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'-' {
            block_depth = 1;
            i += 2;
            continue;
        }

        // String literal `"..."`
        if bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                } else if bytes[i] == b'"' {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Identifier/keyword token
        let rest = &src[i..];
        let ch = rest.chars().next().unwrap();
        if ch.is_alphabetic() || ch == '_' {
            let start = i;
            i += ch.len_utf8();
            while i < bytes.len() {
                let c2 = src[i..].chars().next().unwrap();
                if c2.is_alphanumeric() || c2 == '_' || c2 == '\'' {
                    i += c2.len_utf8();
                } else {
                    break;
                }
            }
            tokens.push(src[start..i].to_string());
        } else {
            i += ch.len_utf8();
        }
    }

    tokens
}

/// Checks user code against static anti-cheat and mode rules (e.g. no `sorry`, no `by` in Term Forge).
pub fn check_static_rules(drill: &Drill, user_code: &str) -> Vec<String> {
    let tokens = extract_code_tokens(user_code);
    let mut violations = Vec::new();

    for banned in ["sorry", "admit", "axiom", "unsafe", "implemented_by", "extern"] {
        if tokens.iter().any(|t| t == banned) {
            violations.push(format!("Disallowed keyword `{}` in submission.", banned));
        }
    }

    if drill.forbid_tactics && tokens.iter().any(|t| t == "by") {
        violations.push(
            "Term Forge drill: tactic mode (`by`) is disabled. Construct a raw proof term instead."
                .to_string(),
        );
    }

    violations
}

/// Assembles the full Lean 4 document submitted to `lean --server`, returning
/// `(full_document, user_line_offset)` so cursor positions and diagnostic line numbers map back accurately.
pub fn assemble_lean_document(drill: &Drill, user_code: &str, include_verification: bool) -> (String, u32) {
    let header = "import LeanForge.Harness\n";
    let user_line_offset = 1u32; // line 0 is `import LeanForge.Harness`

    let mut doc = String::with_capacity(user_code.len() + 512);
    doc.push_str(header);
    doc.push_str(user_code);
    if !user_code.ends_with('\n') {
        doc.push('\n');
    }

    if include_verification {
        doc.push_str("\n-- LEAN_FORGE_VERIFY_BOUNDARY\n");
        if let Some(footer) = &drill.verify_footer {
            doc.push_str(footer.trim());
            doc.push('\n');
        }
        if let (Some(decl), Some(expected_ty)) = (&drill.verify_decl, &drill.expected_type) {
            doc.push_str(&format!(
                "section LeanForgeVerify\n  example : {} := @{}\nend LeanForgeVerify\n",
                expected_ty.trim(),
                decl.trim()
            ));
        }
        if let Some(decl) = &drill.verify_decl {
            doc.push_str(&format!("#drill_xray {}\n", decl.trim()));
        }
    }

    (doc, user_line_offset)
}

/// Parses `LEAN_FORGE_XRAY:{...}` diagnostic emitted by `#drill_xray` and filters it out from user diagnostics.
pub fn extract_xray_and_filter_diagnostics(
    raw_diagnostics: Vec<Diagnostic>,
    user_line_offset: u32,
    user_line_count: u32,
) -> (Option<XRayInfo>, Vec<Diagnostic>, Vec<String>) {
    let mut xray: Option<XRayInfo> = None;
    let mut user_diags = Vec::new();
    let mut verify_errors = Vec::new();

    for d in raw_diagnostics {
        if let Some(json_str) = d.message.strip_prefix("LEAN_FORGE_XRAY:") {
            if let Ok(parsed) = serde_json::from_str::<XRayInfo>(json_str.trim()) {
                xray = Some(parsed);
            }
            continue;
        }
        let adjusted_line = d.line.saturating_sub(user_line_offset);
        if adjusted_line >= user_line_count {
            // Diagnostic came from hidden verification footer (e.g., wrong type signature or missing decl)
            if d.severity == 1 {
                verify_errors.push(format!("Verification failed: {}", d.message));
            }
        } else {
            user_diags.push(Diagnostic {
                line: adjusted_line,
                character: d.character,
                severity: d.severity,
                message: d.message,
            });
        }
    }

    (xray, user_diags, verify_errors)
}

/// Validates kernel axioms reported by `#drill_xray` against the drill's `allowed_axioms`.
pub fn check_axioms(drill: &Drill, xray: Option<&XRayInfo>) -> Vec<String> {
    let mut violations = Vec::new();
    let Some(info) = xray else {
        return violations;
    };
    let allowed: HashSet<&str> = drill.allowed_axioms.iter().map(|s| s.as_str()).collect();
    for ax in &info.axioms {
        if ax == "sorryAx" {
            violations.push("Proof still depends on `sorryAx`.".to_string());
        } else if !allowed.contains(ax.as_str()) {
            violations.push(format!(
                "Proof depends on axiom `{}` which is not allowed in this drill (allowed: {}).",
                ax,
                if drill.allowed_axioms.is_empty() {
                    "none — constructive proof required".to_string()
                } else {
                    drill.allowed_axioms.join(", ")
                }
            ));
        }
    }
    violations
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drills::DrillMode;

    fn sample_drill(forbid_tactics: bool) -> Drill {
        Drill {
            id: "T1".into(),
            node_id: "S1.1".into(),
            title: "Test".into(),
            mode: DrillMode::TermForge,
            capstone: false,
            prompt: "".into(),
            starter_code: "".into(),
            verify_decl: Some("foo".into()),
            expected_type: Some("Nat → Nat".into()),
            verify_footer: None,
            forbid_tactics,
            allowed_axioms: vec![],
            hints: vec![],
            reference_solution: "".into(),
            explanation: None,
            predict_question: None,
            predict_choices: vec![],
            predict_answer_index: None,
            variants: vec![],
        }
    }

    #[test]
    fn token_extractor_ignores_comments_and_strings() {
        let src = r#"
-- sorry by axiom
/- nested /- by sorry -/ still comment -/
def s := "by sorry"
def foo (x : Nat) : Nat := x
"#;
        let toks = extract_code_tokens(src);
        assert!(!toks.contains(&"sorry".to_string()));
        assert!(!toks.contains(&"by".to_string()));
        assert!(toks.contains(&"foo".to_string()));
    }

    #[test]
    fn forbid_tactics_catches_by_but_allows_termination_by() {
        let d = sample_drill(true);
        assert!(!check_static_rules(&d, "def f := by exact 1").is_empty());
        assert!(check_static_rules(&d, "def f (n : Nat) := n\ntermination_by n").is_empty());
    }

    #[test]
    fn axiom_check_rejects_classical_when_constructive() {
        let d = sample_drill(false);
        let xray = XRayInfo {
            name: "foo".into(),
            ty: "Prop".into(),
            value: None,
            explicit_value: None,
            axioms: vec!["Classical.choice".into()],
        };
        assert_eq!(check_axioms(&d, Some(&xray)).len(), 1);
    }
}
