//! 归类只改布局中的独立字段。列表整理和编辑器保存拼页都以事务中的最新值为准。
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

impl Organization {
    fn apply(&self, layout: &mut CanvasLayout) -> Result<(), CanvasError> {
        let parts: Vec<_> = self
            .folder
            .split('/')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let mut seen = HashSet::new();
        let tags: Vec<_> = self
            .tags
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && seen.insert(s.to_lowercase()))
            .collect();
        if parts.len() > 8
            || parts.iter().any(|s| {
                s.chars().count() > 40
                    || matches!(*s, "." | "..")
                    || s.chars().any(char::is_control)
            })
            || tags.len() > 20
            || tags
                .iter()
                .any(|s| s.chars().count() > 32 || s.chars().any(char::is_control))
        {
            return Err(CanvasError::InvalidLayout("目录或标签无效".into()));
        }
        layout.extra.insert(
            "organization".into(),
            serde_json::json!({
                "folder": parts.join("/"), "tags": tags, "favorite": self.favorite
            }),
        );
        Ok(())
    }

    pub(super) fn initial(&self) -> Result<String, CanvasError> {
        let mut layout = blank();
        self.apply(&mut layout)?;
        layout.encode()
    }
}

fn blank() -> CanvasLayout {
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
    raw.map(|s| serde_json::from_str(&s).map_err(|e| CanvasError::InvalidLayout(e.to_string())))
        .transpose()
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
        let text = layout.encode()?;
        if tx.execute(
            "UPDATE canvas SET layout=?2 WHERE canvas_id=?1 AND layout IS NOT ?2",
            params![id, text],
        )? != 0
        {
            journal(&tx, id, "", "canvas.layout", now)?;
        }
        tx.commit()?;
        Ok(layout)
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
