mod db;
mod drills;
mod fsrs;
mod grader;
mod lean_lsp;

use anyhow::{bail, Result};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use clap::{Parser, Subcommand};
use db::Database;
use drills::{apply_variant, plan_session, Drill, DrillBank, DrillMode, SessionItem};
use fsrs::{
    compute_node_status, current_retrievability, review, suggest_rating, MemoryState, NodeStatus,
    Rating, DEFAULT_DESIRED_RETENTION,
};
use grader::{
    assemble_lean_document, check_axioms, check_static_rules, extract_xray_and_filter_diagnostics,
    CheckResponse, Diagnostic,
};
use lean_lsp::LeanPool;
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use tracing::{info, warn};

#[derive(Parser)]
#[command(name = "lean-forge", about = "Interactive Lean 4 & Type Theory Trainer")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Start the HTTP API + frontend server with warm Lean 4 LSP workers.
    Serve {
        #[arg(long, default_value_t = 3000)]
        port: u16,
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        #[arg(long, default_value = "./data")]
        data_dir: PathBuf,
        #[arg(long, default_value = "./drills")]
        drills_dir: PathBuf,
        #[arg(long, default_value = "./lean-env")]
        lean_env: PathBuf,
        #[arg(long, default_value = "./frontend/dist")]
        static_dir: PathBuf,
        #[arg(long, default_value_t = 2)]
        workers: usize,
    },
    /// Verify the entire drill bank: DAG structure, every reference solution, and variants against Lean 4.
    VerifyBank {
        #[arg(long, default_value = "./drills")]
        drills_dir: PathBuf,
        #[arg(long, default_value = "./lean-env")]
        lean_env: PathBuf,
        #[arg(long, default_value_t = 4)]
        workers: usize,
        /// Optional stage prefix filter (e.g. "S1" or "S1.1")
        #[arg(long)]
        filter: Option<String>,
    },
}

struct AppState {
    bank: DrillBank,
    db: Database,
    lean: LeanPool,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "lean_forge=info,tower_http=info".into()),
        )
        .init();

    let cli = Cli::parse();
    match cli.command {
        Commands::Serve {
            port,
            host,
            data_dir,
            drills_dir,
            lean_env,
            static_dir,
            workers,
        } => {
            let bank = DrillBank::load_from_dir(&drills_dir)?;
            info!(
                "Loaded {} stages, {} concept nodes, {} drills",
                bank.stages.len(),
                bank.nodes.len(),
                bank.drills.len()
            );
            let db = Database::open(&data_dir.join("lean_forge.sqlite"))?;
            let lean = LeanPool::new(lean_env, workers);
            info!("Warming up {} Lean 4 LSP worker(s)...", workers);
            lean.warmup_all().await?;

            let state = Arc::new(AppState { bank, db, lean });

            let api = Router::new()
                .route("/health", get(api_health))
                .route("/curriculum", get(api_curriculum))
                .route("/session", get(api_session))
                .route("/nodes/{id}", get(api_get_node))
                .route(
                    "/lessons/{id}/read",
                    post(api_mark_lesson_read).delete(api_unmark_lesson_read),
                )
                .route("/drills/{id}", get(api_get_drill))
                .route("/check", post(api_check))
                .route("/predict", post(api_predict))
                .route("/review", post(api_review))
                .route("/playground", post(api_playground))
                .with_state(state);

            let cors = CorsLayer::new()
                .allow_origin(Any)
                .allow_methods(Any)
                .allow_headers(Any);

            let mut app = Router::new()
                .route("/healthz", get(api_health))
                .route("/readyz", get(api_health))
                .nest("/api", api)
                .layer(cors);

            if static_dir.exists() {
                let index_html = static_dir.join("index.html");
                app = app.fallback_service(
                    ServeDir::new(&static_dir).fallback(ServeFile::new(index_html)),
                );
            }

            let addr: SocketAddr = format!("{}:{}", host, port).parse()?;
            info!("Lean Forge listening on http://{}", addr);
            let listener = tokio::net::TcpListener::bind(addr).await?;
            axum::serve(listener, app).await?;
            Ok(())
        }
        Commands::VerifyBank {
            drills_dir,
            lean_env,
            workers,
            filter,
        } => verify_bank(drills_dir, lean_env, workers, filter).await,
    }
}

