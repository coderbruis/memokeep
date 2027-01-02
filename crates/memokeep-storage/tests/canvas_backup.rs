use std::{error::Error, fs, path::{Path, PathBuf}};

use memokeep_storage::{
    backup::{self, BackupExtension},
    canvas::{Bounds, CanvasStore, Element, ElementOp, FreeQuota},
    canvas_backup::CanvasBackup,
    initialize, write, Fields,
};
use serde_json::{json, Value};

type R<T = ()> = Result<T, Box<dyn Error>>;

fn workspace(root: &Path, name: &str) -> R<(PathBuf, PathBuf)> {
    let directory = root.join(name);
    fs::create_dir(&directory)?;
    let database = directory.join("workspace.sqlite3");
    initialize(&database)?;
    let data: Fields = serde_json::from_value(json!({"version":2,"documents":[{"id":name}],"cards":[],"settings":{"knowledgeStoragePath":""}}))?;
    write(&database, "desktop", 0, &data)?;
    Ok((database, directory.join("canvas.sqlite3")))
}

fn add_canvas(path: &Path, id: &str, strokes: usize) -> R {
    let mut store = CanvasStore::open(path)?;
    store.create_canvas(id, id, 1, &FreeQuota)?;
    let ops = (0..strokes)
        .map(|i| ElementOp::Add {
            element: Element {
                element_id: format!("{id}-{i}"),
                kind: "stroke".into(),
                z: format!("a{i}"),
                bounds: Bounds { min_x: 0.0, min_y: 0.0, max_x: 1.0, max_y: 1.0 },
                payload: vec![1, 2, 3],
                version: "1".into(),
            },
        })
        .collect::<Vec<_>>();
    store.apply_ops(id, &ops, 2, &FreeQuota)?;
    Ok(())
}

fn titles(path: &Path) -> R<Vec<String>> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    Ok(CanvasStore::open(path)?.list_canvases(&FreeQuota)?.into_iter().map(|c| c.title).collect())
}

fn query_count(path: &Path, id: &str) -> R<usize> {
    let view = Bounds { min_x: -10.0, min_y: -10.0, max_x: 10.0, max_y: 10.0 };
    Ok(CanvasStore::open(path)?.query_viewport(id, view)?.len())
}

#[test]
fn canvas_roundtrip_replaces_and_undo_restores() -> R {
    let root = tempfile::tempdir()?;
    let (source, source_canvas) = workspace(root.path(), "source")?;
    let (target, target_canvas) = workspace(root.path(), "target")?;
    add_canvas(&source_canvas, "备份里的", 3)?;
    add_canvas(&target_canvas, "本机的", 1)?;

    let file = root.path().join("backup.json");
    let source_ext = CanvasBackup::new(source_canvas.clone());
    backup::export_with_extensions(&source, &file, &[&source_ext as &dyn BackupExtension])?;
    let portable: Value = serde_json::from_slice(&fs::read(&file)?)?;
    assert_eq!(portable["backup"]["version"], 2);
    assert_eq!(portable["backup"]["extensions"]["canvas"]["attachments"][0]["id"], "canvas.sqlite3");

    let ext = CanvasBackup::new(target_canvas.clone());
    let extensions: &[&dyn BackupExtension] = &[&ext];
    let preview = backup::preview_with_extensions(&target, &file, extensions)?;
    assert!(preview.warnings.iter().any(|w| w.contains("备份中的 1 张")), "{:?}", preview.warnings);

    // 主库失败：画布不变，准备好的临时文件被丢弃。
    assert!(backup::apply_preview_with_extensions_and_commit(&target, &preview.token, extensions, |_, _, _| Err("失败".into())).is_err());
    ext.discard();
    assert_eq!(titles(&target_canvas)?, ["本机的"]);

    let preview = backup::preview_with_extensions(&target, &file, extensions)?;
    backup::apply_preview_with_extensions(&target, &preview.token, extensions)?;
    assert_eq!(titles(&target_canvas)?, ["本机的"], "主库提交后、换文件前画布还没变");
    ext.finish()?;
    backup::refresh_extension_undo(&target, extensions)?;
    assert_eq!(titles(&target_canvas)?, ["备份里的"]);
    assert_eq!(query_count(&target_canvas, "备份里的")?, 3);

    assert!(backup::can_undo_with_extensions(&target, extensions)?);
    backup::undo_with_extensions(&target, extensions)?;
    ext.finish()?;
    assert_eq!(titles(&target_canvas)?, ["本机的"]);
    let leftovers = fs::read_dir(target_canvas.parent().ok_or("dir")?)?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains(".restore-") || e.file_name().to_string_lossy().contains(".backup-"))
        .count();
    assert_eq!(leftovers, 0);
    Ok(())
}

