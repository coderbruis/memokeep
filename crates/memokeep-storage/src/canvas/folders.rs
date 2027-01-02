//! v6 is an explicit upgrade. Geometry and classification have independent
//! revisions. Older interchange formats still receive one assembled layout.
use super::{journal, library::folder_path, new_id, CanvasError, CanvasLayout, CanvasStore};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const SCHEMA: &str = "
CREATE TABLE canvas_folders (
    id TEXT PRIMARY KEY NOT NULL, parent TEXT REFERENCES canvas_folders(id),
    name TEXT NOT NULL, color TEXT, revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX sibling_name ON canvas_folders(coalesce(parent,''),name);
CREATE INDEX child_folders ON canvas_folders(parent);
CREATE TABLE canvas_organization (
    canvas_id TEXT PRIMARY KEY NOT NULL REFERENCES canvas ON DELETE CASCADE,
    folder_id TEXT REFERENCES canvas_folders, favorite INTEGER NOT NULL CHECK(favorite IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1, extensions TEXT NOT NULL
);
CREATE INDEX canvas_by_folder ON canvas_organization(folder_id);
CREATE TABLE canvas_tags (
    canvas_id TEXT NOT NULL REFERENCES canvas_organization ON DELETE CASCADE,
    position INTEGER NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(canvas_id,position)
);
CREATE INDEX canvases_by_tag ON canvas_tags(tag,canvas_id);
CREATE VIEW canvas_paths AS WITH RECURSIVE paths(id,path) AS (
    SELECT id,name FROM canvas_folders WHERE parent IS NULL UNION ALL
    SELECT f.id,p.path||'/'||f.name FROM canvas_folders f JOIN paths p ON f.parent=p.id
) SELECT id,path FROM paths;
CREATE VIEW canvas_classification AS
    SELECT o.canvas_id,json_set(o.extensions,'$.folder',coalesce(p.path,''),
        '$.favorite',json(CASE WHEN o.favorite THEN 'true' ELSE 'false' END),
        '$.tags',json((SELECT json_group_array(tag) FROM
            (SELECT tag FROM canvas_tags t WHERE t.canvas_id=o.canvas_id ORDER BY position)))) AS organization
    FROM canvas_organization o LEFT JOIN canvas_paths p ON p.id=o.folder_id;
";

#[derive(Deserialize, Serialize)]
pub struct Folder {
    pub path: String,
    pub color: Option<String>,
}

pub(super) fn enabled(db: &Connection) -> Result<bool, CanvasError> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    Ok(version == 6)
}

fn invalid() -> CanvasError {
    CanvasError::InvalidLayout("画布归类数据无效".into())
}
fn resolve(db: &Connection, path: &str) -> Result<Option<String>, CanvasError> {
    let mut parent: Option<String> = None;
    for part in folder_path(path)?.split('/').filter(|s| !s.is_empty()) {
        let existing = db
            .query_row(
                "SELECT id FROM canvas_folders WHERE parent IS ?1 AND name=?2",
                params![parent, part],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        parent = Some(if let Some(id) = existing {
            id
        } else {
            let id = new_id();
            db.execute(
                "INSERT INTO canvas_folders(id,parent,name) VALUES(?1,?2,?3)",
                params![id, parent, part],
            )?;
            id
        });
    }
    Ok(parent)
}

pub(super) fn materialize(
    db: &Connection,
    id: &str,
    layout: &mut CanvasLayout,
) -> Result<(), CanvasError> {
    if enabled(db)? {
        if let Some(text) = db
            .query_row(
                "SELECT organization FROM canvas_classification WHERE canvas_id=?1",
                [id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            layout.extra.insert(
                "organization".into(),
                serde_json::from_str(&text).map_err(|_| invalid())?,
            );
        }
    }
    Ok(())
}

pub(super) fn store(db: &Connection, id: &str, org: &Value) -> Result<bool, CanvasError> {
    let old: Option<String> = db
        .query_row(
            "SELECT organization FROM canvas_classification WHERE canvas_id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    if old
        .as_deref()
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|_| invalid())?
        .as_ref()
        == Some(org)
    {
        return Ok(false);
    }
    let mut extra = org.as_object().ok_or_else(invalid)?.clone();
    let path = extra
        .remove("folder")
        .unwrap_or(Value::String(String::new()));
    let path = path.as_str().ok_or_else(invalid)?;
    if folder_path(path)? != path {
        return Err(invalid());
    }
    let folder = resolve(db, path)?;
    let favorite = extra
        .remove("favorite")
        .unwrap_or(Value::Bool(false))
        .as_bool()
        .ok_or_else(invalid)?;
    let tags = extra.remove("tags").unwrap_or(Value::Array(vec![]));
    db.execute(
        "INSERT INTO canvas_organization(canvas_id,folder_id,favorite,extensions)
        VALUES(?1,?2,?3,?4) ON CONFLICT(canvas_id) DO UPDATE SET folder_id=excluded.folder_id,
        favorite=excluded.favorite,extensions=excluded.extensions,revision=revision+1",
        params![id, folder, favorite, Value::Object(extra).to_string()],
    )?;
    db.execute("DELETE FROM canvas_tags WHERE canvas_id=?1", [id])?;
    for (i, tag) in tags.as_array().ok_or_else(invalid)?.iter().enumerate() {
        db.execute(
            "INSERT INTO canvas_tags(canvas_id,position,tag) VALUES(?1,?2,?3)",
            params![id, i, tag.as_str().ok_or_else(invalid)?],
        )?;
    }
    Ok(true)
}

/// Import a legacy header inside the caller's existing write transaction.
pub fn separate_canvas_layout(
    db: &Connection,
    id: &str,
    raw: Option<&str>,
) -> Result<(), CanvasError> {
    if !enabled(db)? {
        return Ok(());
    }
    if db.is_autocommit() {
        return Err(invalid());
    }
    let mut layout: Option<CanvasLayout> = raw
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| invalid())?;
    if let Some(org) = layout.as_mut().and_then(|v| v.extra.remove("organization")) {
        store(db, id, &org)?;
        let text = layout.as_ref().ok_or_else(invalid)?.encode()?;
        db.execute(
            "UPDATE canvas SET layout=?2 WHERE canvas_id=?1",
            params![id, text],
        )?;
    } else {
        db.execute("DELETE FROM canvas_organization WHERE canvas_id=?1", [id])?;
    }
    Ok(())
}

/// Compatibility export for consumers reading within a database snapshot.
pub fn assembled_canvas_layout(
    db: &Connection,
    id: &str,
    raw: Option<String>,
) -> Result<Option<String>, CanvasError> {
    if !enabled(db)? {
        return Ok(raw);
    }
    let mut layout: CanvasLayout = raw
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| invalid())?
        .unwrap_or_else(super::library::blank);
    materialize(db, id, &mut layout)?;
    if raw.is_none() && !layout.extra.contains_key("organization") {
        return Ok(None);
    }
    Ok(Some(layout.encode()?))
}

impl CanvasStore {
    /// Explicit opt-in only. Keep v5 intact when validation or backup fails.
    pub fn upgrade_folders(&mut self, folders: &[Folder]) -> Result<(), CanvasError> {
        if enabled(&self.conn)? {
            return Ok(());
        }
        let path = self
            .conn
            .path()
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid)?;
        let target = format!("{path}.v5.{}.bak", new_id());
        self.conn.execute("VACUUM INTO ?1", [target])?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(SCHEMA)?;
        tx.pragma_update(None, "user_version", 6)?;
        for folder in folders {
            let id = resolve(&tx, &folder.path)?.ok_or_else(invalid)?;
            tx.execute(
                "UPDATE canvas_folders SET color=?2 WHERE id=?1",
                params![id, folder.color],
            )?;
        }
        let mut last: Option<String> = None;
        loop {
            let row = tx
                .query_row(
                    "SELECT canvas_id,layout FROM canvas WHERE layout IS NOT NULL
                AND canvas_id>coalesce(?1,'') ORDER BY canvas_id LIMIT 1",
                    [&last],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            let Some((id, raw)) = row else { break };
            separate_canvas_layout(&tx, &id, Some(&raw))?;
            last = Some(id);
        }
        tx.commit()?;
        Ok(())
    }
    pub fn folders(&self) -> Result<Vec<Folder>, CanvasError> {
        if !enabled(&self.conn)? {
            return Ok(vec![]);
        }
        let mut stmt = self.conn.prepare(
            "SELECT path,color FROM canvas_paths JOIN canvas_folders USING(id) ORDER BY path",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Folder {
                path: r.get(0)?,
                color: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

pub(super) fn move_path(
    db: &Connection,
    from: &str,
    to: &str,
    now: i64,
) -> Result<usize, CanvasError> {
    let Some(id) = db
        .query_row("SELECT id FROM canvas_paths WHERE path=?1", [from], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
    else {
        return Ok(0);
    };
    let mut directories =
        db.prepare("SELECT path FROM canvas_paths WHERE substr(path,1,length(?1)+1)=?1||'/'")?;
    for item in directories.query_map([from], |r| r.get::<_, String>(0))? {
        folder_path(&format!("{to}{}", &item?[from.len()..]))?;
    }
    let count: i64 = db.query_row(
        "SELECT count(*) FROM canvas_organization JOIN canvas USING(canvas_id)
        JOIN canvas_paths p ON p.id=folder_id WHERE deleted_at IS NULL AND
        (path=?1 OR substr(path,1,length(?1)+1)=?1||'/')",
        [from],
        |r| r.get(0),
    )?;
    if to.is_empty() {
        db.execute(
            "UPDATE canvas_organization SET folder_id=NULL,revision=revision+1 WHERE folder_id=?1",
            [&id],
        )?;
        db.execute(
            "UPDATE canvas_folders SET parent=NULL,revision=revision+1 WHERE parent=?1",
            [&id],
        )?;
        db.execute("DELETE FROM canvas_folders WHERE id=?1", [&id])?;
    } else {
        let (parent, name) = to.rsplit_once('/').unwrap_or(("", to));
        let parent = resolve(db, parent)?;
        db.execute(
            "UPDATE canvas_folders SET parent=?2,name=?3,revision=revision+1 WHERE id=?1",
            params![id, parent, name],
        )?;
    }
    journal(db, "", &id, "folder.move", now)?;
    Ok(count as usize)
}