async fn verify_bank(
    drills_dir: PathBuf,
    lean_env: PathBuf,
    workers: usize,
    filter: Option<String>,
) -> Result<()> {
    let bank = DrillBank::load_from_dir(&drills_dir)?;
    println!(
        "DAG valid: {} stages, {} nodes, {} drills",
        bank.stages.len(),
        bank.nodes.len(),
        bank.drills.len()
    );

    let lean = Arc::new(LeanPool::new(lean_env, workers));
    lean.warmup_all().await?;

    let mut targets: Vec<(Drill, usize)> = Vec::new();
    for d in &bank.drills {
        if let Some(ref f) = filter {
            if !d.id.starts_with(f) && !d.node_id.starts_with(f) {
                continue;
            }
        }
        targets.push((d.clone(), 0));
        for v_idx in 1..=d.variants.len() {
            let (vd, _) = apply_variant(d, v_idx);
            targets.push((vd, v_idx));
        }
    }

    let total = targets.len();
    let mut failures = Vec::new();
    let start = Instant::now();

    let mut handles = Vec::new();
    let sem = Arc::new(tokio::sync::Semaphore::new(workers.max(1)));
    for (drill, v_idx) in targets {
        let lean = Arc::clone(&lean);
        let sem = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.unwrap();
            let res = evaluate_drill(&lean, &drill, &drill.reference_solution, None, true).await;
            (drill.id, v_idx, drill.mode, res)
        }));
    }

    let mut passed_count = 0usize;
    for h in handles {
        let (id, v_idx, mode, res) = h.await?;
        match res {
            Ok(check) => {
                let ok = if mode == DrillMode::Predict {
                    // Predict drills just need clean Lean execution of their showcase snippet (no unexpected errors unless intended)
                    check.ok
                } else {
                    check.passed
                };
                if ok {
                    passed_count += 1;
                } else {
                    let msg = format!(
                        "{} (variant {}): {} | rules={:?} | diags={:?}",
                        id, v_idx, check.status_message, check.rule_violations, check.diagnostics
                    );
                    eprintln!("FAIL: {}", msg);
                    failures.push(msg);
                }
            }
            Err(e) => {
                let msg = format!("{} (variant {}): engine error: {}", id, v_idx, e);
                eprintln!("FAIL: {}", msg);
                failures.push(msg);
            }
        }
    }

    println!(
        "Verified {}/{} drill targets in {:.2}s",
        passed_count,
        total,
        start.elapsed().as_secs_f64()
    );
    if !failures.is_empty() {
        bail!("{} drill(s) failed verification", failures.len());
    }
    Ok(())
}

async fn evaluate_drill(
    lean: &LeanPool,
    drill: &Drill,
    user_code: &str,
    cursor: Option<(u32, u32)>,
    verify: bool,
) -> Result<CheckResponse> {
    let t0 = Instant::now();
    let mut rule_violations = if verify && drill.mode != DrillMode::Predict {
        check_static_rules(drill, user_code)
    } else {
        Vec::new()
    };

    let (doc, offset) = assemble_lean_document(drill, user_code, verify && drill.mode != DrillMode::Predict);
    let user_lines = user_code.lines().count().max(1) as u32;
    let lsp_cursor = cursor.map(|(l, c)| (l + offset, c));

    let out = lean.check(&doc, lsp_cursor).await?;
    let (xray, diagnostics, verify_errors) =
        extract_xray_and_filter_diagnostics(out.diagnostics, offset, user_lines);

    rule_violations.extend(verify_errors);
    if verify && drill.mode != DrillMode::Predict {
        rule_violations.extend(check_axioms(drill, xray.as_ref()));
    }

    let has_lean_errors = diagnostics.iter().any(|d| d.severity == 1);
    let ok = !has_lean_errors;
    let passed = verify && ok && rule_violations.is_empty();

    let status_message = if passed {
        "Verified by Lean 4 kernel".to_string()
    } else if !rule_violations.is_empty() {
        rule_violations[0].clone()
    } else if has_lean_errors {
        "Type-check failed — see diagnostics".to_string()
    } else {
        "Live check complete".to_string()
    };

    Ok(CheckResponse {
        ok,
        passed,
        status_message,
        diagnostics,
        goal: out.goal,
        term_goal: out.term_goal,
        xray,
        rule_violations,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    })
}

