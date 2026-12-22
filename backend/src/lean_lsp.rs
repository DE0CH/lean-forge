use crate::grader::Diagnostic;
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;
use tracing::{info, warn};

const CHECK_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone)]
pub struct LeanCheckOutput {
    pub diagnostics: Vec<Diagnostic>,
    pub goal: Option<String>,
    pub term_goal: Option<String>,
}

pub struct LeanPool {
    workers: Vec<Arc<Mutex<LeanWorker>>>,
    next: AtomicUsize,
}

impl LeanPool {
    pub fn new(lean_env_dir: PathBuf, size: usize) -> Self {
        let count = size.max(1);
        let workers = (0..count)
            .map(|idx| Arc::new(Mutex::new(LeanWorker::new(lean_env_dir.clone(), idx))))
            .collect();
        Self {
            workers,
            next: AtomicUsize::new(0),
        }
    }

    pub async fn warmup_all(&self) -> Result<()> {
        let mut handles = Vec::with_capacity(self.workers.len());
        for w in &self.workers {
            let w = Arc::clone(w);
            handles.push(tokio::spawn(async move {
                let mut guard = w.lock().await;
                guard.ensure_started().await?;
                Ok::<(), anyhow::Error>(())
            }));
        }
        for h in handles {
            h.await.context("Lean worker warmup task panicked")??;
        }
        Ok(())
    }

    pub async fn check(
        &self,
        document: &str,
        cursor: Option<(u32, u32)>,
    ) -> Result<LeanCheckOutput> {
        let idx = self.next.fetch_add(1, Ordering::Relaxed) % self.workers.len();
        let mut guard = self.workers[idx].lock().await;
        match tokio::time::timeout(CHECK_TIMEOUT, guard.check_inner(document, cursor)).await {
            Ok(Ok(out)) => Ok(out),
            Ok(Err(e)) => {
                warn!("Lean worker {} error: {}; resetting worker", idx, e);
                guard.reset().await;
                Err(e)
            }
            Err(_) => {
                warn!("Lean worker {} timed out; killing and resetting", idx);
                guard.reset().await;
                Err(anyhow!(
                    "Lean type-checker timed out after {}s (check for non-terminating #reduce)",
                    CHECK_TIMEOUT.as_secs()
                ))
            }
        }
    }
}

struct RunningServer {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    doc_uri: String,
    version: i64,
    next_id: i64,
}

struct LeanWorker {
    lean_env_dir: PathBuf,
    worker_idx: usize,
    server: Option<RunningServer>,
}

fn resolve_bin(name: &str) -> PathBuf {
    if let Ok(home) = std::env::var("HOME") {
        let elan_bin = Path::new(&home).join(".elan/bin").join(name);
        if elan_bin.exists() {
            return elan_bin;
        }
    }
    PathBuf::from(name)
}

fn strip_lean_fence(s: &str) -> String {
    let trimmed = s.trim();
    let without_open = trimmed
        .strip_prefix("```lean\n")
        .or_else(|| trimmed.strip_prefix("```lean\r\n"))
        .or_else(|| trimmed.strip_prefix("```\n"))
        .unwrap_or(trimmed);
    without_open
        .strip_suffix("\n```")
        .or_else(|| without_open.strip_suffix("```"))
        .unwrap_or(without_open)
        .trim()
        .to_string()
}

impl LeanWorker {
    fn new(lean_env_dir: PathBuf, worker_idx: usize) -> Self {
        Self {
            lean_env_dir,
            worker_idx,
            server: None,
        }
    }

    async fn reset(&mut self) {
        if let Some(mut srv) = self.server.take() {
            let _ = srv.child.kill().await;
            let _ = srv.child.wait().await;
        }
    }

