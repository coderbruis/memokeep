//! 把画布库（`canvas.sqlite3`）放进工作空间备份：备份扩展命名空间 `canvas`。
//!
//! - 备份时用 `VACUUM INTO` 拷一份一致的快照，作为一个附件放进同一个备份文件。没有画布和目录时不加这部分，
//!   备份保持版本 1，旧版也能打开。
//! - 画布在单独的库里，不能和主库同一个事务提交。所以恢复分两步：[`BackupExtension::restore`] 只把备份里的
//!   画布写成临时文件并检查能打开（主库事务失败时由宿主调用 [`CanvasBackup::discard`] 删掉）；主库提交成功后，
//!   宿主在关闭画布连接的情况下调用 [`CanvasBackup::finish`]，把临时文件原子地换成正式文件。
//! - 备份里没有画布（旧备份）时保留当前画布；撤销恢复的检查点里记录「当时没有画布」，撤销时会清空画布。
//! - 判断「能否撤销」要比对画布内容：快照按画布的修改标记缓存，画布没变就不重新拷贝。
//!
//! 这是唯一会打开第二个数据库的备份扩展：只读主库之外的 `canvas.sqlite3`，不碰主库事务。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::backup::{Attachment, BackupError, BackupExtension, CaptureKind, ExtensionSnapshot, ExtensionSummary};
use crate::canvas::CanvasStore;
use crate::Fields;

pub const NAMESPACE: &str = "canvas";
const ATTACHMENT_ID: &str = "canvas.sqlite3";
const MIME: &str = "application/vnd.sqlite3";
/// 与备份附件的单个上限一致。
const MAX_SNAPSHOT: usize = 128 * 1024 * 1024;

enum Staged {
    /// 备份里的画布，已写成临时文件并检查过。
    File(PathBuf),
    /// 恢复成「没有画布」（撤销到当初没有画布的状态）。
    Empty,
}

pub struct CanvasBackup {
    path: PathBuf,
    staged: Mutex<Option<Staged>>,
    /// （修改标记，快照字节）
    cache: Mutex<Option<(String, Vec<u8>)>>,
}

fn failure(message: impl Into<String>) -> BackupError {
    BackupError::Extension(message.into())
}

fn sql(error: rusqlite::Error) -> BackupError {
    failure(format!("画布数据库读取失败：{error}"))
}

