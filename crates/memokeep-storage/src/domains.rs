//! Explicit v5 desktop layout. Field names and JSON shapes remain the public
//! contract. Presence is separate from row count so [] never turns into absence.
use crate::{records, Fields, StorageError};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

mod plans;

pub(crate) const TABLES: &[(&str, &str)] = &[
    ("knowledgeBases", "knowledge_bases"),
    ("noteTags", "note_tags"),
    ("cardFolders", "card_folders"),
    ("cardNotebooks", "card_notebooks"),
    ("items", "knowledge_items"),
    ("cards", "cards"),
    ("reviewRecords", "review_records"),
    ("plans", "plans"),
    ("memos", "memos"),
    ("focusSessions", "focus_sessions"),
];

const MEMO_GROUPS: &[(&str, &[&str])] = &[
    ("memo_rules", &["reminder", "remindAt", "repeat"]),
    ("memo_completions", &["completed", "completedAt", "done"]),
];

pub fn tables() -> impl Iterator<Item = &'static str> {
    TABLES
        .iter()
        .map(|(_, t)| *t)
        .chain(MEMO_GROUPS.iter().map(|(t, _)| *t))
        .chain(plans::TABLES.iter().copied())
        .chain(["note_tag_links"])
}

pub fn active(db: &Connection, scope: &str) -> Result<bool, StorageError> {
    let version = crate::schema_version(db)?;
    if !(3..=crate::SCHEMA_VERSION).contains(&version) {
        return Err(StorageError::UnsupportedSchema(version));
    }
    Ok(scope == "desktop" && version == 5)
}

pub(crate) fn table(field: &str) -> Option<&'static str> {
    TABLES.iter().find(|(f, _)| *f == field).map(|(_, t)| *t)
}