async fn api_health() -> impl IntoResponse {
    Json(serde_json::json!({ "status": "ok", "engine": "lean4-lsp" }))
}

#[derive(Serialize)]
struct CurriculumResponse {
    stages: Vec<drills::StageMeta>,
    nodes: Vec<NodeView>,
    summary: ProgressSummary,
}

#[derive(Serialize)]
struct NodeView {
    id: String,
    stage_id: String,
    title: String,
    prereqs: Vec<String>,
    primer: String,
    example_code: String,
    has_lesson: bool,
    lesson_read: bool,
    status: NodeStatus,
    stability: f64,
    retrievability: f64,
    reps: u32,
    lapses: u32,
    due_at: Option<String>,
    drills: Vec<DrillSummary>,
}

#[derive(Serialize)]
struct NodeDetailResponse {
    node: drills::ConceptNode,
    stage: drills::StageMeta,
    lesson_read: bool,
    status: NodeStatus,
    stability: f64,
    retrievability: f64,
    reps: u32,
    drills: Vec<DrillSummary>,
}

#[derive(Serialize)]
struct DrillSummary {
    id: String,
    title: String,
    mode: DrillMode,
    capstone: bool,
    solved_count: u32,
    variant_count: usize,
}

#[derive(Serialize)]
struct ProgressSummary {
    total_nodes: usize,
    total_drills: usize,
    solved_drills: usize,
    mastered_nodes: usize,
    due_nodes: usize,
    available_nodes: usize,
}

async fn api_curriculum(State(state): State<Arc<AppState>>) -> Result<Json<CurriculumResponse>, ApiError> {
    let memory = state.db.load_all_node_memory()?;
    let solved = state.db.load_solved_drills()?;
    let read_lessons = state.db.load_read_lessons()?;
    let now = Utc::now();
    let default_mem = MemoryState::default();

    let mut mastered_nodes = 0;
    let mut due_nodes = 0;
    let mut available_nodes = 0;

    let mut nodes = Vec::with_capacity(state.bank.nodes.len());
    for n in &state.bank.nodes {
        let mem = memory.get(&n.id).map(|(m, _)| m).unwrap_or(&default_mem);
        let prereq_states: Vec<&MemoryState> = n
            .prereqs
            .iter()
            .map(|p| memory.get(p).map(|(m, _)| m).unwrap_or(&default_mem))
            .collect();
        let status = compute_node_status(mem, &prereq_states, now);
        match status {
            NodeStatus::Mastered => mastered_nodes += 1,
            NodeStatus::ReviewDue | NodeStatus::Decaying => due_nodes += 1,
            NodeStatus::Available | NodeStatus::Learning => available_nodes += 1,
            NodeStatus::Locked => {}
        }

        let r = current_retrievability(mem, now);
        let drills = state
            .bank
            .drills_for_node(&n.id)
            .into_iter()
            .map(|d| DrillSummary {
                id: d.id.clone(),
                title: d.title.clone(),
                mode: d.mode,
                capstone: d.capstone,
                solved_count: solved.get(&d.id).copied().unwrap_or(0),
                variant_count: d.variants.len(),
            })
            .collect();

        nodes.push(NodeView {
            id: n.id.clone(),
            stage_id: n.stage_id.clone(),
            title: n.title.clone(),
            prereqs: n.prereqs.clone(),
            primer: n.primer.clone(),
            example_code: n.example_code.clone(),
            has_lesson: n.lesson.is_some(),
            lesson_read: read_lessons.contains(&n.id),
            status,
            stability: mem.stability,
            retrievability: r,
            reps: mem.reps,
            lapses: mem.lapses,
            due_at: mem.due_at.map(|d| d.to_rfc3339()),
            drills,
        });
    }

    let solved_drills = state
        .bank
        .drills
        .iter()
        .filter(|d| solved.get(&d.id).copied().unwrap_or(0) > 0)
        .count();

    Ok(Json(CurriculumResponse {
        stages: state.bank.stages.clone(),
        summary: ProgressSummary {
            total_nodes: state.bank.nodes.len(),
            total_drills: state.bank.drills.len(),
            solved_drills,
            mastered_nodes,
            due_nodes,
            available_nodes,
        },
        nodes,
    }))
}

