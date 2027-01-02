//! 无限画布的本机存储：工作空间内独立的 `canvas.sqlite`。
//!
//! - 画布写入频繁、体积大，单独成库，不与笔记、卡片等业务库抢写锁。
//! - 元素按行存储，R*Tree 空间索引按视口取可见元素；索引是本机派生数据，不同步。
//! - 一批元素操作在一个事务里提交（调用方负责攒批，例如每 150 ms 或 32 条）。重放同一批操作结果不变。
//! - 可写画布数量由 [`CanvasQuota`] 决定：社区版默认 3 张，Pro 在权益校验通过后注入不限数量的实现。
//!   已有画布永远可以查看、导出、删除，限制只作用于「继续写」。
//! - 为以后的同步预留身份（v3）：
//!   - 库可绑定一个工作空间（[`CanvasStore::bind_workspace`]），绑定后不能被别的工作空间打开。
//!     桌面的库本来就在工作空间目录里，可以不绑；手机按工作空间分目录存放并绑定。
//!   - 库有自己的设备号（`canvas_meta.device_id`），从备份恢复后换新号，避免两台设备共用一个号。
//!   - 画布带 `generation`（删除后恢复时加一）和 `entity_schema`，与同步契约的实体身份一致。
//!   - `canvas_op_journal` 是同步出站队列：每条有全局唯一的 `op_id`、设备号、设备内递增序号 `seq`
//!     和画布代次；画布本身的新建、改名、换纸、删除也记一条（`element_id` 为空）。

mod folders;
pub use folders::{assembled_canvas_layout, separate_canvas_layout, Folder};
mod library;
pub use library::{Organization, TextHit};

use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// 免费版可写画布数量。
pub const FREE_WRITABLE_CANVASES: usize = 3;
const CANVAS_SCHEMA_VERSION: i64 = 5;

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
    #[error("页面布局无效：{0}")]
    InvalidLayout(String),
    #[error("图片资源无效：{0}")]
    InvalidAsset(String),
    #[error("画布库属于另一个工作空间")]
    WorkspaceMismatch,
    #[error("画布日志已压缩，请从恢复基线重新加载")]
    BaselineRequired,
}

/// A sequence only has meaning within one incarnation of the journal.
#[derive(Clone, Debug)]
pub struct JournalCheckpoint {
    pub device_id: String,
    pub seq: i64,
}

pub(super) fn journal_floor(db: &Connection) -> Result<i64, CanvasError> {
    Ok(db.query_row("SELECT COALESCE((SELECT CAST(value AS INTEGER) FROM canvas_meta WHERE key='journal_floor'),0)", [], |r| r.get(0))?)
}

/// 纸张类型。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PaperKind {
    Blank,
    Lines,
    Grid,
    Dots,
    /// 更新的版本加的纸张类型：照常读出、原样保存，界面按空白纸显示；不能主动设成这个值。
    #[serde(other)]
    Unknown,
}

/// 新版本给纸张、布局、定位点加的字段：旧版本读进来不认识，原样保留，写回时一起写回，不会丢。
pub type ExtraFields = serde_json::Map<String, serde_json::Value>;
/// 布局（含未知字段）编码后的上限，防止异常数据把一行撑得很大。
const LAYOUT_JSON_MAX: usize = 64 * 1024;

/// 画布纸张：类型、背景色、辅助线颜色与间距（世界坐标 pt）。没有设置的旧画布按默认点状米白纸显示。
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasPaper {
    pub kind: PaperKind,
    /// `#RRGGBB`
    pub background: String,
    /// `#RRGGBB`
    pub guide: String,
    pub spacing: u32,
    #[serde(flatten)]
    pub extra: ExtraFields,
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
        if self.kind == PaperKind::Unknown { return Err(CanvasError::InvalidPaper("未知的纸张类型".into())); }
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
                let text = serde_json::to_string(&p).map_err(|e| CanvasError::InvalidPaper(e.to_string()))?;
                if text.len() > LAYOUT_JSON_MAX { return Err(CanvasError::InvalidPaper("纸张数据过大".into())); }
                Ok(Some(text))
            }
        }
    }
}

/// 画布布局：拼成可写区域的页面（按行列编号）和定位点。和纸张一样属于画布本身，
/// 随画布写入、备份和同步；没有设置的旧画布按只有 (0,0) 一页显示。
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLayout {
    /// `[列, 行]`，至少一页、不重复。
    pub pages: Vec<[i32; 2]>,
    #[serde(default)]
    pub anchors: Vec<CanvasAnchor>,
    #[serde(flatten)]
    pub extra: ExtraFields,
}