fn remove_quietly(path: &Path) {
    let _ = fs::remove_file(path);
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn remove_with_sidecars(path: &Path) {
    remove_quietly(path);
    remove_quietly(&sidecar(path, "-wal"));
    remove_quietly(&sidecar(path, "-shm"));
}

impl CanvasBackup {
    /// `path`：工作空间里的 `canvas.sqlite3`。
    pub fn new(path: PathBuf) -> Self {
        Self { path, staged: Mutex::new(None), cache: Mutex::new(None) }
    }

    fn temp_path(&self, tag: &str) -> PathBuf {
        sidecar(&self.path, &format!(".{tag}-{}", uuid::Uuid::new_v4()))
    }

    /// v6 的目录升级不产生笔画流水，独立归类与目录也参与快照缓存校验。
    fn marker(conn: &Connection, version: i64) -> Result<String, BackupError> {
        let text: String = conn
            .query_row(
                "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'canvas_op_journal'), 0)
                   || '|' || COALESCE((SELECT group_concat(canvas_id || ':' || title || ':' || updated_at || ':' || IFNULL(deleted_at, '') || ':' || IFNULL(paper, ''), ',')
                                        FROM (SELECT * FROM canvas ORDER BY canvas_id)), '')
                   || '|' || COALESCE((SELECT group_concat(canvas_id, ',') FROM (SELECT canvas_id FROM canvas_writable ORDER BY canvas_id)), '')",
                [],
                |row| row.get(0),
            )
            .map_err(sql)?;
        // Older, unopened canvas databases may not yet have canvas_meta.
        let floor = if conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='canvas_meta')", [], |r| r.get::<_,bool>(0)).map_err(sql)? {
            super::canvas::journal_floor(conn).map_err(|err| failure(err.to_string()))?
        } else { 0 };
        let mut digest = Sha256::new();
        digest.update(format!("{text}|{floor}|{version}"));
        if version == 6 {
            for query in [
                "SELECT json_array(id,parent,name,color,revision) FROM canvas_folders ORDER BY id",
                "SELECT json_array(canvas_id,folder_id,favorite,extensions,revision) FROM canvas_organization ORDER BY canvas_id",
                "SELECT json_array(canvas_id,position,tag) FROM canvas_tags ORDER BY canvas_id,position",
            ] {
                let mut stmt = conn.prepare(query).map_err(sql)?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(sql)?;
                digest.update([0]);
                for row in rows {
                    digest.update(row.map_err(sql)?.as_bytes());
                }
            }
        }
        Ok(format!("{:x}", digest.finalize()))
    }

    /// 仅有空目录或颜色也必须进入备份。
    fn snapshot(&self) -> Result<Option<Vec<u8>>, BackupError> {
        if !self.path.is_file() {
            return Ok(None);
        }
        let conn = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(sql)?;
        let has_table: bool = conn
            .query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'canvas')", [], |r| r.get(0))
            .map_err(sql)?;
        let metadata = conn.unchecked_transaction().map_err(sql)?;
        let version: i64 = metadata.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(sql)?;
        if !has_table || (!metadata.query_row("SELECT EXISTS (SELECT 1 FROM canvas)", [], |r| r.get::<_, bool>(0)).map_err(sql)?
            && (version != 6 || !metadata.query_row("SELECT EXISTS (SELECT 1 FROM canvas_folders)", [], |r| r.get::<_, bool>(0)).map_err(sql)?)) {
            return Ok(None);
        }
        let marker = Self::marker(&metadata, version)?;
        metadata.commit().map_err(sql)?;
        let mut cache = self.cache.lock().map_err(|_| failure("画布备份状态已损坏"))?;
        if let Some((cached, bytes)) = cache.as_ref() {
            if *cached == marker {
                return Ok(Some(bytes.clone()));
            }
        }
        let temp = self.temp_path("backup");
        let result = (|| {
            conn.execute("VACUUM INTO ?1", [temp.to_string_lossy().as_ref()]).map_err(sql)?;
            let bytes = fs::read(&temp)?;
            if bytes.len() > MAX_SNAPSHOT {
                return Err(failure("画布超过 128 MB，暂时无法放进备份"));
            }
            Ok(bytes)
        })();
        remove_with_sidecars(&temp);
        let bytes = result?;
        *cache = Some((marker, bytes.clone()));
        Ok(Some(bytes))
    }

    /// 把备份里的画布写成临时文件，确认能按当前版本打开，返回（临时文件，画布数）。
    fn check(&self, bytes: &[u8]) -> Result<(PathBuf, usize), BackupError> {
        if !bytes.starts_with(b"SQLite format 3\0") {
            return Err(failure("备份里的画布数据已损坏"));
        }
        let temp = self.temp_path("restore");
        let result = (|| {
            fs::write(&temp, bytes)?;
            // 打开时会按需升级旧版本的画布库；比本机新的版本会被拒绝。
            let mut store = CanvasStore::open(&temp).map_err(|error| failure(format!("备份里的画布无法打开：{error}")))?;
            // 恢复出的库换新设备号：备份可能来自另一台设备，两台设备不能共用一个号（同步靠它区分操作来源）。
            store.reset_device_id().map_err(|error| failure(format!("备份里的画布无法打开：{error}")))?;
            drop(store);
            let conn = Connection::open(&temp).map_err(sql)?;
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(sql)?;
            if version == 6 {
                Self::marker(&conn, version)?;
                let valid: bool = conn.query_row(
                    "SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)
                        AND (SELECT count(*) FROM canvas_folders)=(SELECT count(*) FROM canvas_paths)",
                    [], |r| r.get(0),
                ).map_err(sql)?;
                if !valid { return Err(failure("备份中的画布目录关系不完整")); }
            }
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM canvas WHERE deleted_at IS NULL", [], |r| r.get(0)).map_err(sql)?;
            Ok(usize::try_from(count).unwrap_or(0))
        })();
        match result {
            Ok(count) => Ok((temp, count)),
            Err(error) => {
                remove_with_sidecars(&temp);
                Err(error)
            }
        }
    }

    fn take_staged(&self) -> Option<Staged> {
        self.staged.lock().ok().and_then(|mut staged| staged.take())
    }

    /// 主库恢复（或撤销恢复）已提交：换上备份里的画布。调用方须先关闭画布库连接，并在此期间不让写入。
    pub fn finish(&self) -> Result<(), BackupError> {
        let staged = self.take_staged();
        if let Ok(mut cache) = self.cache.lock() {
            *cache = None;
        }
        match staged {
            None => Ok(()),
            Some(Staged::Empty) => {
                remove_with_sidecars(&self.path);
                Ok(())
            }
            Some(Staged::File(temp)) => {
                // 旧库的 WAL 不能留给新文件，否则会把旧内容回放进去。
                remove_quietly(&sidecar(&self.path, "-wal"));
                remove_quietly(&sidecar(&self.path, "-shm"));
                let result = fs::rename(&temp, &self.path).map_err(BackupError::from);
                if result.is_err() {
                    remove_with_sidecars(&temp);
                }
                result
            }
        }
    }

    /// 主库恢复失败：丢弃准备好的画布。
    pub fn discard(&self) {
        if let Some(Staged::File(temp)) = self.take_staged() {
            remove_with_sidecars(&temp);
        }
    }

    fn stage(&self, staged: Staged) -> Result<(), BackupError> {
        let mut slot = self.staged.lock().map_err(|_| failure("画布备份状态已损坏"))?;
        if let Some(Staged::File(old)) = slot.replace(staged) {
            remove_with_sidecars(&old);
        }
        Ok(())
    }
}

