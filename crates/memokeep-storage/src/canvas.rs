//! 无限画布的本机存储：工作空间内独立的 `canvas.sqlite`。
//!
//! - 画布写入频繁、体积大，单独成库，不与笔记、卡片等业务库抢写锁。
//! - 元素按行存储，R*Tree 空间索引按视口取可见元素；索引是本机派生数据，不同步。
//! - 一批元素操作在一个事务里提交（调用方负责攒批，例如每 150 ms 或 32 条）。重放同一批操作结果不变。
//! - 可写画布数量由 [`CanvasQuota`] 决定：社区版默认 3 张，Pro 在权益校验通过后注入不限数量的实现。
//!   已有画布永远可以查看、导出、删除，限制只作用于「继续写」。

use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// 免费版可写画布数量。
pub const FREE_WRITABLE_CANVASES: usize = 3;
const CANVAS_SCHEMA_VERSION: i64 = 2;

#[derive(Debug, Error)]
pub enum CanvasError {
    #[error("画布数据库操作失败：{0}")]
    Sql(#[from] rusqlite::Error),
    #[error("画布数据库版本不受支持：{0}")]
    UnsupportedSchema(i64),
    #[error("免费版可写 {limit} 张画布，开通会员后不限数量")]
    QuotaExceeded { limit: usize },
    #[error("这张画布当前为只读：免费版可写 {limit} 张画布")]
    ReadOnly { limit: usize },
    #[error("画布不存在或已删除")]
    CanvasNotFound,
    #[error("画布元素无效：{0}")]
    InvalidElement(String),
    #[error("画布名称不能为空，最长 {max} 个字")]
    InvalidTitle { max: usize },
    #[error("纸张设置无效：{0}")]
    InvalidPaper(String),
}

/// 纸张类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PaperKind {
    Blank,
    Lines,
    Grid,
    Dots,
}

/// 画布纸张：类型、背景色、辅助线颜色与间距（世界坐标 pt）。没有设置的旧画布按默认点状米白纸显示。
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CanvasPaper {
    pub kind: PaperKind,
    /// `#RRGGBB`
    pub background: String,
    /// `#RRGGBB`
    pub guide: String,
    pub spacing: u32,
}

/// 辅助线间距范围（pt）。
pub const PAPER_SPACING_MIN: u32 = 8;
pub const PAPER_SPACING_MAX: u32 = 96;

impl CanvasPaper {
    fn validate(&self) -> Result<(), CanvasError> {
        let hex = |c: &str| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit());
        if !hex(&self.background) || !hex(&self.guide) {
            return Err(CanvasError::InvalidPaper("颜色应为 #RRGGBB".into()));
        }
        if !(PAPER_SPACING_MIN..=PAPER_SPACING_MAX).contains(&self.spacing) {
            return Err(CanvasError::InvalidPaper(format!("辅助线间距应在 {PAPER_SPACING_MIN}–{PAPER_SPACING_MAX} 之间")));
        }
        Ok(())
    }

    fn encode(paper: Option<&CanvasPaper>) -> Result<Option<String>, CanvasError> {
        match paper {
            None => Ok(None),
            Some(p) => {
                p.validate()?;
                let mut p = p.clone();
                p.background.make_ascii_uppercase();
                p.guide.make_ascii_uppercase();
                serde_json::to_string(&p).map(Some).map_err(|e| CanvasError::InvalidPaper(e.to_string()))
            }
        }
    }
}

/// 画布名称的最大字数。
pub const CANVAS_TITLE_MAX: usize = 80;

/// 可写画布数量的来源。core 只提供免费版实现；Pro 在权益校验通过后提供不限数量的实现。
pub trait CanvasQuota {
    /// `None` 表示不限数量。
    fn writable_limit(&self) -> Option<usize>;
}

/// 社区版默认：最多 3 张可写画布。
pub struct FreeQuota;

impl CanvasQuota for FreeQuota {
    fn writable_limit(&self) -> Option<usize> {
        Some(FREE_WRITABLE_CANVASES)
    }
}

