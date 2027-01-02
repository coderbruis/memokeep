//! 旧库内嵌归类，v6 使用独立目录。列表整理和编辑器保存拼页都以事务中的最新值为准。
use super::{journal, Bounds, CanvasError, CanvasLayout, CanvasStore};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Organization {
    folder: String,
    tags: Vec<String>,
    favorite: bool,
}

pub(super) fn folder_path(raw: &str) -> Result<String, CanvasError> {
    let parts: Vec<_> = raw
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() > 8
        || parts.iter().any(|s| {
            s.chars().count() > 40 || matches!(*s, "." | "..") || s.chars().any(char::is_control)
        })
    {
        return Err(CanvasError::InvalidLayout("目录路径无效".into()));
    }
    Ok(parts.join("/"))
}

impl Organization {
    fn apply(&self, layout: &mut CanvasLayout) -> Result<(), CanvasError> {
        let folder = folder_path(&self.folder)?;
        let mut seen = HashSet::new();
        let tags: Vec<_> = self
            .tags
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
            .collect();
        if tags.len() > 20
            || tags
                .iter()
                .any(|s| s.chars().count() > 32 || s.chars().any(char::is_control))
        {
            return Err(CanvasError::InvalidLayout("目录或标签无效".into()));
        }
        let mut fields = layout.extra.get("organization")
            .and_then(serde_json::Value::as_object).cloned().unwrap_or_default();
        fields.insert("folder".into(), serde_json::json!(folder));
        fields.insert("tags".into(), serde_json::json!(tags));
        fields.insert("favorite".into(), serde_json::json!(self.favorite));
        layout.extra.insert("organization".into(), serde_json::Value::Object(fields));
        Ok(())
    }

    pub(super) fn initial(&self) -> Result<String, CanvasError> {
        let mut layout = blank();
        self.apply(&mut layout)?;
        layout.encode()
    }
}

pub(super) fn blank() -> CanvasLayout {
    CanvasLayout {
        pages: vec![[0, 0]],
        anchors: vec![],
        extra: Default::default(),
    }
}