async fn api_get_node(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<NodeDetailResponse>, ApiError> {
    let node = state
        .bank
        .get_node(&id)
        .ok_or_else(|| ApiError::not_found(format!("node `{}` not found", id)))?
        .clone();
    let stage = state
        .bank
        .stages
        .iter()
        .find(|s| s.id == node.stage_id)
        .ok_or_else(|| ApiError::not_found("stage not found"))?
        .clone();
    let memory = state.db.load_all_node_memory()?;
    let solved = state.db.load_solved_drills()?;
    let read_lessons = state.db.load_read_lessons()?;
    let now = Utc::now();
    let default_mem = MemoryState::default();
    let mem = memory.get(&node.id).map(|(m, _)| m).unwrap_or(&default_mem);
    let prereq_states: Vec<&MemoryState> = node
        .prereqs
        .iter()
        .map(|p| memory.get(p).map(|(m, _)| m).unwrap_or(&default_mem))
        .collect();
    let status = compute_node_status(mem, &prereq_states, now);
    let r = current_retrievability(mem, now);
    let drills = state
        .bank
        .drills_for_node(&node.id)
        .into_iter()
        .map(|d| DrillSummary {
            id: d.id.clone(),
            title: d.title.clone(),
            mode: d.mode,
            capstone: d.capstone,
            solved_count: solved.get(&d.id).copied().unwrap_or(0),
            variant_count: d.variants.len(),
        })
        .collect();

    Ok(Json(NodeDetailResponse {
        lesson_read: read_lessons.contains(&node.id),
        node,
        stage,
        status,
        stability: mem.stability,
        retrievability: r,
        reps: mem.reps,
        drills,
    }))
}

async fn api_mark_lesson_read(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if state.bank.get_node(&id).is_none() {
        return Err(ApiError::not_found(format!("node `{}` not found", id)));
    }
    state.db.mark_lesson_read(&id)?;
    Ok(Json(serde_json::json!({ "ok": true, "node_id": id, "lesson_read": true })))
}

async fn api_unmark_lesson_read(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<serde_json::Value>, ApiError> {
    if state.bank.get_node(&id).is_none() {
        return Err(ApiError::not_found(format!("node `{}` not found", id)));
    }
    state.db.unmark_lesson_read(&id)?;
    Ok(Json(serde_json::json!({ "ok": true, "node_id": id, "lesson_read": false })))
}

#[derive(Deserialize)]
struct SessionQuery {
    limit: Option<usize>,
}

#[derive(Serialize)]
struct SessionResponse {
    items: Vec<SessionItem>,
    recent_attempts: Vec<db::AttemptRecord>,
}

async fn api_session(
    State(state): State<Arc<AppState>>,
    Query(q): Query<SessionQuery>,
) -> Result<Json<SessionResponse>, ApiError> {
    let memory = state.db.load_all_node_memory()?;
    let solved = state.db.load_solved_drills()?;
    let limit = q.limit.unwrap_or(8).clamp(1, 20);
    let items = plan_session(&state.bank, &memory, &solved, Utc::now(), limit);
    let recent_attempts = state.db.recent_attempts(15)?;
    Ok(Json(SessionResponse {
        items,
        recent_attempts,
    }))
}

#[derive(Deserialize)]
struct DrillQuery {
    variant: Option<usize>,
}

#[derive(Serialize)]
struct DrillDetailResponse {
    drill: Drill,
    node: drills::ConceptNode,
    variant_index: usize,
    variant_label: Option<String>,
    total_variants: usize,
}

async fn api_get_drill(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(q): Query<DrillQuery>,
) -> Result<Json<DrillDetailResponse>, ApiError> {
    let base = state
        .bank
        .get_drill(&id)
        .ok_or_else(|| ApiError::not_found(format!("drill `{}` not found", id)))?;
    let node = state
        .bank
        .get_node(&base.node_id)
        .ok_or_else(|| ApiError::not_found("node not found"))?
        .clone();
    let v_idx = q.variant.unwrap_or(0);
    let (mut drill, variant_label) = apply_variant(base, v_idx);
    // Keep reference solution hidden until requested or keep available for explicit "Reveal solution"
    let total_variants = base.variants.len();
    // Redact predict answer index before submission
    drill.predict_answer_index = None;
    Ok(Json(DrillDetailResponse {
        drill,
        node,
        variant_index: v_idx,
        variant_label,
        total_variants,
    }))
}

#[derive(Deserialize)]
struct CheckRequest {
    drill_id: String,
    #[serde(default)]
    variant_index: usize,
    code: String,
    cursor_line: Option<u32>,
    cursor_col: Option<u32>,
    #[serde(default)]
    verify: bool,
    #[serde(default)]
    hints_used: u32,
    #[serde(default)]
    elapsed_secs: u64,
}

#[derive(Serialize)]
struct CheckApiResponse {
    #[serde(flatten)]
    check: CheckResponse,
    suggested_rating: Option<Rating>,
    explanation: Option<String>,
}

async fn api_check(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CheckRequest>,
) -> Result<Json<CheckApiResponse>, ApiError> {
    let base = state
        .bank
        .get_drill(&req.drill_id)
        .ok_or_else(|| ApiError::not_found("drill not found"))?;
    let (drill, _) = apply_variant(base, req.variant_index);

    let cursor = match (req.cursor_line, req.cursor_col) {
        (Some(l), Some(c)) => Some((l, c)),
        _ => None,
    };

    let check = evaluate_drill(&state.lean, &drill, &req.code, cursor, req.verify).await?;
    let mut suggested_rating = None;
    let mut explanation = None;

    if req.verify {
        let _ = state.db.record_attempt(
            &drill.id,
            &drill.node_id,
            req.variant_index,
            check.passed,
            req.hints_used,
            req.elapsed_secs,
            Some(&req.code),
        );
        if check.passed {
            suggested_rating = Some(suggest_rating(1, req.hints_used, req.elapsed_secs));
            explanation = drill.explanation.clone();
        }
    }

    Ok(Json(CheckApiResponse {
        check,
        suggested_rating,
        explanation,
    }))
}

#[derive(Deserialize)]
struct PredictRequest {
    drill_id: String,
    #[serde(default)]
    variant_index: usize,
    choice_index: usize,
    #[serde(default)]
    elapsed_secs: u64,
}

#[derive(Serialize)]
struct PredictResponse {
    correct: bool,
    correct_index: usize,
    explanation: String,
    lean_output: Vec<Diagnostic>,
    suggested_rating: Rating,
    elapsed_ms: u64,
}

async fn api_predict(
    State(state): State<Arc<AppState>>,
    Json(req): Json<PredictRequest>,
) -> Result<Json<PredictResponse>, ApiError> {
    let t0 = Instant::now();
    let base = state
        .bank
        .get_drill(&req.drill_id)
        .ok_or_else(|| ApiError::not_found("drill not found"))?;
    let (drill, _) = apply_variant(base, req.variant_index);
    let correct_index = drill
        .predict_answer_index
        .ok_or_else(|| ApiError::bad_request("drill is not a predict drill"))?;
    let correct = req.choice_index == correct_index;

    // Run the drill's reference/showcase snippet live in Lean 4 so the user sees actual kernel output!
    let (doc, offset) = assemble_lean_document(&drill, &drill.reference_solution, false);
    let lines = drill.reference_solution.lines().count().max(1) as u32;
    let lean_out = state.lean.check(&doc, None).await?;
    let (_, diags, _) = extract_xray_and_filter_diagnostics(lean_out.diagnostics, offset, lines);

    let _ = state.db.record_attempt(
        &drill.id,
        &drill.node_id,
        req.variant_index,
        correct,
        0,
        req.elapsed_secs,
        None,
    );

    let suggested_rating = if correct {
        suggest_rating(1, 0, req.elapsed_secs)
    } else {
        Rating::Again
    };

    Ok(Json(PredictResponse {
        correct,
        correct_index,
        explanation: drill.explanation.unwrap_or_default(),
        lean_output: diags,
        suggested_rating,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    }))
}

#[derive(Deserialize)]
struct ReviewRequest {
    node_id: String,
    rating: Rating,
}

#[derive(Serialize)]
struct ReviewResponse {
    node_id: String,
    state: MemoryState,
    next_due_in_hours: f64,
}

async fn api_review(
    State(state): State<Arc<AppState>>,
    Json(req): Json<ReviewRequest>,
) -> Result<Json<ReviewResponse>, ApiError> {
    if state.bank.get_node(&req.node_id).is_none() {
        return Err(ApiError::not_found("node not found"));
    }
    let now = Utc::now();
    let (cur, cursor) = state.db.load_node_memory(&req.node_id)?;
    let next = review(&cur, req.rating, now, DEFAULT_DESIRED_RETENTION);
    state
        .db
        .save_node_memory(&req.node_id, &next, cursor.saturating_add(1))?;

    let hours = next
        .due_at
        .map(|d| (d - now).num_seconds() as f64 / 3600.0)
        .unwrap_or(0.0);

    Ok(Json(ReviewResponse {
        node_id: req.node_id,
        state: next,
        next_due_in_hours: hours,
    }))
}

#[derive(Deserialize)]
struct PlaygroundRequest {
    code: String,
    cursor_line: Option<u32>,
    cursor_col: Option<u32>,
}

async fn api_playground(
    State(state): State<Arc<AppState>>,
    Json(req): Json<PlaygroundRequest>,
) -> Result<Json<CheckResponse>, ApiError> {
    let t0 = Instant::now();
    let doc = format!("import LeanForge.Harness\n{}\n", req.code);
    let user_lines = req.code.lines().count().max(1) as u32;
    let cursor = match (req.cursor_line, req.cursor_col) {
        (Some(l), Some(c)) => Some((l + 1, c)),
        _ => None,
    };
    let out = state.lean.check(&doc, cursor).await?;
    let (xray, diagnostics, _) = extract_xray_and_filter_diagnostics(out.diagnostics, 1, user_lines);
    let has_errors = diagnostics.iter().any(|d| d.severity == 1);

    Ok(Json(CheckResponse {
        ok: !has_errors,
        passed: !has_errors,
        status_message: if has_errors {
            "Errors in snippet".into()
        } else {
            "Evaluated cleanly".into()
        },
        diagnostics,
        goal: out.goal,
        term_goal: out.term_goal,
        xray,
        rule_violations: vec![],
        elapsed_ms: t0.elapsed().as_millis() as u64,
    }))
}

struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn not_found(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: msg.into(),
        }
    }
    fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        warn!("Internal API error: {:#}", err);
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: err.to_string(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        (
            self.status,
            Json(serde_json::json!({ "error": self.message })),
        )
            .into_response()
    }
}