/// 包围盒（世界坐标）。
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl Bounds {
    fn valid(&self) -> bool {
        [self.min_x, self.min_y, self.max_x, self.max_y].iter().all(|v| v.is_finite())
            && self.min_x <= self.max_x
            && self.min_y <= self.max_y
    }
}

/// 一个元素的完整内容。
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Element {
    pub element_id: String,
    /// stroke / text / image / pdf-page / card-ref ……；不认识的类型原样保存。
    pub kind: String,
    /// 分数索引，按字符串排序决定层级。
    pub z: String,
    pub bounds: Bounds,
    /// 笔画为 `memokeep-ink` v1 二进制；其他元素为 UTF-8 JSON。
    pub payload: Vec<u8>,
    /// 元素版本（逻辑时钟 + 设备 ID），用于以后的合并。
    pub version: String,
}

/// 一条元素操作。笔画提交后不可变：修改笔画等于删除旧笔、新增新笔。
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum ElementOp {
    /// 新增元素；已存在（含已删除）的 ID 会被忽略，重放安全。
    Add { element: Element },
    /// 修改非笔画元素（文字框、图片等）的位置、层级或内容。
    Update { element: Element },
    /// 删除元素：留下墓碑，可从「最近删除」恢复。
    Delete { element_id: String, version: String },
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    pub applied: usize,
    /// 重复提交或目标已删除而被忽略的操作数。
    pub ignored: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasInfo {
    pub canvas_id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub writable: bool,
    /// 没有设置时为 `None`（旧画布），由界面按默认纸张显示。
    pub paper: Option<CanvasPaper>,
}

pub struct CanvasStore {
    conn: Connection,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS canvas (
  canvas_id   TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER,
  paper       TEXT
);
CREATE TABLE IF NOT EXISTS canvas_element (
  rowid       INTEGER PRIMARY KEY,
  canvas_id   TEXT NOT NULL,
  element_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  z           TEXT NOT NULL,
  min_x REAL NOT NULL, min_y REAL NOT NULL, max_x REAL NOT NULL, max_y REAL NOT NULL,
  payload     BLOB NOT NULL,
  version     TEXT NOT NULL,
  deleted_at  INTEGER,
  UNIQUE (canvas_id, element_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS canvas_element_rtree USING rtree(id, min_x, max_x, min_y, max_y);
CREATE TABLE IF NOT EXISTS canvas_op_journal (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  canvas_id   TEXT NOT NULL,
  element_id  TEXT NOT NULL,
  op          TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas_writable (
  canvas_id   TEXT PRIMARY KEY
);
";

impl CanvasStore {
    /// 打开（不存在则创建）画布库。
    pub fn open(path: &Path) -> Result<Self, CanvasError> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        // WAL 下应用崩溃不丢已提交数据；NORMAL 省掉每次提交的强制刷盘，只在系统断电时可能丢最后几次提交。
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        match version {
            0 => {
                conn.execute_batch(SCHEMA)?;
                conn.execute_batch(&format!("PRAGMA user_version = {CANVAS_SCHEMA_VERSION}"))?;
            }
            // v1 → v2：画布表加纸张设置列，已有画布保持默认纸张。
            1 => {
                conn.execute_batch(&format!("BEGIN; ALTER TABLE canvas ADD COLUMN paper TEXT; PRAGMA user_version = {CANVAS_SCHEMA_VERSION}; COMMIT;"))?;
            }
            CANVAS_SCHEMA_VERSION => {}
            other => return Err(CanvasError::UnsupportedSchema(other)),
        }
        Ok(Self { conn })
    }

    /// 新建画布。可写画布已满时拒绝，并提示开通会员。
    pub fn create_canvas(&mut self, canvas_id: &str, title: &str, now: i64, quota: &dyn CanvasQuota) -> Result<(), CanvasError> {
        self.create_canvas_with_paper(canvas_id, title, None, now, quota)
    }

    /// 新建画布并保存纸张设置。
    pub fn create_canvas_with_paper(
        &mut self,
        canvas_id: &str,
        title: &str,
        paper: Option<&CanvasPaper>,
        now: i64,
        quota: &dyn CanvasQuota,
    ) -> Result<(), CanvasError> {
        let paper = CanvasPaper::encode(paper)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(limit) = quota.writable_limit() {
            if writable_ids(&tx, limit)?.len() >= limit {
                return Err(CanvasError::QuotaExceeded { limit });
            }
        }
        tx.execute(
            "INSERT INTO canvas (canvas_id, title, created_at, updated_at, paper) VALUES (?1, ?2, ?3, ?3, ?4)",
            params![canvas_id, title, now, paper],
        )?;
        // 有自选名单时，新画布占用一个名额加入名单。
        let has_list: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM canvas_writable)", [], |r| r.get(0))?;
        if has_list {
            tx.execute("INSERT OR IGNORE INTO canvas_writable (canvas_id) VALUES (?1)", params![canvas_id])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// 列出未删除的画布，最近编辑的在前，并标出是否可写。
    pub fn list_canvases(&self, quota: &dyn CanvasQuota) -> Result<Vec<CanvasInfo>, CanvasError> {
        let writable = match quota.writable_limit() {
            Some(limit) => Some(writable_ids(&self.conn, limit)?),
            None => None,
        };
        let mut stmt = self.conn.prepare(
            "SELECT canvas_id, title, created_at, updated_at, paper FROM canvas WHERE deleted_at IS NULL ORDER BY updated_at DESC, canvas_id",
        )?;
        let rows = stmt.query_map([], |r| {
            let paper: Option<String> = r.get(4)?;
            // 读不懂的纸张设置（例如以后的新字段）按默认纸张显示，不影响打开画布。
            let paper = paper.and_then(|text| serde_json::from_str(&text).ok());
            Ok(CanvasInfo { canvas_id: r.get(0)?, title: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)?, writable: true, paper })
        })?;
        let mut out = Vec::new();
        for row in rows {
            let mut info = row?;
            if let Some(ids) = &writable { info.writable = ids.contains(&info.canvas_id); }
            out.push(info);
        }
        Ok(out)
    }

    /// 用户自己选择哪几张画布可写（会员到期后）。超过名额的部分被截掉。
    pub fn choose_writable(&mut self, canvas_ids: &[String], quota: &dyn CanvasQuota) -> Result<(), CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM canvas_writable", [])?;
        let limit = quota.writable_limit().unwrap_or(usize::MAX);
        // 先跳过不存在和重复的 ID，再按名额截断，名额不会被无效项占掉。
        let mut chosen = std::collections::HashSet::new();
        for id in canvas_ids {
            if chosen.len() >= limit { break; }
            if !chosen.contains(id.as_str()) && canvas_exists(&tx, id)? {
                tx.execute("INSERT OR IGNORE INTO canvas_writable (canvas_id) VALUES (?1)", params![id])?;
                chosen.insert(id.as_str());
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// 重命名画布。只改名称，不算编辑：不改更新时间，也就不影响哪几张可写；只读画布同样可以改名。
    pub fn rename_canvas(&mut self, canvas_id: &str, title: &str) -> Result<String, CanvasError> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > CANVAS_TITLE_MAX {
            return Err(CanvasError::InvalidTitle { max: CANVAS_TITLE_MAX });
        }
        let changed = self.conn.execute(
            "UPDATE canvas SET title = ?2 WHERE canvas_id = ?1 AND deleted_at IS NULL",
            params![canvas_id, title],
        )?;
        if changed == 0 { return Err(CanvasError::CanvasNotFound); }
        Ok(title.to_owned())
    }

    /// 更换纸张。和改名一样不算编辑：不改更新时间，只读画布也可以换。
    pub fn set_paper(&mut self, canvas_id: &str, paper: &CanvasPaper) -> Result<CanvasPaper, CanvasError> {
        let text = CanvasPaper::encode(Some(paper))?;
        let changed = self.conn.execute(
            "UPDATE canvas SET paper = ?2 WHERE canvas_id = ?1 AND deleted_at IS NULL",
            params![canvas_id, text],
        )?;
        if changed == 0 { return Err(CanvasError::CanvasNotFound); }
        Ok(text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| paper.clone()))
    }

    /// 删除画布（进「最近删除」），释放可写名额。
    pub fn delete_canvas(&mut self, canvas_id: &str, now: i64) -> Result<(), CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute("UPDATE canvas SET deleted_at = ?2 WHERE canvas_id = ?1 AND deleted_at IS NULL", params![canvas_id, now])?;
        if changed == 0 { return Err(CanvasError::CanvasNotFound); }
        tx.execute("DELETE FROM canvas_writable WHERE canvas_id = ?1", params![canvas_id])?;
        tx.commit()?;
        Ok(())
    }

    /// 在一个事务里应用一批元素操作。画布只读时整批拒绝，不写入任何内容。
    pub fn apply_ops(&mut self, canvas_id: &str, ops: &[ElementOp], now: i64, quota: &dyn CanvasQuota) -> Result<ApplyReport, CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !canvas_exists(&tx, canvas_id)? { return Err(CanvasError::CanvasNotFound); }
        if let Some(limit) = quota.writable_limit() {
            if !writable_ids(&tx, limit)?.iter().any(|id| id == canvas_id) {
                return Err(CanvasError::ReadOnly { limit });
            }
        }
        let mut report = ApplyReport::default();
        for op in ops {
            let changed = match op {
                ElementOp::Add { element } => add(&tx, canvas_id, element)?,
                ElementOp::Update { element } => update(&tx, canvas_id, element)?,
                ElementOp::Delete { element_id, version } => delete(&tx, canvas_id, element_id, version, now)?,
            };
            if changed {
                report.applied += 1;
                let (element_id, name) = match op {
                    ElementOp::Add { element } => (&element.element_id, "add"),
                    ElementOp::Update { element } => (&element.element_id, "update"),
                    ElementOp::Delete { element_id, .. } => (element_id, "delete"),
                };
                tx.execute(
                    "INSERT INTO canvas_op_journal (canvas_id, element_id, op, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![canvas_id, element_id, name, now],
                )?;
            } else {
                report.ignored += 1;
            }
        }
        if report.applied > 0 {
            tx.execute("UPDATE canvas SET updated_at = MAX(updated_at, ?2) WHERE canvas_id = ?1", params![canvas_id, now])?;
        }
        tx.commit()?;
        Ok(report)
    }

    /// 取与视口相交、未删除的元素，按层级从下到上排列。
    pub fn query_viewport(&self, canvas_id: &str, view: Bounds) -> Result<Vec<Element>, CanvasError> {
        let mut stmt = self.conn.prepare(
            "SELECT e.element_id, e.kind, e.z, e.min_x, e.min_y, e.max_x, e.max_y, e.payload, e.version
             FROM canvas_element_rtree r JOIN canvas_element e ON e.rowid = r.id
             WHERE r.min_x <= ?2 AND r.max_x >= ?1 AND r.min_y <= ?4 AND r.max_y >= ?3
               AND e.canvas_id = ?5 AND e.deleted_at IS NULL
             ORDER BY e.z, e.element_id",
        )?;
        let rows = stmt.query_map(params![view.min_x, view.max_x, view.min_y, view.max_y, canvas_id], |r| {
            Ok(Element {
                element_id: r.get(0)?,
                kind: r.get(1)?,
                z: r.get(2)?,
                bounds: Bounds { min_x: r.get(3)?, min_y: r.get(4)?, max_x: r.get(5)?, max_y: r.get(6)? },
                payload: r.get(7)?,
                version: r.get(8)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// 尚未同步的操作数（同步出站队列长度）。
    pub fn pending_journal(&self, canvas_id: &str) -> Result<i64, CanvasError> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM canvas_op_journal WHERE canvas_id = ?1", params![canvas_id], |r| r.get(0))?)
    }
}

fn canvas_exists(conn: &Connection, canvas_id: &str) -> Result<bool, CanvasError> {
    Ok(conn
        .query_row("SELECT 1 FROM canvas WHERE canvas_id = ?1 AND deleted_at IS NULL", params![canvas_id], |_| Ok(()))
        .optional()?
        .is_some())
}

/// 当前可写的画布：有自选名单时用名单，否则取最近编辑的前 `limit` 张。
fn writable_ids(conn: &Connection, limit: usize) -> Result<Vec<String>, CanvasError> {
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let mut stmt = conn.prepare(
        "SELECT c.canvas_id FROM canvas c
         WHERE c.deleted_at IS NULL
           AND (NOT EXISTS (SELECT 1 FROM canvas_writable) OR c.canvas_id IN (SELECT canvas_id FROM canvas_writable))
         ORDER BY c.updated_at DESC, c.canvas_id LIMIT ?1",
    )?;
    let rows = stmt.query_map(params![limit], |r| r.get::<_, String>(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn check(element: &Element) -> Result<(), CanvasError> {
    if element.element_id.is_empty() || element.kind.is_empty() {
        return Err(CanvasError::InvalidElement("缺少 ID 或类型".into()));
    }
    if !element.bounds.valid() {
        return Err(CanvasError::InvalidElement(format!("{} 的包围盒无效", element.element_id)));
    }
    Ok(())
}

fn add(conn: &Connection, canvas_id: &str, e: &Element) -> Result<bool, CanvasError> {
    check(e)?;
    let inserted = conn.execute(
        "INSERT OR IGNORE INTO canvas_element (canvas_id, element_id, kind, z, min_x, min_y, max_x, max_y, payload, version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![canvas_id, e.element_id, e.kind, e.z, e.bounds.min_x, e.bounds.min_y, e.bounds.max_x, e.bounds.max_y, e.payload, e.version],
    )?;
    if inserted == 0 { return Ok(false); }
    let rowid = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO canvas_element_rtree (id, min_x, max_x, min_y, max_y) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![rowid, e.bounds.min_x, e.bounds.max_x, e.bounds.min_y, e.bounds.max_y],
    )?;
    Ok(true)
}

fn update(conn: &Connection, canvas_id: &str, e: &Element) -> Result<bool, CanvasError> {
    check(e)?;
    let current = conn
        .query_row(
            "SELECT rowid, kind, version FROM canvas_element WHERE canvas_id = ?1 AND element_id = ?2 AND deleted_at IS NULL",
            params![canvas_id, e.element_id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
        )
        .optional()?;
    let Some((rowid, kind, version)) = current else { return Ok(false) };
    if kind == "stroke" {
        return Err(CanvasError::InvalidElement("笔画提交后不可修改，请删除后新增".into()));
    }
    if version == e.version { return Ok(false); }
    conn.execute(
        "UPDATE canvas_element SET z = ?2, min_x = ?3, min_y = ?4, max_x = ?5, max_y = ?6, payload = ?7, version = ?8 WHERE rowid = ?1",
        params![rowid, e.z, e.bounds.min_x, e.bounds.min_y, e.bounds.max_x, e.bounds.max_y, e.payload, e.version],
    )?;
    conn.execute(
        "UPDATE canvas_element_rtree SET min_x = ?2, max_x = ?3, min_y = ?4, max_y = ?5 WHERE id = ?1",
        params![rowid, e.bounds.min_x, e.bounds.max_x, e.bounds.min_y, e.bounds.max_y],
    )?;
    Ok(true)
}

fn delete(conn: &Connection, canvas_id: &str, element_id: &str, version: &str, now: i64) -> Result<bool, CanvasError> {
    let rowid = conn
        .query_row(
            "SELECT rowid FROM canvas_element WHERE canvas_id = ?1 AND element_id = ?2 AND deleted_at IS NULL",
            params![canvas_id, element_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let Some(rowid) = rowid else { return Ok(false) };
    conn.execute("UPDATE canvas_element SET deleted_at = ?2, version = ?3 WHERE rowid = ?1", params![rowid, now, version])?;
    conn.execute("DELETE FROM canvas_element_rtree WHERE id = ?1", params![rowid])?;
    Ok(true)
}