fn current(db: &Connection, id: &str) -> Result<Option<CanvasLayout>, CanvasError> {
    let raw: Option<String> = db
        .query_row(
            "SELECT layout FROM canvas WHERE canvas_id=?1 AND deleted_at IS NULL",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(CanvasError::CanvasNotFound)?;
    let mut layout = raw
        .map(|s| serde_json::from_str(&s).map_err(|e| CanvasError::InvalidLayout(e.to_string())))
        .transpose()?;
    if super::folders::enabled(db)? {
        super::folders::materialize(db, id, layout.get_or_insert_with(blank))?;
    }
    Ok(layout)
}

pub(super) fn editor_layout(
    db: &Connection,
    id: &str,
    layout: &CanvasLayout,
) -> Result<CanvasLayout, CanvasError> {
    let mut next = layout.clone();
    next.extra.remove("organization");
    if let Some(mut saved) = current(db, id)? {
        if let Some(value) = saved.extra.remove("organization") {
            next.extra.insert("organization".into(), value);
        }
    }
    Ok(next)
}

#[derive(Deserialize)]
struct Note {
    text: String,
    #[serde(default)]
    style: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextHit {
    cursor: i64,
    canvas_id: String,
    element_id: String,
    kind: &'static str,
    snippet: String,
    bounds: Bounds,
}

fn save_organization(
    db: &Connection,
    id: &str,
    layout: &CanvasLayout,
    now: i64,
) -> Result<(), CanvasError> {
    if super::folders::enabled(db)? {
        if super::folders::store(db, id, &layout.extra["organization"])? {
            journal(db, id, "", "canvas.organization", now)?;
        }
        return Ok(());
    }
    let text = layout.encode()?;
    if db.execute(
        "UPDATE canvas SET layout=?2 WHERE canvas_id=?1 AND layout IS NOT ?2",
        params![id, text],
    )? != 0
    {
        journal(db, id, "", "canvas.layout", now)?;
    }
    Ok(())
}

impl CanvasStore {
    // 和画布重命名一样，只读也可整理，不改变最近书写排序和可写名单。
    pub fn organize(
        &mut self,
        id: &str,
        organization: &Organization,
        now: i64,
    ) -> Result<CanvasLayout, CanvasError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut layout = current(&tx, id)?.unwrap_or_else(blank);
        organization.apply(&mut layout)?;
        save_organization(&tx, id, &layout, now)?;
        tx.commit()?;
        Ok(layout)
    }

    /// 目录由画布路径派生。移除目录时直属画布回到根目录，子目录保留相对路径。
    pub fn move_folder(&mut self, from: &str, to: &str, now: i64) -> Result<usize, CanvasError> {
        let from = folder_path(from)?;
        let target = folder_path(to)?;
        let prefix = format!("{from}/");
        if from.is_empty() || (!to.is_empty() && target.is_empty()) || target.starts_with(&prefix) {
            return Err(CanvasError::InvalidLayout("无法移到此目录".into()));
        }
        if from == target {
            return Ok(0);
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if super::folders::enabled(&tx)? {
            let count = super::folders::move_path(&tx, &from, &target, now)?;
            tx.commit()?;
            return Ok(count);
        }
        let mut occupied = HashSet::new();
        let mut moves = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT canvas_id, json_extract(layout,'$.organization.folder') FROM canvas
                 WHERE deleted_at IS NULL AND layout IS NOT NULL ORDER BY canvas_id",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let Some(path) = row.get::<_, Option<String>>(1)? else {
                    continue;
                };
                let next = if path == from {
                    target.clone()
                } else if let Some(suffix) = path.strip_prefix(&prefix) {
                    folder_path(&format!("{target}/{suffix}"))?
                } else {
                    if !path.is_empty() {
                        occupied.insert(path);
                    }
                    continue;
                };
                moves.push((row.get::<_, String>(0)?, next));
            }
        }
        if occupied.contains(&target) || moves.iter().any(|(_, next)| occupied.contains(next)) {
            return Err(CanvasError::InvalidLayout("已存在同名目录".into()));
        }
        let count = moves.len();
        for (id, next) in moves {
            let mut layout = current(&tx, &id)?.ok_or(CanvasError::CanvasNotFound)?;
            let folder = layout
                .extra
                .get_mut("organization")
                .and_then(|org| org.get_mut("folder"))
                .ok_or_else(|| CanvasError::InvalidLayout("目录路径无效".into()))?;
            *folder = serde_json::Value::String(next);
            save_organization(&tx, &id, &layout, now)?;
        }
        tx.commit()?;
        Ok(count)
    }

    /// 只扫描未删除的文本，不解码笔画、图片或便利贴手写数组。每页 50 条，多取一条判断下一页。
    pub fn search_notes(
        &self,
        query: &str,
        after: i64,
        ids: Option<&[String]>,
    ) -> Result<Vec<TextHit>, CanvasError> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(vec![]);
        }
        let allowed = ids.map(|list| list.iter().map(String::as_str).collect::<HashSet<_>>());
        let mut stmt = self.conn.prepare(
            "SELECT e.rowid,e.canvas_id,e.element_id,e.payload,e.min_x,e.min_y,e.max_x,e.max_y
             FROM canvas_element e JOIN canvas c ON c.canvas_id=e.canvas_id
             WHERE e.rowid>?1 AND e.kind='note' AND e.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY e.rowid")?;
        let mut rows = stmt.query([after])?;
        let mut hits = Vec::new();
        while let Some(r) = rows.next()? {
            let canvas_id: String = r.get(1)?;
            if allowed
                .as_ref()
                .is_some_and(|set| !set.contains(canvas_id.as_str()))
            {
                continue;
            }
            let Ok(note) =
                serde_json::from_slice::<Note>(r.get_ref(3)?.as_blob().unwrap_or_default())
            else {
                continue;
            };
            let lower = note.text.to_lowercase();
            let Some(index) = lower.find(&needle) else {
                continue;
            };
            let start = lower[..index].chars().count().saturating_sub(20);
            let snippet = note.text.chars().skip(start).take(100).collect();
            hits.push(TextHit {
                cursor: r.get(0)?,
                canvas_id,
                element_id: r.get(2)?,
                kind: if note.style == "textbox" {
                    "textbox"
                } else {
                    "note"
                },
                snippet,
                bounds: Bounds {
                    min_x: r.get(4)?,
                    min_y: r.get(5)?,
                    max_x: r.get(6)?,
                    max_y: r.get(7)?,
                },
            });
            if hits.len() == 51 {
                break;
            }
        }
        Ok(hits)
    }
}