#[test]
fn canvas_edit_after_restore_blocks_undo() -> R {
    let root = tempfile::tempdir()?;
    let (source, source_canvas) = workspace(root.path(), "source")?;
    let (target, target_canvas) = workspace(root.path(), "target")?;
    add_canvas(&source_canvas, "a", 1)?;
    let file = root.path().join("backup.json");
    backup::export_with_extensions(&source, &file, &[&CanvasBackup::new(source_canvas) as &dyn BackupExtension])?;
    let ext = CanvasBackup::new(target_canvas.clone());
    let extensions: &[&dyn BackupExtension] = &[&ext];
    let preview = backup::preview_with_extensions(&target, &file, extensions)?;
    assert!(preview.warnings.iter().any(|w| w.contains("备份中的 1 张")));
    backup::apply_preview_with_extensions(&target, &preview.token, extensions)?;
    ext.finish()?;
    backup::refresh_extension_undo(&target, extensions)?;
    assert!(backup::can_undo_with_extensions(&target, extensions)?);
    CanvasStore::open(&target_canvas)?.rename_canvas("a", "改过")?;
    assert!(!backup::can_undo_with_extensions(&target, extensions)?);
    Ok(())
}

#[test]
fn no_canvas_keeps_old_format_and_old_backup_keeps_current_canvas() -> R {
    let root = tempfile::tempdir()?;
    let (source, source_canvas) = workspace(root.path(), "source")?;
    let (target, target_canvas) = workspace(root.path(), "target")?;
    add_canvas(&target_canvas, "留着", 1)?;
    let file = root.path().join("backup.json");
    backup::export_with_extensions(&source, &file, &[&CanvasBackup::new(source_canvas) as &dyn BackupExtension])?;
    let portable: Value = serde_json::from_slice(&fs::read(&file)?)?;
    assert_eq!(portable["backup"]["version"], 1, "没有画布时备份保持旧格式");

    let ext = CanvasBackup::new(target_canvas.clone());
    let extensions: &[&dyn BackupExtension] = &[&ext];
    let preview = backup::preview_with_extensions(&target, &file, extensions)?;
    assert!(preview.warnings.iter().any(|w| w.contains("不包含画布")));
    backup::apply_preview_with_extensions(&target, &preview.token, extensions)?;
    ext.finish()?;
    assert_eq!(titles(&target_canvas)?, ["留着"]);
    Ok(())
}

#[test]
fn corrupt_canvas_attachment_is_rejected_at_preview() -> R {
    let root = tempfile::tempdir()?;
    let (source, source_canvas) = workspace(root.path(), "source")?;
    let (target, target_canvas) = workspace(root.path(), "target")?;
    add_canvas(&source_canvas, "a", 1)?;
    let file = root.path().join("backup.json");
    backup::export_with_extensions(&source, &file, &[&CanvasBackup::new(source_canvas) as &dyn BackupExtension])?;
    let mut portable: Value = serde_json::from_slice(&fs::read(&file)?)?;
    let bad = b"not a database at all";
    let att = &mut portable["backup"]["extensions"]["canvas"]["attachments"][0];
    att["data"] = json!(base64_encode(bad));
    att["size"] = json!(bad.len());
    att["sha256"] = json!(sha256_hex(bad));
    fs::write(&file, serde_json::to_vec(&portable)?)?;
    let ext = CanvasBackup::new(target_canvas.clone());
    assert!(backup::preview_with_extensions(&target, &file, &[&ext as &dyn BackupExtension]).is_err());
    assert!(!target_canvas.exists());
    Ok(())
}