fn install(db: &Connection) -> Result<(), StorageError> {
    for (field, table) in TABLES {
        db.execute_batch(&format!(
            "CREATE TABLE {table}(
            scope TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,
            payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(scope,id));
            CREATE INDEX {table}_order ON {table}(scope,position,id);"
        ))?;
        for (event, source) in [("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")] {
            db.execute_batch(&format!(
                "CREATE TRIGGER {table}_version_{event} AFTER {event} ON {table}
            BEGIN INSERT INTO workspace_record_version(scope,field,id,version)
            VALUES({source}.scope,'{field}',{source}.id,1)
            ON CONFLICT(scope,field,id) DO UPDATE SET version=version+1; END;"
            ))?;
        }
    }
    db.execute_batch("CREATE INDEX cards_due ON cards(scope,json_extract(payload,'$.status'),json_extract(payload,'$.dueAt'),id);
        CREATE INDEX review_records_card ON review_records(scope,json_extract(payload,'$.cardId'),json_extract(payload,'$.reviewedAt'),id);
        CREATE INDEX knowledge_parent ON knowledge_bases(scope,json_extract(payload,'$.parentId'),id);
        CREATE INDEX note_directory ON workspace_record(scope,field,json_extract(payload,'$.knowledgeBaseId'),id);
        CREATE TABLE note_tag_links(scope TEXT NOT NULL,field TEXT NOT NULL,note_id TEXT NOT NULL,
            tag_id TEXT NOT NULL, PRIMARY KEY(scope,field,note_id,tag_id));
        CREATE INDEX note_tag_members ON note_tag_links(scope,tag_id,field,note_id);
        INSERT OR IGNORE INTO note_tag_links(scope,field,note_id,tag_id)
        SELECT r.scope,r.field,r.id,t.value FROM workspace_record r, json_each(r.payload,'$.tagIds') t
        WHERE t.type='text';
        CREATE TRIGGER note_tags_delete AFTER DELETE ON workspace_record BEGIN
            DELETE FROM note_tag_links WHERE scope=OLD.scope AND field=OLD.field AND note_id=OLD.id;
        END;")?;
    // Tag membership is a derived lookup. The original token order and any
    // unrecognised entries remain in the note for lossless export.
    for (event, condition) in [
        ("INSERT", ""),
        (
            "UPDATE",
            "WHEN json_extract(NEW.payload,'$.tagIds') IS NOT json_extract(OLD.payload,'$.tagIds')",
        ),
    ] {
        db.execute_batch(&format!("CREATE TRIGGER note_tags_{event} AFTER {event} ON workspace_record {condition} BEGIN
            DELETE FROM note_tag_links WHERE scope=NEW.scope AND field=NEW.field AND note_id=NEW.id;
            INSERT OR IGNORE INTO note_tag_links(scope,field,note_id,tag_id)
            SELECT NEW.scope,NEW.field,NEW.id,value FROM json_each(NEW.payload,'$.tagIds') WHERE type='text';
            END;"))?;
    }
    for (table, _) in MEMO_GROUPS {
        db.execute_batch(&format!("CREATE TABLE {table}(scope TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(scope,id))"))?;
    }
    plans::install(db)?;
    Ok(())
}

/// Run only from the explicit upgrade action and its caller-owned transaction.
/// An old v4 workspace already has the note tables. Migrate each new collection
/// even in that case and compare the reconstructed snapshot before switching.
pub fn activate_on(db: &Connection, expected: i64) -> Result<i64, StorageError> {
    if db.is_autocommit() {
        return Err(StorageError::InvalidRecord);
    }
    let scope = "desktop";
    let before = crate::read_on(db, scope)?;
    if before.revision != expected {
        return Err(StorageError::StaleRevision);
    }
    if active(db, scope)? {
        return Ok(expected);
    }
    records::activate_on(db, scope, expected)?;
    install(db)?;
    for (field, table) in TABLES {
        db.execute(
            "INSERT INTO workspace_record_collection(scope,field,present) VALUES(?1,?2,0)",
            params![scope, field],
        )?;
        if let Some(value) = before.data.get(*field) {
            replace(db, scope, field, table, Some(value))?;
            db.execute(
                "DELETE FROM workspace_field WHERE scope=?1 AND field=?2",
                params![scope, field],
            )?;
        }
    }
    db.pragma_update(None, "user_version", 5)?;
    if crate::read_on(db, scope)?.data != before.data {
        return Err(StorageError::InvalidRecord);
    }
    Ok(expected)
}

// Domain commands may materialise a previously absent optional array as null.
fn presence(db: &Connection, scope: &str, field: &str) -> Result<i64, StorageError> {
    db.query_row(
        "SELECT present FROM workspace_record_collection WHERE scope=?1 AND field=?2",
        params![scope, field],
        |row| row.get(0),
    )
    .optional()?
    .filter(|n| (0..=2).contains(n))
    .ok_or(StorageError::InvalidRecord)
}

pub(crate) fn read(
    db: &Connection,
    scope: &str,
    field: &str,
    table: &str,
) -> Result<Option<Value>, StorageError> {
    match presence(db, scope, field)? {
        0 => return Ok(None),
        2 => return Ok(Some(Value::Null)),
        _ => {}
    }
    let mut stmt = db.prepare(&format!(
        "SELECT id,payload FROM {table} WHERE scope=?1 ORDER BY position,id"
    ))?;
    let mut rows = stmt.query([scope])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let mut value: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        if value["id"] != id {
            return Err(StorageError::InvalidRecord);
        }
        if field == "plans" {
            plans::hydrate(db, scope, &id, &mut value)?;
        }
        if field == "memos" {
            for (name, _) in MEMO_GROUPS {
                let part: Option<String> = db
                    .prepare_cached(&format!(
                        "SELECT payload FROM {name} WHERE scope=?1 AND id=?2"
                    ))?
                    .query_row(params![scope, id], |r| r.get(0))
                    .optional()?;
                if let Some(part) = part {
                    value
                        .as_object_mut()
                        .ok_or(StorageError::InvalidRecord)?
                        .extend(serde_json::from_str::<Fields>(&part)?);
                }
            }
        }
        result.push(value);
    }
    Ok(Some(Value::Array(result)))
}

fn save_memo_parts(
    db: &Connection,
    scope: &str,
    id: &str,
    value: &mut Value,
) -> Result<bool, StorageError> {
    let mut changed = false;
    for (name, keys) in MEMO_GROUPS {
        let mut group = Fields::new();
        for key in *keys {
            if let Some(v) = value.as_object_mut().and_then(|obj| obj.remove(*key)) {
                group.insert((*key).to_owned(), v);
            }
        }
        changed |= if group.is_empty() {
            db.execute(
                &format!("DELETE FROM {name} WHERE scope=?1 AND id=?2"),
                params![scope, id],
            )?
        } else {
            db.execute(&format!("INSERT INTO {name}(scope,id,payload) VALUES(?1,?2,?3) ON CONFLICT(scope,id) DO UPDATE SET payload=excluded.payload WHERE payload<>excluded.payload"),params![scope,id,serde_json::to_string(&group)?])?
        } > 0;
    }
    Ok(changed)
}

pub(crate) fn replace(
    db: &Connection,
    scope: &str,
    field: &str,
    table: &str,
    value: Option<&Value>,
) -> Result<bool, StorageError> {
    let (present, rows) = match value {
        None => (0, &[][..]),
        Some(Value::Null) => (2, &[][..]),
        Some(v) => (
            1,
            v.as_array().ok_or(StorageError::InvalidRecord)?.as_slice(),
        ),
    };
    let mut prior = db
        .prepare(&format!(
            "SELECT id,position,payload FROM {table} WHERE scope=?1"
        ))?
        .query_map([scope], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get::<_, usize>(1)?, r.get::<_, String>(2)?),
            ))
        })?
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    let mut upsert = db.prepare(&format!(
        "INSERT INTO {table}(scope,id,position,payload) VALUES(?1,?2,?3,?4)
        ON CONFLICT(scope,id) DO UPDATE SET position=excluded.position,payload=excluded.payload"
    ))?;
    let mut seen = BTreeSet::new();
    let mut changed = false;
    for (pos, row) in rows.iter().enumerate() {
        let id = row["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or(StorageError::InvalidRecord)?;
        if !seen.insert(id) {
            return Err(StorageError::InvalidRecord);
        }
        let mut split;
        let (header, parts_changed) = match field {
            "memos" => {
                split = row.clone();
                let c = save_memo_parts(db, scope, id, &mut split)?;
                (&split, c)
            }
            "plans" => {
                split = row.clone();
                let c = plans::save(db, scope, id, &mut split)?;
                (&split, c)
            }
            _ => (row, false),
        };
        let payload = serde_json::to_string(header)?;
        if prior
            .remove(id)
            .is_none_or(|(p, v)| p != pos || v != payload)
        {
            upsert.execute(params![scope, id, pos, payload])?;
            changed = true;
        } else if parts_changed {
            db.execute("UPDATE workspace_record_version SET version=version+1 WHERE scope=?1 AND field=?2 AND id=?3",params![scope,field,id])?;
            changed = true;
        }
    }
    for id in prior.keys() {
        if field == "plans" {
            plans::remove(db, scope, id)?;
        }
        if field == "memos" {
            save_memo_parts(db, scope, id, &mut json!({}))?;
        }
        db.execute(
            &format!("DELETE FROM {table} WHERE scope=?1 AND id=?2"),
            params![scope, id],
        )?;
        changed = true;
    }
    if presence(db, scope, field)? != present {
        db.execute(
            "UPDATE workspace_record_collection SET present=?3 WHERE scope=?1 AND field=?2",
            params![scope, field, present],
        )?;
        changed = true;
    }
    Ok(changed)
}

/// A restored plan can reuse its ID. Apply the caller's committed generation
/// in the same transaction, even when the interchange header omits that field.
pub fn set_plan_generation_on(
    db: &Connection,
    id: &str,
    generation: i64,
) -> Result<(), StorageError> {
    if db.is_autocommit() || generation < 1 {
        return Err(StorageError::InvalidRecord);
    }
    let changed = db.execute(
        "UPDATE plan_occurrences SET plan_generation=?2
        WHERE scope='desktop' AND plan_id=?1 AND plan_generation<>?2",
        params![id, generation],
    )?;
    if changed > 0 && !db.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, bool>(0))? {
        db.execute(
            "UPDATE plan_completions SET plan_generation=?2
            WHERE scope='desktop' AND plan_id=?1 AND plan_generation<>?2",
            params![id, generation],
        )?;
    }
    Ok(())
}

pub(crate) fn references(db: &Connection, reference: &str) -> Result<bool, StorageError> {
    if active(db, "desktop")? {
        for table in tables().filter(|name| *name != "note_tag_links") {
            if db.query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE instr(lower(payload),?1)>0)"),
                [reference],
                |r| r.get::<_, bool>(0),
            )? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