/// 定位点：保存的一个视角（世界坐标中心与缩放）。
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasAnchor {
    pub id: String,
    pub name: String,
    pub wx: f64,
    pub wy: f64,
    pub z: f64,
    #[serde(flatten)]
    pub extra: ExtraFields,
}

pub const LAYOUT_PAGES_MAX: usize = 400;
pub const LAYOUT_ANCHORS_MAX: usize = 9;
const LAYOUT_PAGE_INDEX_MAX: i32 = 1000;

impl CanvasLayout {
    fn encode(&self) -> Result<String, CanvasError> {
        let bad = |m: &str| Err(CanvasError::InvalidLayout(m.into()));
        if self.pages.is_empty() || self.pages.len() > LAYOUT_PAGES_MAX { return bad(&format!("页面数应在 1–{LAYOUT_PAGES_MAX} 之间")); }
        let mut seen = std::collections::HashSet::new();
        for p in &self.pages {
            if p.iter().any(|v| v.unsigned_abs() > LAYOUT_PAGE_INDEX_MAX as u32) { return bad("页面位置超出范围"); }
            if !seen.insert(*p) { return bad("页面重复"); }
        }
        if self.anchors.len() > LAYOUT_ANCHORS_MAX { return bad(&format!("定位点最多 {LAYOUT_ANCHORS_MAX} 个")); }
        for a in &self.anchors {
            if a.id.is_empty() || a.id.len() > 64 || a.name.chars().count() > CANVAS_TITLE_MAX { return bad("定位点名称或编号无效"); }
            if !(a.wx.is_finite() && a.wy.is_finite() && a.z.is_finite() && a.z > 0.0) { return bad("定位点位置无效"); }
        }
        let text = serde_json::to_string(self).map_err(|e| CanvasError::InvalidLayout(e.to_string()))?;
        if text.len() > LAYOUT_JSON_MAX { return bad("布局数据过大"); }
        Ok(text)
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
    pub generation: i64,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub writable: bool,
    /// 没有设置时为 `None`（旧画布），由界面按默认纸张显示。
    pub paper: Option<CanvasPaper>,
    /// 没有设置时为 `None`（旧画布），由界面按只有一页显示。
    pub layout: Option<CanvasLayout>,
}

pub struct CanvasStore {
    conn: Connection,
}

/// 同步出站队列中的一条记录。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    /// 设备内递增序号（不复用）。
    pub seq: i64,
    pub op_id: String,
    pub device_id: String,
    pub canvas_id: String,
    pub generation: i64,
    /// 画布级操作为空字符串。
    pub element_id: String,
    /// `add` / `update` / `delete` / `canvas.create` / `canvas.rename` / `canvas.paper` / `canvas.delete`
    pub op: String,
    pub created_at: i64,
}

/// 图片资源：按内容的 SHA-256 编号，同一张图只存一份。图片元素的 payload 只存编号和显示参数，
/// 元素操作保持很小；同步时资源按编号单独传，备份仍是这一个库文件。
const ASSET_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS canvas_asset (
  asset_id    TEXT PRIMARY KEY,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  bytes       BLOB NOT NULL,
  created_at  INTEGER NOT NULL
);
";

/// 单个图片资源的字节上限。导入端另行限制解码像素数。
pub const ASSET_MAX_BYTES: usize = 8 * 1024 * 1024;

/// 回收资源时的宽限期：这段时间内删掉的图片、刚存的资源不回收（撤销、导入还在用）。
pub const ASSET_GRACE_MS: i64 = 10 * 60 * 1000;

/// 存好的图片资源。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasAsset {
    pub asset_id: String,
    pub mime: String,
    pub size: usize,
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { Some("image/png") }
    else if bytes.starts_with(b"\xff\xd8\xff") { Some("image/jpeg") }
    else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") { Some("image/gif") }
    else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") { Some("image/webp") }
    else { None }
}