    async fn ensure_started(&mut self) -> Result<&mut RunningServer> {
        if self.server.is_some() {
            return Ok(self.server.as_mut().unwrap());
        }

        let abs_dir = std::fs::canonicalize(&self.lean_env_dir).with_context(|| {
            format!(
                "canonicalizing lean-env dir {}",
                self.lean_env_dir.display()
            )
        })?;
        let use_direct_lean = std::env::var("LEAN_PATH")
            .map(|v| !v.is_empty())
            .unwrap_or(false);
        let mut cmd = if use_direct_lean {
            let lean = resolve_bin("lean");
            let mut c = Command::new(&lean);
            c.arg("--server");
            c
        } else {
            let lake = resolve_bin("lake");
            let mut c = Command::new(&lake);
            c.args(["env", "lean", "--server"]);
            c
        };
        cmd.current_dir(&abs_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        if let Ok(home) = std::env::var("HOME") {
            let elan_bin = format!("{}/.elan/bin", home);
            let cur_path = std::env::var("PATH").unwrap_or_default();
            if !cur_path.contains(&elan_bin) {
                cmd.env("PATH", format!("{}:{}", elan_bin, cur_path));
            }
        }

        let mut child = cmd
            .spawn()
            .with_context(|| format!("spawning Lean LSP server (direct={})", use_direct_lean))?;
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("missing stdin"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("missing stdout"))?;

        let root_uri = format!("file://{}", abs_dir.display());
        let doc_uri = format!("file://{}/Scratch_{}.lean", abs_dir.display(), self.worker_idx);

        let mut srv = RunningServer {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            doc_uri,
            version: 1,
            next_id: 1,
        };

        // 1. LSP initialize
        let init_id = srv.next_id;
        srv.next_id += 1;
        send_lsp(
            &mut srv.stdin,
            &json!({
                "jsonrpc": "2.0",
                "id": init_id,
                "method": "initialize",
                "params": {
                    "processId": std::process::id(),
                    "rootUri": root_uri,
                    "capabilities": {}
                }
            }),
        )
        .await?;
        let mut dummy_diags = Vec::new();
        read_until_response(&mut srv.stdout, init_id, &srv.doc_uri, srv.version, &mut dummy_diags)
            .await?;

        // 2. LSP initialized
        send_lsp(
            &mut srv.stdin,
            &json!({
                "jsonrpc": "2.0",
                "method": "initialized",
                "params": {}
            }),
        )
        .await?;

        // 3. Open virtual document pre-importing LeanForge.Harness so all future checks are incremental
        send_lsp(
            &mut srv.stdin,
            &json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didOpen",
                "params": {
                    "textDocument": {
                        "uri": srv.doc_uri,
                        "languageId": "lean4",
                        "version": srv.version,
                        "text": "import LeanForge.Harness\n"
                    }
                }
            }),
        )
        .await?;
        wait_for_elaboration(&mut srv.stdout, &srv.doc_uri, srv.version, &mut dummy_diags).await?;
        info!("Lean LSP worker {} warmed up ({})", self.worker_idx, srv.doc_uri);

        self.server = Some(srv);
        Ok(self.server.as_mut().unwrap())
    }

    async fn check_inner(
        &mut self,
        document: &str,
        cursor: Option<(u32, u32)>,
    ) -> Result<LeanCheckOutput> {
        let srv = self.ensure_started().await?;
        srv.version += 1;
        let ver = srv.version;

        send_lsp(
            &mut srv.stdin,
            &json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didChange",
                "params": {
                    "textDocument": {
                        "uri": srv.doc_uri,
                        "version": ver
                    },
                    "contentChanges": [{ "text": document }]
                }
            }),
        )
        .await?;

        let mut diagnostics = Vec::new();
        wait_for_elaboration(&mut srv.stdout, &srv.doc_uri, ver, &mut diagnostics).await?;

        let mut goal = None;
        let mut term_goal = None;

        if let Some((line, character)) = cursor {
            let gid = srv.next_id;
            srv.next_id += 1;
            send_lsp(
                &mut srv.stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": gid,
                    "method": "$/lean/plainGoal",
                    "params": {
                        "textDocument": { "uri": srv.doc_uri },
                        "position": { "line": line, "character": character }
                    }
                }),
            )
            .await?;
            let gres =
                read_until_response(&mut srv.stdout, gid, &srv.doc_uri, ver, &mut diagnostics)
                    .await?;
            if let Some(rendered) = gres.get("rendered").and_then(|v| v.as_str()) {
                let clean = strip_lean_fence(rendered);
                if !clean.is_empty() {
                    goal = Some(clean);
                }
            } else if let Some(goals) = gres.get("goals").and_then(|v| v.as_array()) {
                let joined: Vec<&str> = goals.iter().filter_map(|v| v.as_str()).collect();
                if !joined.is_empty() {
                    goal = Some(joined.join("\n\n"));
                }
            }

            let tid = srv.next_id;
            srv.next_id += 1;
            send_lsp(
                &mut srv.stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": tid,
                    "method": "$/lean/plainTermGoal",
                    "params": {
                        "textDocument": { "uri": srv.doc_uri },
                        "position": { "line": line, "character": character }
                    }
                }),
            )
            .await?;
            let tres =
                read_until_response(&mut srv.stdout, tid, &srv.doc_uri, ver, &mut diagnostics)
                    .await?;
            if let Some(g) = tres.get("goal").and_then(|v| v.as_str()) {
                let clean = strip_lean_fence(g);
                if !clean.is_empty() {
                    term_goal = Some(clean);
                }
            }
        } else {
            // Issue a lightweight plainGoal at (0,0) as a clean barrier so any trailing publishDiagnostics are drained
            let gid = srv.next_id;
            srv.next_id += 1;
            send_lsp(
                &mut srv.stdin,
                &json!({
                    "jsonrpc": "2.0",
                    "id": gid,
                    "method": "$/lean/plainGoal",
                    "params": {
                        "textDocument": { "uri": srv.doc_uri },
                        "position": { "line": 0, "character": 0 }
                    }
                }),
            )
            .await?;
            let _ =
                read_until_response(&mut srv.stdout, gid, &srv.doc_uri, ver, &mut diagnostics)
                    .await?;
        }

        Ok(LeanCheckOutput {
            diagnostics,
            goal,
            term_goal,
        })
    }
}

