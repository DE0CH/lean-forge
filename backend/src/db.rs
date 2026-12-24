use crate::fsrs::MemoryState;
use anyhow::Result;
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

pub struct Database {
    conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttemptRecord {
    pub id: i64,
    pub drill_id: String,
    pub node_id: String,
    pub variant_index: usize,
    pub passed: bool,
    pub hints_used: u32,
    pub elapsed_secs: u64,
    pub created_at: DateTime<Utc>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS node_memory (
                node_id TEXT PRIMARY KEY,
                stability REAL NOT NULL,
                difficulty REAL NOT NULL,
                reps INTEGER NOT NULL,
                lapses INTEGER NOT NULL,
                last_reviewed_at TEXT,
                due_at TEXT,
                variant_cursor INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS drill_progress (
                drill_id TEXT PRIMARY KEY,
                node_id TEXT NOT NULL,
                solved_count INTEGER NOT NULL DEFAULT 0,
                last_code TEXT,
                last_solved_at TEXT
            );

            CREATE TABLE IF NOT EXISTS attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                drill_id TEXT NOT NULL,
                node_id TEXT NOT NULL,
                variant_index INTEGER NOT NULL,
                passed INTEGER NOT NULL,
                hints_used INTEGER NOT NULL,
                elapsed_secs INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS lesson_reads (
                node_id TEXT PRIMARY KEY,
                read_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_attempts_created ON attempts(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_attempts_node ON attempts(node_id);
            ",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn load_all_node_memory(&self) -> Result<HashMap<String, (MemoryState, usize)>> {
        let conn = self.conn.lock().expect("db lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT node_id, stability, difficulty, reps, lapses, last_reviewed_at, due_at, variant_cursor
             FROM node_memory",
        )?;
        let rows = stmt.query_map([], |row| {
            let node_id: String = row.get(0)?;
            let last_str: Option<String> = row.get(5)?;
            let due_str: Option<String> = row.get(6)?;
            let cursor: i64 = row.get(7)?;
            Ok((
                node_id,
                MemoryState {
                    stability: row.get(1)?,
                    difficulty: row.get(2)?,
                    reps: row.get(3)?,
                    lapses: row.get(4)?,
                    last_reviewed_at: last_str
                        .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                        .map(|dt| dt.with_timezone(&Utc)),
                    due_at: due_str
                        .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                        .map(|dt| dt.with_timezone(&Utc)),
                },
                cursor.max(0) as usize,
            ))
        })?;
        let mut map = HashMap::new();
        for r in rows {
            let (id, state, cursor) = r?;
            map.insert(id, (state, cursor));
        }
        Ok(map)
    }

    pub fn load_node_memory(&self, node_id: &str) -> Result<(MemoryState, usize)> {
        let conn = self.conn.lock().expect("db lock poisoned");
        let res = conn
            .query_row(
                "SELECT stability, difficulty, reps, lapses, last_reviewed_at, due_at, variant_cursor
                 FROM node_memory WHERE node_id = ?1",
                params![node_id],
                |row| {
                    let last_str: Option<String> = row.get(4)?;
                    let due_str: Option<String> = row.get(5)?;
                    let cursor: i64 = row.get(6)?;
                    Ok((
                        MemoryState {
                            stability: row.get(0)?,
                            difficulty: row.get(1)?,
                            reps: row.get(2)?,
                            lapses: row.get(3)?,
                            last_reviewed_at: last_str
                                .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                                .map(|dt| dt.with_timezone(&Utc)),
                            due_at: due_str
                                .and_then(|s| DateTime::parse_from_rfc3339(&s).ok())
                                .map(|dt| dt.with_timezone(&Utc)),
                        },
                        cursor.max(0) as usize,
                    ))
                },
            )
            .optional()?;
        Ok(res.unwrap_or_else(|| (MemoryState::default(), 0)))
    }

    pub fn save_node_memory(
        &self,
        node_id: &str,
        state: &MemoryState,
        variant_cursor: usize,
    ) -> Result<()> {
        let conn = self.conn.lock().expect("db lock poisoned");
        conn.execute(
            "INSERT INTO node_memory (node_id, stability, difficulty, reps, lapses, last_reviewed_at, due_at, variant_cursor)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(node_id) DO UPDATE SET
               stability = excluded.stability,
               difficulty = excluded.difficulty,
               reps = excluded.reps,
               lapses = excluded.lapses,
               last_reviewed_at = excluded.last_reviewed_at,
               due_at = excluded.due_at,
               variant_cursor = excluded.variant_cursor",
            params![
                node_id,
                state.stability,
                state.difficulty,
                state.reps,
                state.lapses,
                state.last_reviewed_at.map(|d| d.to_rfc3339()),
                state.due_at.map(|d| d.to_rfc3339()),
                variant_cursor as i64,
            ],
        )?;
        Ok(())
    }

    pub fn record_attempt(
        &self,
        drill_id: &str,
        node_id: &str,
        variant_index: usize,
        passed: bool,
        hints_used: u32,
        elapsed_secs: u64,
        code: Option<&str>,
    ) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db lock poisoned");
        conn.execute(
            "INSERT INTO attempts (drill_id, node_id, variant_index, passed, hints_used, elapsed_secs, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                drill_id,
                node_id,
                variant_index as i64,
                if passed { 1 } else { 0 },
                hints_used,
                elapsed_secs as i64,
                now
            ],
        )?;

        if passed {
            conn.execute(
                "INSERT INTO drill_progress (drill_id, node_id, solved_count, last_code, last_solved_at)
                 VALUES (?1, ?2, 1, ?3, ?4)
                 ON CONFLICT(drill_id) DO UPDATE SET
                   solved_count = drill_progress.solved_count + 1,
                   last_code = COALESCE(excluded.last_code, drill_progress.last_code),
                   last_solved_at = excluded.last_solved_at",
                params![drill_id, node_id, code, now],
            )?;
        }
        Ok(())
    }

    pub fn load_solved_drills(&self) -> Result<HashMap<String, u32>> {
        let conn = self.conn.lock().expect("db lock poisoned");
        let mut stmt = conn.prepare("SELECT drill_id, solved_count FROM drill_progress")?;
        let rows = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?)))?;
        let mut map = HashMap::new();
        for r in rows {
            let (id, count) = r?;
            map.insert(id, count);
        }
        Ok(map)
    }

    pub fn recent_attempts(&self, limit: usize) -> Result<Vec<AttemptRecord>> {
        let conn = self.conn.lock().expect("db lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, drill_id, node_id, variant_index, passed, hints_used, elapsed_secs, created_at
             FROM attempts ORDER BY id DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            let created_str: String = row.get(7)?;
            let created_at = DateTime::parse_from_rfc3339(&created_str)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now());
            Ok(AttemptRecord {
                id: row.get(0)?,
                drill_id: row.get(1)?,
                node_id: row.get(2)?,
                variant_index: row.get::<_, i64>(3)?.max(0) as usize,
                passed: row.get::<_, i64>(4)? != 0,
                hints_used: row.get(5)?,
                elapsed_secs: row.get::<_, i64>(6)?.max(0) as u64,
                created_at,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn load_read_lessons(&self) -> Result<HashSet<String>> {
        let conn = self.conn.lock().expect("db lock poisoned");
        let mut stmt = conn.prepare("SELECT node_id FROM lesson_reads")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut set = HashSet::new();
        for r in rows {
            set.insert(r?);
        }
        Ok(set)
    }

    pub fn mark_lesson_read(&self, node_id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db lock poisoned");
        conn.execute(
            "INSERT INTO lesson_reads (node_id, read_at) VALUES (?1, ?2)
             ON CONFLICT(node_id) DO UPDATE SET read_at = excluded.read_at",
            params![node_id, now],
        )?;
        Ok(())
    }

    pub fn unmark_lesson_read(&self, node_id: &str) -> Result<()> {
        let conn = self.conn.lock().expect("db lock poisoned");
        conn.execute("DELETE FROM lesson_reads WHERE node_id = ?1", params![node_id])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lesson_read_can_be_marked_and_unmarked() {
        let db = Database::open(std::path::Path::new(":memory:")).expect("open in-memory db");
        assert!(!db.load_read_lessons().unwrap().contains("S0.1"));

        db.mark_lesson_read("S0.1").unwrap();
        assert!(db.load_read_lessons().unwrap().contains("S0.1"));

        db.unmark_lesson_read("S0.1").unwrap();
        assert!(!db.load_read_lessons().unwrap().contains("S0.1"));
    }
}