fn asset_id_of(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn valid_asset_id(id: &str) -> bool { id.len() == 64 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }

fn insert_asset(conn: &Connection, bytes: &[u8], now: i64) -> Result<CanvasAsset, CanvasError> {
    if bytes.is_empty() || bytes.len() > ASSET_MAX_BYTES {
        return Err(CanvasError::InvalidAsset(format!("大小应在 1 字节到 {} MB 之间", ASSET_MAX_BYTES / 1024 / 1024)));
    }
    let mime = image_mime(bytes).ok_or_else(|| CanvasError::InvalidAsset("只支持 PNG、JPEG、GIF、WebP".into()))?;
    let asset_id = asset_id_of(bytes);
    conn.execute(
        "INSERT OR IGNORE INTO canvas_asset (asset_id, mime, size, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![asset_id, mime, bytes.len() as i64, bytes, now],
    )?;
    Ok(CanvasAsset { asset_id, mime: mime.into(), size: bytes.len() })
}

/// v4 → v5：把内联在 payload 里的图片（data URL）搬进资源表，payload 改成引用。
fn move_inline_images(conn: &Connection, now: i64) -> Result<(), CanvasError> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let rows: Vec<(i64, Vec<u8>)> = {
        let mut stmt = conn.prepare("SELECT rowid, payload FROM canvas_element WHERE kind = 'image'")?;
        let it = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        it.collect::<Result<_, _>>()?
    };
    for (rowid, payload) in rows {
        let Ok(serde_json::Value::Object(mut meta)) = serde_json::from_slice::<serde_json::Value>(&payload) else { continue };
        let Some(src) = meta.get("src").and_then(|v| v.as_str()) else { continue };
        let Some(data) = src.strip_prefix("data:").and_then(|rest| rest.split_once(";base64,")).map(|(_, d)| d) else { continue };
        let Ok(bytes) = STANDARD.decode(data) else { continue };
        let Ok(asset) = insert_asset(conn, &bytes, now) else { continue };
        meta.remove("src");
        meta.insert("v".into(), 2.into());
        meta.insert("asset".into(), asset.asset_id.into());
        let text = serde_json::to_vec(&meta).map_err(|e| CanvasError::InvalidAsset(e.to_string()))?;
        conn.execute("UPDATE canvas_element SET payload = ?2 WHERE rowid = ?1", params![rowid, text])?;
    }
    Ok(())
}

/// 图片元素必须引用已存的资源（不再接受内联图片）。
fn check_image_ref(conn: &Connection, e: &Element) -> Result<(), CanvasError> {
    if e.kind != "image" { return Ok(()); }
    let bad = || CanvasError::InvalidElement(format!("{} 的图片应引用图片资源", e.element_id));
    if e.payload.len() > 4096 { return Err(bad()); }
    let meta: serde_json::Value = serde_json::from_slice(&e.payload).map_err(|_| bad())?;
    let id = meta.get("asset").and_then(|v| v.as_str()).filter(|id| valid_asset_id(id)).ok_or_else(bad)?;
    let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM canvas_asset WHERE asset_id = ?1)", [id], |r| r.get(0))?;
    if exists { Ok(()) } else { Err(bad()) }
}

/// 新建库：直接建成最新结构。
fn create_latest(conn: &Connection) -> Result<(), CanvasError> {
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(JOURNAL_SCHEMA)?;
    conn.execute_batch(ASSET_SCHEMA)?;
    conn.execute("INSERT OR REPLACE INTO canvas_meta (key, value) VALUES ('device_id', ?1)", [new_id()])?;
    Ok(())
}

/// 升级的一步：从 `from` 版升到 `from + 1` 版。每一步只管自己这一版的变化，按顺序执行，全部在同一个事务里。
/// 以后加字段或加表：在这里加一个分支、把 CANVAS_SCHEMA_VERSION 加一，并在 SCHEMA 里补上（新建库直接是最新结构）。
fn upgrade_from(conn: &Connection, from: i64) -> Result<(), CanvasError> {
    match from {
        // v1 → v2：画布加纸张设置，已有画布保持默认纸张。
        1 => conn.execute_batch("ALTER TABLE canvas ADD COLUMN paper TEXT;")?,
        // v2 → v3：画布加代次与格式版本；出站队列重建，旧记录补上操作编号和本库设备号。
        2 => {
            let device = new_id();
            conn.execute_batch(&format!(
                "ALTER TABLE canvas ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
                 ALTER TABLE canvas ADD COLUMN entity_schema INTEGER NOT NULL DEFAULT 1;
                 ALTER TABLE canvas_op_journal RENAME TO canvas_op_journal_v2;
                 {JOURNAL_SCHEMA}
                 INSERT INTO canvas_op_journal (seq, op_id, device_id, canvas_id, generation, element_id, op, created_at)
                   SELECT seq, 'legacy-' || '{device}' || '-' || seq, '{device}', canvas_id, 1, element_id, op, created_at FROM canvas_op_journal_v2;
                 DROP TABLE canvas_op_journal_v2;
                 INSERT OR REPLACE INTO canvas_meta (key, value) VALUES ('device_id', '{device}');"
            ))?;
        }
        // v3 → v4：画布加布局（页面与定位点），已有画布保持只有一页。
        3 => conn.execute_batch("ALTER TABLE canvas ADD COLUMN layout TEXT;")?,
        // v4 → v5：图片资源表，内联图片搬进去。
        4 => {
            conn.execute_batch(ASSET_SCHEMA)?;
            move_inline_images(conn, now_ms())?;
        }
        _ => return Err(CanvasError::UnsupportedSchema(from)),
    }
    Ok(())
}

