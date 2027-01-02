use std::{collections::BTreeSet, path::Path};

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::{connect, revision, StorageError};

const SCOPE: &str = "desktop";

pub(crate) fn install(db: &Connection) -> Result<(), StorageError> {
    db.execute_batch(
        "CREATE TABLE desktop_search_revision (slot INTEGER PRIMARY KEY CHECK (slot=1), revision INTEGER NOT NULL);
         CREATE TABLE desktop_search_entry (
             kind TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
             position INTEGER NOT NULL, payload TEXT NOT NULL, UNIQUE(kind,id)
         );
         CREATE VIRTUAL TABLE desktop_search_trigram USING fts5(body, content='desktop_search_entry', content_rowid='rowid', tokenize='trigram');
         CREATE TRIGGER desktop_search_added AFTER INSERT ON desktop_search_entry BEGIN
             INSERT INTO desktop_search_trigram(rowid, body) VALUES(new.rowid, new.body);
         END;
         CREATE TRIGGER desktop_search_removed AFTER DELETE ON desktop_search_entry BEGIN
             INSERT INTO desktop_search_trigram(desktop_search_trigram, rowid, body) VALUES('delete', old.rowid, old.body);
         END;
         CREATE TRIGGER desktop_search_changed AFTER UPDATE OF body ON desktop_search_entry WHEN old.body <> new.body BEGIN
             INSERT INTO desktop_search_trigram(desktop_search_trigram, rowid, body) VALUES('delete', old.rowid, old.body);
             INSERT INTO desktop_search_trigram(rowid, body) VALUES(new.rowid, new.body);
         END;",
    )?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub text: String,
    pub normalized_title: String,
    pub normalized_body: String,
    pub label: String,
    pub path: String,
    pub excerpt: Option<String>,
}

fn indexed_revision(db: &Connection) -> Result<Option<i64>, StorageError> {
    Ok(db
        .query_row(
            "SELECT revision FROM desktop_search_revision WHERE slot=1",
            [],
            |row| row.get(0),
        )
        .optional()?)
}

// Optional derived data. Older workspaces keep using exact scans until the next rebuild.
fn installed(db: &Connection) -> Result<bool, StorageError> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='desktop_search_progress')",
        [],
        |r| r.get(0),
    )?)
}

pub(crate) fn track(
    db: &Connection,
    scope: &str,
    current: i64,
    next: i64,
    changes: Option<&[crate::FieldChange]>,
) -> Result<(), StorageError> {
    if scope != SCOPE || current == next || !installed(db)? {
        return Ok(());
    }
    let Some(changes) = changes else {
        db.execute("UPDATE desktop_search_progress SET target=-1", [])?;
        return Ok(());
    };
    // A missing revision (including a write by an older client) forces a full rebuild.
    if db.execute(
        "UPDATE desktop_search_progress SET target=?2 WHERE target=?1",
        params![current, next],
    )? == 0
    {
        return Ok(());
    }
    for (field, ids) in changes {
        if crate::records::is_collection(field) && ids.is_some() {
            for id in ids.iter().flatten() {
                db.execute(
                    "INSERT OR IGNORE INTO desktop_search_dirty(field,id) VALUES(?1,?2)",
                    params![field, id],
                )?;
            }
        } else {
            db.execute("UPDATE desktop_search_progress SET target=-1", [])?;
            break;
        }
    }
    Ok(())
}

fn pairs_current(db: &Connection) -> Result<bool, StorageError> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM desktop_search_progress p
         JOIN desktop_search_revision r ON p.base=r.revision)",
        [],
        |r| r.get(0),
    )?)
}

fn han(c: char) -> bool {
    matches!(c,'㐀'..='䶿'|'一'..='鿿')
}
fn pairs(body: &str) -> String {
    let mut words = BTreeSet::new();
    for (a, b) in body.chars().zip(body.chars().skip(1)) {
        if han(a) && han(b) {
            words.insert((a, b));
        }
    }
    let mut tokens = String::new();
    for (a, b) in words {
        tokens.push(a);
        tokens.push(b);
        tokens.push(' ');
    }
    tokens
}

fn index_pairs(db: &Connection, entry: &Entry) -> Result<(), StorageError> {
    db.execute("INSERT OR REPLACE INTO desktop_search_pairs(rowid,tokens) SELECT rowid,?3 FROM desktop_search_entry WHERE kind=?1 AND id=?2",params![entry.kind,entry.id,pairs(&entry.normalized_body)])?;
    Ok(())
}

