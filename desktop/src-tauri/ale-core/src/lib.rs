use rusqlite::{params, Connection};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Component, Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AleCoreError {
    #[error("{0}")]
    Message(String),
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub fn canonical_json(value: &Value) -> String {
    serde_json::to_string(&sort_value(value)).unwrap_or_else(|_| "null".to_string())
}

fn sort_value(value: &Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(items.iter().map(sort_value).collect()),
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut out = serde_json::Map::new();
            for key in keys {
                out.insert(key.clone(), sort_value(&map[key]));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

/// Same string the TypeScript runtime hashes:
/// actionType \n target \n sorted files joined by | \n canonical payload JSON
pub fn action_hash(action_type: &str, target: &str, files: &[String], payload_canonical: &str) -> String {
    let mut sorted = files.to_vec();
    sorted.sort();
    let canonical = format!(
        "{}\n{}\n{}\n{}",
        action_type,
        target,
        sorted.join("|"),
        payload_canonical
    );
    sha256_hex(&canonical)
}

pub fn resolve_workspace_path(root: &Path, rel: &str) -> Result<PathBuf, AleCoreError> {
    if rel.is_empty() || rel.contains('\0') {
        return Err(AleCoreError::Message("Invalid path.".into()));
    }
    let candidate = Path::new(rel);
    if candidate.is_absolute() || rel.starts_with("\\\\") || rel.chars().nth(1) == Some(':') {
        return Err(AleCoreError::Message("Absolute paths are not allowed.".into()));
    }
    let root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut current = root.clone();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => current.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AleCoreError::Message("That path leaves the ALE workspace.".into()));
            }
        }
    }
    if !current.starts_with(&root) {
        return Err(AleCoreError::Message("That path leaves the ALE workspace.".into()));
    }
    if current.exists() {
        let real = fs::canonicalize(&current)?;
        if !real.starts_with(&root) {
            return Err(AleCoreError::Message("That path leaves the ALE workspace.".into()));
        }
        return Ok(real);
    }
    Ok(current)
}

#[derive(Debug, Clone)]
pub struct ApprovedAction {
    pub id: String,
    pub action_type: String,
    pub target: String,
    pub payload_json: String,
    pub action_hash: String,
}

pub fn verify_approved_action(db_path: &Path, request_id: &str) -> Result<ApprovedAction, AleCoreError> {
    let conn = Connection::open(db_path)?;
    let mut stmt = conn.prepare(
        "SELECT id, action_type, target, files_json, payload_json, action_hash, status
         FROM permission_requests WHERE id = ?1",
    )?;
    let row = stmt.query_row(params![request_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
        ))
    })?;
    let (id, action_type, target, files_json, payload_json, stored_hash, status) = row;
    if status != "approved" {
        return Err(AleCoreError::Message("That action is not approved.".into()));
    }
    let files: Vec<String> = serde_json::from_str(&files_json)?;
    let payload: Value = serde_json::from_str(&payload_json)?;
    let expected = action_hash(&action_type, &target, &files, &canonical_json(&payload));
    if expected != stored_hash {
        return Err(AleCoreError::Message(
            "The approval no longer matches the requested action.".into(),
        ));
    }
    Ok(ApprovedAction {
        id,
        action_type,
        target,
        payload_json,
        action_hash: stored_hash,
    })
}

pub fn agent_may_change_policy(actor: &str) -> bool {
    actor == "user"
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use tempfile::tempdir;

    #[test]
    fn hash_vectors_match_typescript() {
        let modify = action_hash(
            "modify_file",
            "notes/hello.md",
            &["notes/hello.md".into()],
            "{\"content\":\"hello\",\"path\":\"notes/hello.md\"}",
        );
        assert_eq!(
            modify,
            "ffa1e545bb390b0de38295c58d1272e4c68fc41134f1b4f209fb0f9724319916"
        );
        let create = action_hash(
            "create_file",
            "Notes/Groceries.md",
            &["Notes/Groceries.md".into()],
            "{\"content\":\"milk\",\"path\":\"Notes/Groceries.md\"}",
        );
        assert_eq!(
            create,
            "c1b9d34df930df1429d48886b50a7996c0efc6d4ea7c35889a0166c4ad9727fd"
        );
    }

    #[test]
    fn sandbox_rejects_parent_segments() {
        let dir = tempdir().unwrap();
        let err = resolve_workspace_path(dir.path(), "../secret.txt").unwrap_err();
        assert!(err.to_string().contains("leaves the ALE workspace"));
        let ok = resolve_workspace_path(dir.path(), "Notes/hello.md").unwrap();
        assert!(ok.ends_with("Notes/hello.md"));
    }

    #[test]
    fn approval_must_be_approved_and_unmodified() {
        let dir = tempdir().unwrap();
        let db = dir.path().join("ale.sqlite");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE permission_requests (
                id TEXT PRIMARY KEY,
                action_type TEXT NOT NULL,
                target TEXT NOT NULL,
                files_json TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                action_hash TEXT NOT NULL,
                status TEXT NOT NULL
            );",
        )
        .unwrap();
        let payload = "{\"content\":\"hello\",\"path\":\"notes/hello.md\"}";
        let hash = action_hash(
            "modify_file",
            "notes/hello.md",
            &["notes/hello.md".into()],
            payload,
        );
        conn.execute(
            "INSERT INTO permission_requests VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                "req-1",
                "modify_file",
                "notes/hello.md",
                "[\"notes/hello.md\"]",
                payload,
                hash,
                "pending"
            ],
        )
        .unwrap();
        assert!(verify_approved_action(&db, "req-1").is_err());
        conn.execute(
            "UPDATE permission_requests SET status = 'approved' WHERE id = 'req-1'",
            [],
        )
        .unwrap();
        let approved = verify_approved_action(&db, "req-1").unwrap();
        assert_eq!(approved.action_type, "modify_file");
        conn.execute(
            "UPDATE permission_requests SET payload_json = '{\"content\":\"changed\",\"path\":\"notes/hello.md\"}' WHERE id = 'req-1'",
            [],
        )
        .unwrap();
        assert!(verify_approved_action(&db, "req-1").is_err());
    }

    #[test]
    fn agent_cannot_change_policy() {
        assert!(!agent_may_change_policy("agent"));
        assert!(agent_may_change_policy("user"));
    }
}