/// 升级前把库复制一份（`<库文件>.v<旧版本>.bak`），升级出意外时可以拿它恢复。同一版本只保留最近一份。
fn backup_before_upgrade(conn: &Connection, path: &Path, version: i64) -> Result<(), CanvasError> {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(format!(".v{version}.bak"));
    let target = path.with_file_name(name);
    let _ = std::fs::remove_file(&target);
    conn.execute("VACUUM INTO ?1", [target.to_string_lossy().as_ref()])?;
    Ok(())
}

const JOURNAL_SCHEMA: &str = "
CREATE TABLE canvas_op_journal (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id       TEXT NOT NULL UNIQUE,
  device_id   TEXT NOT NULL,
  canvas_id   TEXT NOT NULL,
  generation  INTEGER NOT NULL DEFAULT 1,
  element_id  TEXT NOT NULL,
  op          TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS canvas_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
";

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS canvas (
  canvas_id     TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  paper         TEXT,
  layout        TEXT,
  generation    INTEGER NOT NULL DEFAULT 1,
  entity_schema INTEGER NOT NULL DEFAULT 1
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
        if version != 6 && !(0..=CANVAS_SCHEMA_VERSION).contains(&version) {
            return Err(CanvasError::UnsupportedSchema(version));
        }
        if version < CANVAS_SCHEMA_VERSION {
            if version > 0 { backup_before_upgrade(&conn, path, version)?; }
            conn.execute_batch("BEGIN IMMEDIATE;")?;
            let upgraded = if version == 0 { create_latest(&conn) } else { (version..CANVAS_SCHEMA_VERSION).try_for_each(|from| upgrade_from(&conn, from)) }
                .and_then(|()| conn.execute_batch(&format!("PRAGMA user_version = {CANVAS_SCHEMA_VERSION}; COMMIT;")).map_err(CanvasError::from));
            if let Err(error) = upgraded {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
        Ok(Self { conn })
    }

    /// 存一张图片，返回按内容计算的编号（同一张图重复存只保留一份）。记一条 `asset.put` 出站记录，同步时据此上传。
    pub fn put_asset(&mut self, bytes: &[u8], now: i64) -> Result<CanvasAsset, CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let asset = insert_asset(&tx, bytes, now)?;
        if tx.changes() > 0 { journal(&tx, "", &asset.asset_id, "asset.put", now)?; }
        tx.commit()?;
        Ok(asset)
    }

    /// 读取图片资源：`(mime, bytes)`；编号无效或不存在时为 `None`。
    pub fn get_asset(&self, asset_id: &str) -> Result<Option<(String, Vec<u8>)>, CanvasError> {
        if !valid_asset_id(asset_id) { return Ok(None); }
        Ok(self.conn.query_row("SELECT mime, bytes FROM canvas_asset WHERE asset_id = ?1", [asset_id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
    }

    /// 回收没有引用的图片资源，返回删掉的个数（清空回收站时调用）。
    ///
    /// 仍算引用的：未删画布里的图片元素，以及最近 [`ASSET_GRACE_MS`] 内才删的图片元素（打开着的画布还能撤销）。
    /// 最近才存、还没放上画布的资源也保留（导入进行中）。资源按内容编号，删掉后再导入同一张图会重新存。
    pub fn purge_unreferenced_assets(&mut self, now: i64) -> Result<usize, CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let since = now - ASSET_GRACE_MS;
        let removed = tx.execute(
            "DELETE FROM canvas_asset WHERE created_at < ?1 AND asset_id NOT IN (
               SELECT json_extract(CAST(e.payload AS TEXT), '$.asset') FROM canvas_element e
               JOIN canvas c ON c.canvas_id = e.canvas_id
               WHERE e.kind = 'image' AND c.deleted_at IS NULL AND (e.deleted_at IS NULL OR e.deleted_at >= ?1)
                 AND json_valid(CAST(e.payload AS TEXT)) AND json_extract(CAST(e.payload AS TEXT), '$.asset') IS NOT NULL
             )",
            [since],
        )?;
        tx.commit()?;
        Ok(removed)
    }

    /// 本库的设备号（同步时标记操作来自哪台设备）。
    pub fn device_id(&self) -> Result<String, CanvasError> {
        Ok(self.conn.query_row("SELECT value FROM canvas_meta WHERE key = 'device_id'", [], |r| r.get(0))?)
    }

    /// 换一个新的设备号。从备份恢复出的库要调用，避免与原设备共用一个号。已有队列记录保留原设备号。
    pub fn reset_device_id(&mut self) -> Result<String, CanvasError> {
        let device = new_id();
        self.conn.execute("INSERT OR REPLACE INTO canvas_meta (key, value) VALUES ('device_id', ?1)", params![device])?;
        Ok(device)
    }

    /// 库绑定的工作空间；没绑定时为 `None`。
    pub fn workspace_id(&self) -> Result<Option<String>, CanvasError> {
        Ok(self.conn.query_row("SELECT value FROM canvas_meta WHERE key = 'workspace_id'", [], |r| r.get(0)).optional()?)
    }

    /// 绑定工作空间：第一次调用时记下，以后必须一致，否则拒绝（防止把别的工作空间的画布混进来）。
    pub fn bind_workspace(&mut self, workspace_id: &str) -> Result<(), CanvasError> {
        if workspace_id.is_empty() { return Err(CanvasError::WorkspaceMismatch); }
        match self.workspace_id()? {
            Some(bound) if bound == workspace_id => Ok(()),
            Some(_) => Err(CanvasError::WorkspaceMismatch),
            None => {
                self.conn.execute("INSERT INTO canvas_meta (key, value) VALUES ('workspace_id', ?1)", params![workspace_id])?;
                Ok(())
            }
        }
    }

    /// 把库从工作空间 `from` 转给 `to`：只有当前确实绑定在 `from` 时才允许（手机未配对时画的画布，配对后并入新工作空间）。
    pub fn rebind_workspace(&mut self, from: &str, to: &str) -> Result<(), CanvasError> {
        if to.is_empty() || from.is_empty() || from == to { return Err(CanvasError::WorkspaceMismatch); }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE canvas_meta SET value = ?1 WHERE key = 'workspace_id' AND value = ?2",
            params![to, from],
        )?;
        if changed == 0 { return Err(CanvasError::WorkspaceMismatch); }
        // 与改绑同时提交，即使搬库后应用中断，重开仍能定位原工作空间的本机草稿。
        tx.execute("INSERT OR REPLACE INTO canvas_meta (key, value) VALUES ('previous_workspace_id', ?1)", [from])?;
        tx.commit()?;
        Ok(())
    }

    pub fn previous_workspace_id(&self) -> Result<Option<String>, CanvasError> {
        Ok(self.conn.query_row("SELECT value FROM canvas_meta WHERE key = 'previous_workspace_id'", [], |r| r.get(0)).optional()?)
    }

    /// 从已验证的备份副本读取恢复水位。恢复换号后旧水位自动失效。
    pub fn journal_checkpoint(&self) -> Result<JournalCheckpoint, CanvasError> {
        Ok(self.conn.query_row(
            "SELECT value, COALESCE((SELECT seq FROM sqlite_sequence WHERE name='canvas_op_journal'),0)
             FROM canvas_meta WHERE key='device_id'", [],
            |row| Ok(JournalCheckpoint { device_id: row.get(0)?, seq: row.get(1)? }))?)
    }

    /// 调用方须列出所有仍在同步的设备（含离线设备），未知确认值传 None。
    /// 每次最多处理 512 条连续旧日志，保留元素身份，防止旧 add 重放复活。
    pub fn compact_journal(&mut self, baseline: &JournalCheckpoint, devices: &[Option<JournalCheckpoint>], undo_before: i64, now: i64) -> Result<usize, CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (device, last): (String, i64) = tx.query_row(
            "SELECT value, COALESCE((SELECT seq FROM sqlite_sequence WHERE name='canvas_op_journal'),0)
             FROM canvas_meta WHERE key='device_id'", [], |r| Ok((r.get(0)?,r.get(1)?)))?;
        if devices.is_empty() || baseline.device_id != device || baseline.seq > last { return Ok(0); }
        let mut through = baseline.seq;
        for ack in devices {
            let Some(ack) = ack else { return Ok(0) };
            if ack.device_id != device || ack.seq > last { return Ok(0); }
            through = through.min(ack.seq);
        }
        let cutoff = undo_before.min(now.saturating_sub(ASSET_GRACE_MS));
        let floor = journal_floor(&tx)?;
        let mut end = floor;
        {
            let mut stmt = tx.prepare("SELECT seq, created_at FROM canvas_op_journal WHERE seq>?1 AND seq<=?2 ORDER BY seq LIMIT 512")?;
            let mut rows = stmt.query(params![floor, through])?;
            while let Some(row) = rows.next()? {
                if row.get::<_,i64>(1)? >= cutoff { break; }
                end = row.get(0)?;
            }
        }
        if end == floor { return Ok(0); }
        tx.execute("UPDATE canvas_element SET payload=X'' WHERE deleted_at < ?2 AND (canvas_id,element_id) IN
            (SELECT canvas_id,element_id FROM canvas_op_journal WHERE seq<=?1 AND op='delete')", params![end, cutoff])?;
        let removed = tx.execute("DELETE FROM canvas_op_journal WHERE seq<=?1", [end])?;
        tx.execute("INSERT OR REPLACE INTO canvas_meta VALUES('journal_floor',?1)", [end.to_string()])?;
        tx.commit()?;
        Ok(removed)
    }

    /// 出站队列中 `after_seq` 之后的记录，按序号从小到大，最多 `limit` 条（供同步引擎读取）。
    pub fn journal_after(&self, after_seq: i64, limit: usize) -> Result<Vec<JournalEntry>, CanvasError> {
        let tx = self.conn.unchecked_transaction()?;
        if after_seq < journal_floor(&tx)? { return Err(CanvasError::BaselineRequired); }
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = tx.prepare(
            "SELECT seq, op_id, device_id, canvas_id, generation, element_id, op, created_at
             FROM canvas_op_journal WHERE seq > ?1 ORDER BY seq LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![after_seq, limit], |r| {
            Ok(JournalEntry {
                seq: r.get(0)?,
                op_id: r.get(1)?,
                device_id: r.get(2)?,
                canvas_id: r.get(3)?,
                generation: r.get(4)?,
                element_id: r.get(5)?,
                op: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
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
        self.create_organized(canvas_id, title, paper, None, now, quota)
    }

    pub fn create_organized(&mut self, canvas_id: &str, title: &str, paper: Option<&CanvasPaper>,
                            organization: Option<&Organization>, now: i64, quota: &dyn CanvasQuota) -> Result<(), CanvasError> {
        let layout = organization.map(Organization::initial).transpose()?;
        let paper = CanvasPaper::encode(paper)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(limit) = quota.writable_limit() {
            if writable_ids(&tx, limit)?.len() >= limit {
                return Err(CanvasError::QuotaExceeded { limit });
            }
        }
        tx.execute(
            "INSERT INTO canvas (canvas_id, title, created_at, updated_at, paper, layout) VALUES (?1, ?2, ?3, ?3, ?4, ?5)",
            params![canvas_id, title, now, paper, layout],
        )?;
        separate_canvas_layout(&tx, canvas_id, layout.as_deref())?;
        // 有自选名单时，新画布占用一个名额加入名单。
        let has_list: bool = tx.query_row("SELECT EXISTS (SELECT 1 FROM canvas_writable)", [], |r| r.get(0))?;
        if has_list {
            tx.execute("INSERT OR IGNORE INTO canvas_writable (canvas_id) VALUES (?1)", params![canvas_id])?;
        }
        journal(&tx, canvas_id, "", "canvas.create", now)?;
        tx.commit()?;
        Ok(())
    }

    /// 列出未删除的画布，最近编辑的在前，并标出是否可写。
    pub fn list_canvases(&self, quota: &dyn CanvasQuota) -> Result<Vec<CanvasInfo>, CanvasError> {
        let writable = match quota.writable_limit() {
            Some(limit) => Some(writable_ids(&self.conn, limit)?),
            None => None,
        };
        let query = if folders::enabled(&self.conn)? {
            "SELECT canvas_id,title,created_at,updated_at,paper,layout,generation,organization
             FROM canvas LEFT JOIN canvas_classification USING(canvas_id)
             WHERE deleted_at IS NULL ORDER BY updated_at DESC,canvas_id"
        } else {
            "SELECT canvas_id,title,created_at,updated_at,paper,layout,generation,NULL
             FROM canvas WHERE deleted_at IS NULL ORDER BY updated_at DESC,canvas_id"
        };
        let mut stmt = self.conn.prepare(query)?;
        let rows = stmt.query_map([], |r| {
            let paper: Option<String> = r.get(4)?;
            // 读不懂的纸张设置（例如以后的新字段）按默认纸张显示，不影响打开画布。
            let paper = paper.and_then(|text| serde_json::from_str(&text).ok());
            let layout: Option<String> = r.get(5)?;
            let mut layout = layout.and_then(|text| serde_json::from_str(&text).ok());
            if let Some(text) = r.get::<_, Option<String>>(7)? {
                let org = serde_json::from_str(&text).map_err(|error|
                    rusqlite::Error::FromSqlConversionFailure(7,rusqlite::types::Type::Text,Box::new(error)))?;
                layout.get_or_insert_with(library::blank).extra.insert("organization".into(),org);
            }
            Ok(CanvasInfo { canvas_id: r.get(0)?, title: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)?, writable: true, paper, layout, generation: r.get(6)? })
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
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE canvas SET title = ?2 WHERE canvas_id = ?1 AND deleted_at IS NULL",
            params![canvas_id, title],
        )?;
        if changed == 0 { return Err(CanvasError::CanvasNotFound); }
        journal(&tx, canvas_id, "", "canvas.rename", now_ms())?;
        tx.commit()?;
        Ok(title.to_owned())
    }

    /// 更换纸张。和改名一样不算编辑：不改更新时间，只读画布也可以换。
    pub fn set_paper(&mut self, canvas_id: &str, paper: &CanvasPaper) -> Result<CanvasPaper, CanvasError> {
        let text = CanvasPaper::encode(Some(paper))?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE canvas SET paper = ?2 WHERE canvas_id = ?1 AND deleted_at IS NULL",
            params![canvas_id, text],
        )?;
        if changed == 0 { return Err(CanvasError::CanvasNotFound); }
        journal(&tx, canvas_id, "", "canvas.paper", now_ms())?;
        tx.commit()?;
        Ok(text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_else(|| paper.clone()))
    }

    /// 保存布局（页面与定位点）。加页、删页、改定位点属于对画布的编辑，只读画布拒绝。
    pub fn set_layout(&mut self, canvas_id: &str, layout: &CanvasLayout, now: i64, quota: &dyn CanvasQuota) -> Result<CanvasLayout, CanvasError> {
        self.commit_batch(canvas_id, &[], Some(layout), now, quota)?.1.ok_or(CanvasError::CanvasNotFound)
    }

    /// 删除画布，释放可写名额；顺带回收不再有引用的图片资源（见 [`Self::purge_unreferenced_assets`]）。
    pub fn delete_canvas(&mut self, canvas_id: &str, now: i64) -> Result<(), CanvasError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute("UPDATE canvas SET deleted_at = ?2 WHERE canvas_id = ?1 AND deleted_at IS NULL", params![canvas_id, now])?;
        if changed == 0 { return Err(CanvasError::CanvasNotFound); }
        tx.execute("DELETE FROM canvas_writable WHERE canvas_id = ?1", params![canvas_id])?;
        journal(&tx, canvas_id, "", "canvas.delete", now)?;
        tx.commit()?;
        // 回收失败不影响删除结果（画布已经删掉），下次删除或清空回收站时再回收。
        let _ = self.purge_unreferenced_assets(now);
        Ok(())
    }

    /// 在一个事务里应用一批元素操作。画布只读时整批拒绝，不写入任何内容。
    pub fn apply_ops(&mut self, canvas_id: &str, ops: &[ElementOp], now: i64, quota: &dyn CanvasQuota) -> Result<ApplyReport, CanvasError> {
        self.save_batch(canvas_id, ops, None, now, quota)
    }

    /// 自动补页与元素共享一次权限检查和提交。任一步失败都回滚空间索引与操作日志。
    pub fn save_batch(&mut self, canvas_id: &str, ops: &[ElementOp], layout: Option<&CanvasLayout>, now: i64, quota: &dyn CanvasQuota) -> Result<ApplyReport, CanvasError> {
        self.commit_batch(canvas_id, ops, layout, now, quota).map(|(report, _)| report)
    }

    fn commit_batch(&mut self, canvas_id: &str, ops: &[ElementOp], layout: Option<&CanvasLayout>, now: i64, quota: &dyn CanvasQuota) -> Result<(ApplyReport, Option<CanvasLayout>), CanvasError> {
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
                journal(&tx, canvas_id, element_id, name, now)?;
            } else {
                report.ignored += 1;
            }
        }
        let saved = layout.map(|value| library::editor_layout(&tx, canvas_id, value)).transpose()?;
        let layout_changed = if let Some(layout) = &saved {
            let mut geometry = layout.clone();
            if folders::enabled(&tx)? { geometry.extra.remove("organization"); }
            let text = geometry.encode()?;
            let changed = tx.execute(
                "UPDATE canvas SET layout = ?2 WHERE canvas_id = ?1 AND layout IS NOT ?2",
                params![canvas_id, text],
            )?;
            if changed != 0 { journal(&tx, canvas_id, "", "canvas.layout", now)?; }
            changed != 0
        } else { false };
        if report.applied > 0 || layout_changed {
            tx.execute("UPDATE canvas SET updated_at = MAX(updated_at, ?2) WHERE canvas_id = ?1", params![canvas_id, now])?;
        }
        tx.commit()?;
        Ok((report, saved))
    }

    /// 取与视口相交、未删除的元素，按层级从下到上排列。
    pub fn query_viewport(&self, canvas_id: &str, view: Bounds) -> Result<Vec<Element>, CanvasError> {
        const INTERSECTS: &str = "r.min_x <= ?2 AND r.max_x >= ?1 AND r.min_y <= ?4 AND r.max_y >= ?3";
        // SQLite 默认会逐个元素按 rowid 查 R*Tree。小画布沿用此顺序，避免扫到大量同坐标的其他画布。
        // 大画布只在独占索引或空间候选较少时先查 R*Tree。探测只读索引，限额不作用于实际结果。
        const PROBE_LIMIT: i64 = 2048;
        let spatial_first: bool = self.conn.prepare_cached(&format!(
            "SELECT CASE
               WHEN NOT EXISTS (SELECT 1 FROM canvas_element WHERE canvas_id = ?5 LIMIT 1 OFFSET ?6) THEN 0
               WHEN NOT EXISTS (SELECT 1 FROM canvas_element WHERE canvas_id < ?5)
                AND NOT EXISTS (SELECT 1 FROM canvas_element WHERE canvas_id > ?5) THEN 1
               ELSE NOT EXISTS (SELECT 1 FROM canvas_element_rtree r WHERE {INTERSECTS} LIMIT 1 OFFSET ?6)
             END"
        ))?.query_row(params![view.min_x, view.max_x, view.min_y, view.max_y, canvas_id, PROBE_LIMIT], |r| r.get(0))?;
        // CROSS JOIN 固定外层循环，两个方向共用相交判定、过滤和排序。
        let sources = if spatial_first {
            "canvas_element_rtree r CROSS JOIN canvas_element e"
        } else {
            "canvas_element e CROSS JOIN canvas_element_rtree r"
        };
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT e.element_id, e.kind, e.z, e.min_x, e.min_y, e.max_x, e.max_y, e.payload, e.version
             FROM {sources} ON e.rowid = r.id
             WHERE {INTERSECTS} AND e.canvas_id = ?5 AND e.deleted_at IS NULL
             ORDER BY e.z, e.element_id",
        ))?;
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

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// 记一条出站队列：带新操作编号、本库设备号和画布当前代次。
fn journal(conn: &Connection, canvas_id: &str, element_id: &str, op: &str, now: i64) -> Result<(), CanvasError> {
    conn.execute(
        "INSERT INTO canvas_op_journal (op_id, device_id, canvas_id, generation, element_id, op, created_at)
         VALUES (?1, (SELECT value FROM canvas_meta WHERE key = 'device_id'),
                 ?2, COALESCE((SELECT generation FROM canvas WHERE canvas_id = ?2), 1), ?3, ?4, ?5)",
        params![new_id(), canvas_id, element_id, op, now],
    )?;
    Ok(())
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
    check_image_ref(conn, e)?;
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
    check_image_ref(conn, e)?;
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