impl BackupExtension for CanvasBackup {
    fn namespace(&self) -> &'static str {
        NAMESPACE
    }

    fn capture(&self, _db: &Connection, _data: &Fields, kind: CaptureKind) -> Result<ExtensionSnapshot, BackupError> {
        // 恢复已准备、尚未换上时（恢复事务内部记录撤销状态），以准备好的内容为准。
        if let Ok(staged) = self.staged.lock() {
            match staged.as_ref() {
                Some(Staged::Empty) => return Ok(ExtensionSnapshot { metadata: json!({ "version": 1, "empty": true }), attachments: Vec::new() }),
                Some(Staged::File(temp)) => {
                    return Ok(ExtensionSnapshot {
                        metadata: json!({ "version": 1 }),
                        attachments: vec![Attachment { id: ATTACHMENT_ID.into(), mime_type: MIME.into(), bytes: fs::read(temp)? }],
                    })
                }
                None => {}
            }
        }
        Ok(match self.snapshot()? {
            Some(bytes) => ExtensionSnapshot {
                metadata: json!({ "version": 1 }),
                attachments: vec![Attachment { id: ATTACHMENT_ID.into(), mime_type: MIME.into(), bytes }],
            },
            // 导出：没有画布就不写这一部分（见 backup::capture_backup），备份保持旧格式。
            None if matches!(kind, CaptureKind::Portable) => ExtensionSnapshot { metadata: Value::Null, attachments: Vec::new() },
            // 检查点：记下「当时没有画布」，撤销恢复时据此清空。
            None => ExtensionSnapshot { metadata: json!({ "version": 1, "empty": true }), attachments: Vec::new() },
        })
    }

    fn prepare(&self, _db: &Connection, _data: &Fields, snapshot: Option<&ExtensionSnapshot>) -> Result<ExtensionSummary, BackupError> {
        let mut summary = ExtensionSummary { label: "画布".into(), ..Default::default() };
        match snapshot.and_then(|s| s.attachments.iter().find(|a| a.id == ATTACHMENT_ID)) {
            Some(attachment) => {
                let (temp, count) = self.check(&attachment.bytes)?;
                remove_with_sidecars(&temp);
                summary.attachments = 1;
                summary.warnings.push(format!("恢复后将使用备份中的 {count} 张画布及目录。当前画布和目录只能通过撤销本次恢复取回。"));
            }
            None if snapshot.is_some_and(|s| s.metadata.get("empty").and_then(Value::as_bool) == Some(true)) => {
                summary.warnings.push("恢复后将没有画布；当前画布只能通过撤销本次恢复取回。".into());
            }
            None => {
                if self.snapshot()?.is_some() {
                    summary.warnings.push("这份备份不包含画布，当前画布保持不变。".into());
                }
            }
        }
        Ok(summary)
    }

    fn restore(&self, _db: &Connection, _before: &Fields, _after: &Fields, snapshot: Option<&ExtensionSnapshot>) -> Result<(), BackupError> {
        let Some(snapshot) = snapshot else {
            // 旧备份没有画布：保留当前画布。
            return Ok(());
        };
        if let Some(attachment) = snapshot.attachments.iter().find(|a| a.id == ATTACHMENT_ID) {
            let (temp, _) = self.check(&attachment.bytes)?;
            self.stage(Staged::File(temp))
        } else if snapshot.metadata.get("empty").and_then(Value::as_bool) == Some(true) {
            self.stage(Staged::Empty)
        } else {
            Err(failure("备份里的画布数据不完整"))
        }
    }
}