fn finish(db: &Connection, expected: i64) -> Result<(), StorageError> {
    db.execute("DELETE FROM desktop_search_dirty", [])?;
    db.execute(
        "INSERT INTO desktop_search_progress(slot,base,target) VALUES(1,?1,?1) ON CONFLICT(slot) DO UPDATE SET base=excluded.base,target=excluded.target",
        [expected],
    )?;
    db.execute(
        "INSERT INTO desktop_search_revision(slot,revision) VALUES(1,?1) ON CONFLICT(slot) DO UPDATE SET revision=excluded.revision",
        [expected],
    )?;
    Ok(())
}

fn pending_on(db: &Connection, expected: i64) -> Result<Option<serde_json::Value>, StorageError> {
    if !installed(db)?
        || !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM desktop_search_progress p
            JOIN desktop_search_revision r ON p.base=r.revision
            WHERE p.target=?1 AND p.target<>p.base)",
            [expected],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Ok(None);
    }
    let mut stmt = db.prepare("SELECT field,id FROM desktop_search_dirty LIMIT 257")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    if rows.is_empty() || rows.len() > 256 {
        return Ok(None);
    }
    let mut data = crate::read_fields_on(
        db,
        SCOPE,
        &[
            "knowledgeBases".into(),
            "noteTags".into(),
            "cardNotebooks".into(),
        ],
    )?
    .data;
    let notebooks = data.remove("cardNotebooks").unwrap_or_default();
    let mut docs = Vec::new();
    for (field, id) in rows {
        // Notebook sources have a different key. Renames affect card titles and locale ordering.
        if notebooks
            .as_array()
            .is_some_and(|list| list.iter().any(|n| n["sourceDocumentId"] == id))
        {
            return Ok(None);
        }
        let Some(doc) =
            crate::records::read_ids_on(db, SCOPE, &field, std::slice::from_ref(&id))?.pop()
        else {
            return Ok(None);
        };
        let title = doc["title"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("未命名笔记");
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM desktop_search_entry WHERE kind='note'
             AND id=?1 AND json_extract(payload,'$.title')=?2)",
            params![id, title],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(None);
        }
        docs.push(doc);
    }
    data.insert("documents".into(), docs.into());
    Ok(Some(serde_json::json!({"revision":expected,"data":data})))
}

pub fn pending(path: &Path) -> Result<Option<serde_json::Value>, StorageError> {
    let mut db = connect(path)?;
    let tx = db.transaction()?;
    pending_on(&tx, revision(&tx, SCOPE)?)
}