async fn send_lsp(stdin: &mut ChildStdin, payload: &Value) -> Result<()> {
    let body = serde_json::to_string(payload)?;
    let frame = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
    stdin.write_all(frame.as_bytes()).await?;
    stdin.flush().await?;
    Ok(())
}

async fn read_lsp(stdout: &mut BufReader<ChildStdout>) -> Result<Value> {
    let mut content_len: Option<usize> = None;
    loop {
        let mut line = String::new();
        let n = stdout.read_line(&mut line).await?;
        if n == 0 {
            return Err(anyhow!("Lean LSP server exited unexpectedly (EOF)"));
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some(rest) = trimmed.strip_prefix("Content-Length:") {
            content_len = Some(rest.trim().parse::<usize>()?);
        }
    }
    let len = content_len.ok_or_else(|| anyhow!("missing Content-Length header from Lean LSP"))?;
    let mut buf = vec![0u8; len];
    stdout.read_exact(&mut buf).await?;
    let val: Value = serde_json::from_slice(&buf)?;
    Ok(val)
}

fn handle_notification(
    msg: &Value,
    doc_uri: &str,
    expected_version: i64,
    diagnostics: &mut Vec<Diagnostic>,
) -> bool {
    let Some(method) = msg.get("method").and_then(|m| m.as_str()) else {
        return false;
    };
    let Some(params) = msg.get("params") else {
        return false;
    };

    if method == "textDocument/publishDiagnostics" {
        let uri_match = params.get("uri").and_then(|u| u.as_str()) == Some(doc_uri);
        let ver_match = params
            .get("version")
            .and_then(|v| v.as_i64())
            .map(|v| v == expected_version)
            .unwrap_or(true);
        if uri_match && ver_match {
            if let Some(arr) = params.get("diagnostics").and_then(|d| d.as_array()) {
                diagnostics.clear();
                for item in arr {
                    let line = item
                        .pointer("/range/start/line")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as u32;
                    let character = item
                        .pointer("/range/start/character")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as u32;
                    let severity = item.get("severity").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
                    let message = item
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    diagnostics.push(Diagnostic {
                        line,
                        character,
                        severity,
                        message,
                    });
                }
            }
        }
        return false;
    }

    if method == "$/lean/fileProgress" {
        let uri_match = params
            .pointer("/textDocument/uri")
            .and_then(|u| u.as_str())
            == Some(doc_uri);
        let ver_match = params
            .pointer("/textDocument/version")
            .and_then(|v| v.as_i64())
            .map(|v| v == expected_version)
            .unwrap_or(true);
        if uri_match && ver_match {
            if let Some(proc_arr) = params.get("processing").and_then(|p| p.as_array()) {
                return proc_arr.is_empty();
            }
        }
    }

    false
}

async fn wait_for_elaboration(
    stdout: &mut BufReader<ChildStdout>,
    doc_uri: &str,
    expected_version: i64,
    diagnostics: &mut Vec<Diagnostic>,
) -> Result<()> {
    loop {
        let msg = read_lsp(stdout).await?;
        if handle_notification(&msg, doc_uri, expected_version, diagnostics) {
            return Ok(());
        }
    }
}

async fn read_until_response(
    stdout: &mut BufReader<ChildStdout>,
    request_id: i64,
    doc_uri: &str,
    expected_version: i64,
    diagnostics: &mut Vec<Diagnostic>,
) -> Result<Value> {
    loop {
        let msg = read_lsp(stdout).await?;
        if msg.get("id").and_then(|v| v.as_i64()) == Some(request_id) {
            if let Some(err) = msg.get("error") {
                return Err(anyhow!("LSP error: {}", err));
            }
            return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
        }
        handle_notification(&msg, doc_uri, expected_version, diagnostics);
    }
}