fn base64_encode(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    format!("{:x}", sha2::Sha256::digest(bytes))
}

#[test]
fn compaction_invalidates_cached_snapshot_and_restore_keeps_the_floor() -> R {
    use memokeep_storage::canvas::{CanvasError, ASSET_GRACE_MS};
    let root = tempfile::tempdir()?;
    let (source, source_canvas) = workspace(root.path(), "source")?;
    let (target, target_canvas) = workspace(root.path(), "target")?;
    add_canvas(&source_canvas, "c", 2)?;
    let ext = CanvasBackup::new(source_canvas.clone());
    let file = root.path().join("before.json");
    backup::export_with_extensions(&source, &file, &[&ext])?;
    let mut store = CanvasStore::open(&source_canvas)?;
    let base = store.journal_checkpoint()?;
    assert_eq!(store.compact_journal(&base, &[Some(base.clone())], 10, ASSET_GRACE_MS + 11)?, 3);
    let after = root.path().join("after.json");
    backup::export_with_extensions(&source, &after, &[&ext])?;
    let restore = CanvasBackup::new(target_canvas.clone());
    let preview = backup::preview_with_extensions(&target, &after, &[&restore])?;
    backup::apply_preview_with_extensions(&target, &preview.token, &[&restore])?;
    restore.finish()?;
    assert_eq!(query_count(&target_canvas, "c")?, 2);
    let mut restored = CanvasStore::open(&target_canvas)?;
    assert_ne!(restored.device_id()?, base.device_id);
    assert!(matches!(restored.journal_after(0, 10), Err(CanvasError::BaselineRequired)));
    restored.rename_canvas("c", "after")?;
    assert_eq!(restored.journal_after(base.seq, 10)?[0].seq, base.seq + 1);
    Ok(())
}

#[test]
fn folder_upgrade_invalidates_cached_snapshot_and_empty_folders_restore_without_boards() -> R {
    use memokeep_storage::canvas::Folder;
    for with_board in [false, true] {
        let root = tempfile::tempdir()?;
        let (source, source_canvas) = workspace(root.path(), "source")?;
        let (target, target_canvas) = workspace(root.path(), "target")?;
        if with_board { add_canvas(&source_canvas, "笔记", 1)?; }
        let backup = CanvasBackup::new(source_canvas.clone());
        let file = root.path().join("portable.json");
        backup::export_with_extensions(&source, &root.path().join("before.json"), &[&backup])?;
        CanvasStore::open(&source_canvas)?.upgrade_folders(&[
            Folder { path: "资料/未分类".into(), color: Some("blue".into()) },
        ])?;
        backup::export_with_extensions(&source, &file, &[&backup])?;
        let restored = CanvasBackup::new(target_canvas.clone());
        let preview = backup::preview_with_extensions(&target, &file, &[&restored])?;
        backup::apply_preview_with_extensions(&target, &preview.token, &[&restored])?;
        restored.finish()?;
        backup::refresh_extension_undo(&target, &[&restored])?;
        let folders = CanvasStore::open(&target_canvas)?.folders()?;
        assert!(folders.iter().any(|f| f.path == "资料/未分类" && f.color.as_deref() == Some("blue")));
        assert_eq!(titles(&target_canvas)?.len(), usize::from(with_board));
        assert!(backup::can_undo_with_extensions(&target, &[&restored])?);
        // A directory-only edit must invalidate an undo even without a stroke.
        rusqlite::Connection::open(&target_canvas)?.execute(
            "UPDATE canvas_folders SET color='red',revision=revision+1 WHERE name='未分类'", [],
        )?;
        assert!(!backup::can_undo_with_extensions(&target, &[&restored])?);
    }
    Ok(())
}