pub fn update_delta(path: &Path, expected: i64, entries: &[Entry]) -> Result<(), StorageError> {
    let mut db = connect(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if revision(&tx, SCOPE)? != expected {
        return Err(StorageError::StaleRevision);
    }
    if indexed_revision(&tx)? == Some(expected) {
        return Ok(());
    }
    let pending = pending_on(&tx, expected)?.ok_or(StorageError::StaleRevision)?;
    let mut docs = pending["data"]["documents"]
        .as_array()
        .ok_or(StorageError::InvalidField)?
        .iter()
        .map(|doc| {
            (
                doc["id"].as_str().unwrap_or(""),
                doc["title"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("未命名笔记"),
            )
        })
        .collect::<std::collections::BTreeMap<_, _>>();
    for entry in entries {
        if entry.kind != "note" || docs.remove(entry.id.as_str()) != Some(entry.title.as_str()) {
            return Err(StorageError::InvalidField);
        }
        tx.execute("UPDATE desktop_search_entry SET title=?2,body=?3,payload=?4 WHERE kind='note' AND id=?1",params![entry.id,entry.normalized_title,entry.normalized_body,serde_json::to_string(entry)?])?;
        index_pairs(&tx, entry)?;
    }
    if !docs.is_empty() {
        return Err(StorageError::InvalidField);
    }
    finish(&tx, expected)?;
    tx.commit()?;
    Ok(())
}

pub fn update(path: &Path, expected: i64, entries: &[Entry]) -> Result<(), StorageError> {
    let mut db = connect(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if revision(&tx, SCOPE)? != expected {
        return Err(StorageError::StaleRevision);
    }
    if indexed_revision(&tx)? == Some(expected) {
        return Ok(());
    }
    tx.execute_batch("CREATE TABLE IF NOT EXISTS desktop_search_dirty(field TEXT,id TEXT,PRIMARY KEY(field,id));
        CREATE TABLE IF NOT EXISTS desktop_search_progress(slot INTEGER PRIMARY KEY,base INTEGER,target INTEGER);
        CREATE VIRTUAL TABLE IF NOT EXISTS desktop_search_pairs USING fts5(tokens, detail=none, columnsize=0);
        CREATE VIRTUAL TABLE IF NOT EXISTS desktop_search_frequency USING fts5vocab(desktop_search_pairs, 'row');
        CREATE TRIGGER IF NOT EXISTS desktop_search_pairs_removed AFTER DELETE ON desktop_search_entry BEGIN
            DELETE FROM desktop_search_pairs WHERE rowid=old.rowid;
        END;")?;
    // A full reconciliation after a rename still has a usable pair index for unchanged rows.
    let rebuild_pairs = !pairs_current(&tx)?;
    if rebuild_pairs {
        tx.execute("DELETE FROM desktop_search_pairs", [])?;
    }
    let mut incoming = BTreeSet::new();
    {
        let mut change = tx.prepare(
            "INSERT INTO desktop_search_entry(kind,id,title,body,position,payload) VALUES (?1,?2,?3,?4,?5,?6)
             ON CONFLICT(kind,id) DO UPDATE SET title=excluded.title,body=excluded.body,
                 position=excluded.position,payload=excluded.payload
             WHERE position<>excluded.position OR payload<>excluded.payload",
        )?;
        for (position, entry) in entries.iter().enumerate() {
            if !matches!(entry.kind.as_str(), "note" | "notebook" | "card" | "memo")
                || entry.id.is_empty()
                || !incoming.insert((entry.kind.as_str(), entry.id.as_str()))
            {
                return Err(StorageError::InvalidField);
            }
            let changed = change.execute(params![
                entry.kind,
                entry.id,
                entry.normalized_title,
                entry.normalized_body,
                position,
                serde_json::to_string(entry)?
            ])?;
            if rebuild_pairs || changed > 0 {
                index_pairs(&tx, entry)?;
            }
        }
    }
    let previous = {
        let mut query = tx.prepare("SELECT kind,id FROM desktop_search_entry")?;
        let keys = query.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        keys.collect::<Result<Vec<_>, _>>()?
    };
    for (kind, id) in previous {
        if !incoming.contains(&(kind.as_str(), id.as_str())) {
            tx.execute(
                "DELETE FROM desktop_search_entry WHERE kind=?1 AND id=?2",
                params![kind, id],
            )?;
        }
    }
    finish(&tx, expected)?;
    tx.commit()?;
    Ok(())
}

// Reading an extra posting list costs more than a scan when almost every row matches.
// The rowid high-water mark is an upper estimate only. It never filters a result.
fn selective_pair<'a>(
    db: &Connection,
    terms: &'a [String],
) -> Result<Option<&'a String>, StorageError> {
    let Some(term) = terms
        .iter()
        .find(|t| t.chars().count() == 2 && t.chars().all(han))
    else {
        return Ok(None);
    };
    let frequent = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM desktop_search_frequency
         WHERE term=?1 AND doc*4 >= (SELECT max(rowid)*3 FROM desktop_search_entry))",
        [term],
        |r| r.get::<_, bool>(0),
    )?;
    Ok((!frequent).then_some(term))
}

/// Short Chinese terms use the exact substring matcher, including two-character words.
pub fn query(path: &Path, terms: &[String]) -> Result<Option<Vec<Entry>>, StorageError> {
    let mut db = connect(path)?;
    let tx = db.transaction()?;
    if indexed_revision(&tx)? != Some(revision(&tx, SCOPE)?) {
        return Ok(None);
    }
    if terms.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let phrase = terms
        .iter()
        .find(|term| term.chars().take(3).count() == 3 && !term.contains('\0'))
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")));
    let pair = if phrase.is_none() && installed(&tx)? && pairs_current(&tx)? {
        selective_pair(&tx, terms)?
    } else {
        None
    };
    let entries = {
        let mut sql = String::from(
            "SELECT payload FROM desktop_search_entry WHERE NOT EXISTS
             (SELECT 1 FROM json_each(?1) WHERE instr(body, value)=0)",
        );
        if phrase.is_some() {
            sql.push_str(" AND rowid IN (SELECT rowid FROM desktop_search_trigram WHERE desktop_search_trigram MATCH ?2)");
        }
        if pair.is_some() {
            sql.push_str(" AND rowid IN (SELECT rowid FROM desktop_search_pairs WHERE desktop_search_pairs MATCH ?2)");
        }
        sql.push_str(" ORDER BY (SELECT sum(CASE WHEN title=value THEN 0 WHEN instr(title,value)>0 THEN 1 ELSE 3 END)
                      FROM json_each(?1)), position LIMIT 50");
        let terms = serde_json::to_string(terms)?;
        let mut query = tx.prepare(&sql)?;
        let mut rows = if let Some(phrase) = phrase.as_ref().or(pair) {
            query.query(params![terms, phrase])?
        } else {
            query.query([terms])?
        };
        let mut entries = Vec::new();
        while let Some(row) = rows.next()? {
            let payload: String = row.get(0)?;
            entries.push(serde_json::from_str(&payload)?);
        }
        entries
    };
    tx.commit()?;
    Ok(Some(entries))
}
