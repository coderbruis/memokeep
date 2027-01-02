use memokeep_storage::canvas::*;

struct Unlimited;
impl CanvasQuota for Unlimited {
    fn writable_limit(&self) -> Option<usize> {
        None
    }
}

fn store() -> (tempfile::TempDir, CanvasStore) {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("临时目录：{e}"));
    let store = CanvasStore::open(&dir.path().join("canvas.sqlite")).unwrap_or_else(|e| panic!("打开画布库：{e}"));
    (dir, store)
}

fn stroke(id: &str, x: f64, y: f64) -> Element {
    Element {
        element_id: id.into(),
        kind: "stroke".into(),
        z: format!("a{id}"),
        bounds: Bounds { min_x: x, min_y: y, max_x: x + 10.0, max_y: y + 10.0 },
        payload: vec![1, 0, 0],
        version: "1@ipad".into(),
    }
}

fn ids(list: &[Element]) -> Vec<&str> {
    list.iter().map(|e| e.element_id.as_str()).collect()
}

const ALL: Bounds = Bounds { min_x: -1e9, min_y: -1e9, max_x: 1e9, max_y: 1e9 };

#[test]
fn free_edition_allows_three_writable_canvases() {
    let (_dir, mut s) = store();
    for (i, id) in ["a", "b", "c"].iter().enumerate() {
        assert!(s.create_canvas(id, id, i as i64, &FreeQuota).is_ok());
    }
    let err = s.create_canvas("d", "d", 10, &FreeQuota);
    assert!(s.list_canvases(&FreeQuota).is_ok_and(|rows| rows.iter().all(|c| c.generation == 1)));
    assert!(matches!(err, Err(CanvasError::QuotaExceeded { limit: 3 })));
    assert_eq!(err.map_err(|e| e.to_string()).err().as_deref(), Some("免费版可写 3 张画布，开通会员后不限数量"));

    // 删除一张释放名额。
    assert!(s.delete_canvas("b", 11).is_ok());
    assert!(s.create_canvas("d", "d", 12, &FreeQuota).is_ok());
}

#[test]
fn after_membership_ends_extra_canvases_become_read_only_but_stay_readable() {
    let (_dir, mut s) = store();
    for (i, id) in ["a", "b", "c", "d", "e"].iter().enumerate() {
        assert!(s.create_canvas(id, id, i as i64, &Unlimited).is_ok());
        assert!(s.apply_ops(id, &[ElementOp::Add { element: stroke(&format!("{id}1"), 0.0, 0.0) }], i as i64, &Unlimited).is_ok());
    }
    // 会员到期：默认最近编辑的 3 张可写。
    let list = s.list_canvases(&FreeQuota).unwrap_or_default();
    let writable: Vec<&str> = list.iter().filter(|c| c.writable).map(|c| c.canvas_id.as_str()).collect();
    assert_eq!(writable, vec!["e", "d", "c"]);
    assert_eq!(list.len(), 5, "所有画布仍然列出");

    let denied = s.apply_ops("a", &[ElementOp::Add { element: stroke("a2", 0.0, 0.0) }], 20, &FreeQuota);
    assert!(matches!(denied, Err(CanvasError::ReadOnly { limit: 3 })));
    // 只读画布照样能读。
    assert_eq!(ids(&s.query_viewport("a", ALL).unwrap_or_default()), vec!["a1"]);
    // 新建也被拒绝。
    assert!(matches!(s.create_canvas("f", "f", 21, &FreeQuota), Err(CanvasError::QuotaExceeded { .. })));

    // 用户自己换选可写画布。
    assert!(s.choose_writable(&["a".into(), "b".into(), "c".into(), "d".into()], &FreeQuota).is_ok());
    let list = s.list_canvases(&FreeQuota).unwrap_or_default();
    let mut writable: Vec<&str> = list.iter().filter(|c| c.writable).map(|c| c.canvas_id.as_str()).collect();
    writable.sort_unstable();
    assert_eq!(writable, vec!["a", "b", "c"], "超过名额的部分被截掉");
    assert!(s.apply_ops("a", &[ElementOp::Add { element: stroke("a2", 0.0, 0.0) }], 22, &FreeQuota).is_ok());
    assert!(matches!(s.apply_ops("e", &[ElementOp::Add { element: stroke("e2", 0.0, 0.0) }], 23, &FreeQuota), Err(CanvasError::ReadOnly { .. })));

    // 重新开通会员：全部可写。
    assert!(s.apply_ops("e", &[ElementOp::Add { element: stroke("e2", 0.0, 0.0) }], 24, &Unlimited).is_ok());
}

#[test]
fn read_only_batch_writes_nothing() {
    let (_dir, mut s) = store();
    for (i, id) in ["a", "b", "c", "d"].iter().enumerate() {
        assert!(s.create_canvas(id, id, i as i64, &Unlimited).is_ok());
    }
    let before = s.pending_journal("a").unwrap_or(-1);
    assert!(s.apply_ops("a", &[ElementOp::Add { element: stroke("x", 0.0, 0.0) }], 9, &FreeQuota).is_err());
    assert_eq!(s.pending_journal("a").unwrap_or(-1), before);
    assert!(s.query_viewport("a", ALL).unwrap_or_default().is_empty());
}

#[test]
fn replaying_a_batch_is_idempotent() {
    let (_dir, mut s) = store();
    assert!(s.create_canvas("c", "c", 0, &FreeQuota).is_ok());
    let batch = vec![ElementOp::Add { element: stroke("s1", 0.0, 0.0) }, ElementOp::Add { element: stroke("s2", 20.0, 0.0) }];
    let first = s.apply_ops("c", &batch, 1, &FreeQuota).unwrap_or_default();
    assert_eq!((first.applied, first.ignored), (2, 0));
    let again = s.apply_ops("c", &batch, 2, &FreeQuota).unwrap_or_default();
    assert_eq!((again.applied, again.ignored), (0, 2));
    assert_eq!(ids(&s.query_viewport("c", ALL).unwrap_or_default()), vec!["s1", "s2"]);
    // 新建画布一条 + 两笔各一条；重放不再记。
    assert_eq!(s.pending_journal("c").unwrap_or(-1), 3);
}

#[test]
fn delete_leaves_a_tombstone_that_wins_over_late_adds() {
    let (_dir, mut s) = store();
    assert!(s.create_canvas("c", "c", 0, &FreeQuota).is_ok());
    assert!(s.apply_ops("c", &[ElementOp::Add { element: stroke("s1", 0.0, 0.0) }], 1, &FreeQuota).is_ok());
    let del = s.apply_ops("c", &[ElementOp::Delete { element_id: "s1".into(), version: "2@ipad".into() }], 2, &FreeQuota).unwrap_or_default();
    assert_eq!(del.applied, 1);
    assert!(s.query_viewport("c", ALL).unwrap_or_default().is_empty());
    // 迟到的重复新增不会让已删除的笔画复活。
    let late = s.apply_ops("c", &[ElementOp::Add { element: stroke("s1", 0.0, 0.0) }], 3, &FreeQuota).unwrap_or_default();
    assert_eq!(late.ignored, 1);
    assert!(s.query_viewport("c", ALL).unwrap_or_default().is_empty());
}

#[test]
fn viewport_query_uses_the_spatial_index_and_orders_by_layer() {
    let (_dir, mut s) = store();
    assert!(s.create_canvas("c", "c", 0, &FreeQuota).is_ok());
    let mut ops = Vec::new();
    for i in 0..1000 {
        let mut e = stroke(&format!("s{i:04}"), f64::from(i % 100) * 100.0, f64::from(i / 100) * 100.0);
        e.z = format!("z{:04}", 999 - i);
        ops.push(ElementOp::Add { element: e });
    }
    assert!(s.apply_ops("c", &ops, 1, &FreeQuota).is_ok());
    let view = Bounds { min_x: 0.0, min_y: 0.0, max_x: 150.0, max_y: 150.0 };
    let found = s.query_viewport("c", view).unwrap_or_default();
    // (0,0)、(100,0)、(0,100)、(100,100) 四个格子；层级按 z 从下到上。
    assert_eq!(ids(&found), vec!["s0101", "s0100", "s0001", "s0000"]);
    // 其他画布的元素不会混进来。
    assert!(s.create_canvas("other", "o", 2, &FreeQuota).is_ok());
    assert!(s.query_viewport("other", view).unwrap_or_default().is_empty());
}

#[test]
fn viewport_queries_agree_across_sparse_and_overlapping_canvases() -> Result<(), CanvasError> {
    let (_dir, mut s) = store();
    s.create_canvas("large", "large", 0, &FreeQuota)?;
    let edge = Element { z: "a".into(), ..stroke("edge", -10.0, -10.0) };
    let corner = Element { z: "a".into(), ..stroke("corner", 100.0, 100.0) };
    let mut ops = vec![
        ElementOp::Add { element: edge.clone() },
        ElementOp::Add { element: corner.clone() },
        ElementOp::Add { element: stroke("gone", 1.0, 1.0) },
        ElementOp::Delete { element_id: "gone".into(), version: "2@ipad".into() },
    ];
    for i in 0..2500 {
        ops.push(ElementOp::Add { element: stroke(&format!("off{i}"), f64::from(i), 200.0) });
    }
    s.apply_ops("large", &ops, 1, &FreeQuota)?;
    let view = Bounds { min_x: 0.0, min_y: 0.0, max_x: 100.0, max_y: 100.0 };
    let expected = vec![corner, edge];
    assert_eq!(s.query_viewport("large", view)?, expected);
    let full = s.query_viewport("large", ALL)?;
    assert_eq!(full.len(), 2502);

    // 同一视口从稀疏变为跨画布密集。切换查询顺序不能截断结果、混入其他画布或改变同层排序。
    s.create_canvas("other", "other", 2, &FreeQuota)?;
    s.apply_ops("other", &[ElementOp::Add { element: stroke("edge", 0.0, 0.0) }], 3, &FreeQuota)?;
    assert_eq!(s.query_viewport("large", view)?, expected);
    let overlap: Vec<_> = (0..2100).map(|i| ElementOp::Add { element: stroke(&format!("inside{i}"), 5.0, 5.0) }).collect();
    s.apply_ops("other", &overlap, 4, &FreeQuota)?;
    assert_eq!(s.query_viewport("large", view)?, expected);
    assert_eq!(s.query_viewport("large", ALL)?, full);
    assert_eq!(s.query_viewport("other", view)?.len(), 2101);
    Ok(())
}

#[test]
fn strokes_are_immutable_but_other_elements_can_move() {
    let (_dir, mut s) = store();
    assert!(s.create_canvas("c", "c", 0, &FreeQuota).is_ok());
    let text = Element { kind: "text".into(), payload: br#"{"md":"hi"}"#.to_vec(), ..stroke("t1", 0.0, 0.0) };
    assert!(s.apply_ops("c", &[ElementOp::Add { element: stroke("s1", 0.0, 0.0) }, ElementOp::Add { element: text.clone() }], 1, &FreeQuota).is_ok());

    let moved_stroke = ElementOp::Update { element: Element { version: "2@ipad".into(), ..stroke("s1", 500.0, 500.0) } };
    assert!(matches!(s.apply_ops("c", &[moved_stroke], 2, &FreeQuota), Err(CanvasError::InvalidElement(_))));

    let moved = Element { bounds: Bounds { min_x: 500.0, min_y: 500.0, max_x: 510.0, max_y: 510.0 }, version: "2@ipad".into(), ..text };
    assert_eq!(s.apply_ops("c", &[ElementOp::Update { element: moved.clone() }], 3, &FreeQuota).map(|r| r.applied).ok(), Some(1));
    let near_origin = s.query_viewport("c", Bounds { min_x: -1.0, min_y: -1.0, max_x: 20.0, max_y: 20.0 }).unwrap_or_default();
    assert_eq!(ids(&near_origin), vec!["s1"], "空间索引跟着移动");
    let far = s.query_viewport("c", Bounds { min_x: 490.0, min_y: 490.0, max_x: 520.0, max_y: 520.0 }).unwrap_or_default();
    assert_eq!(far, vec![moved]);
}

#[test]
fn invalid_elements_are_rejected_and_roll_back_the_batch() {
    let (_dir, mut s) = store();
    assert!(s.create_canvas("c", "c", 0, &FreeQuota).is_ok());
    let bad = Element { bounds: Bounds { min_x: 10.0, min_y: 0.0, max_x: 0.0, max_y: 1.0 }, ..stroke("bad", 0.0, 0.0) };
    let result = s.apply_ops("c", &[ElementOp::Add { element: stroke("ok", 0.0, 0.0) }, ElementOp::Add { element: bad }], 1, &FreeQuota);
    assert!(result.is_err());
    assert!(s.query_viewport("c", ALL).unwrap_or_default().is_empty(), "整批回滚");
    assert!(matches!(s.apply_ops("missing", &[], 1, &FreeQuota), Err(CanvasError::CanvasNotFound)));
}

#[test]
fn reopening_keeps_everything() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("临时目录：{e}"));
    let path = dir.path().join("canvas.sqlite");
    {
        let mut s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
        assert!(s.create_canvas("c", "笔记", 0, &FreeQuota).is_ok());
        assert!(s.apply_ops("c", &[ElementOp::Add { element: stroke("s1", 0.0, 0.0) }], 1, &FreeQuota).is_ok());
    }
    let s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(ids(&s.query_viewport("c", ALL).unwrap_or_default()), vec!["s1"]);
    assert_eq!(s.list_canvases(&FreeQuota).unwrap_or_default().first().map(|c| c.title.as_str()), Some("笔记"));
}

#[test]
fn rename_keeps_writable_order_and_rejects_bad_titles() {
    let (_dir, mut s) = store();
    for (i, id) in ["a", "b", "c", "d"].iter().enumerate() {
        assert!(s.create_canvas(id, id, i as i64, &Unlimited).is_ok());
    }
    // 免费版：最近编辑的 b、c、d 可写，a 只读。给只读的 a 改名不应让它变成可写。
    assert_eq!(s.rename_canvas("a", "  读书笔记 ").ok().as_deref(), Some("读书笔记"));
    let list = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("列出画布：{e}"));
    let a = list.iter().find(|c| c.canvas_id == "a").unwrap_or_else(|| panic!("缺少 a"));
    assert_eq!(a.title, "读书笔记");
    assert!(!a.writable);
    assert_eq!(a.updated_at, 0);

    assert!(matches!(s.rename_canvas("a", "   "), Err(CanvasError::InvalidTitle { .. })));
    assert!(matches!(s.rename_canvas("a", &"字".repeat(CANVAS_TITLE_MAX + 1)), Err(CanvasError::InvalidTitle { .. })));
    assert!(s.rename_canvas("a", &"字".repeat(CANVAS_TITLE_MAX)).is_ok());
    assert!(s.delete_canvas("b", 9).is_ok());
    assert!(matches!(s.rename_canvas("b", "x"), Err(CanvasError::CanvasNotFound)));
    assert!(matches!(s.rename_canvas("missing", "x"), Err(CanvasError::CanvasNotFound)));
}

fn grid(background: &str) -> CanvasPaper {
    CanvasPaper { kind: PaperKind::Grid, background: background.into(), guide: "#c9cdd3".into(), spacing: 24, extra: Default::default() }
}

#[test]
fn paper_is_saved_validated_and_changeable_without_counting_as_an_edit() {
    let (_dir, mut s) = store();
    s.create_canvas_with_paper("a", "a", Some(&grid("#ffffff")), 1, &FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    s.create_canvas("b", "b", 2, &FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    let list = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    let a = list.iter().find(|c| c.canvas_id == "a").map(|c| c.paper.clone());
    assert_eq!(a, Some(Some(CanvasPaper { guide: "#C9CDD3".into(), ..grid("#FFFFFF") })));
    assert_eq!(list.iter().find(|c| c.canvas_id == "b").map(|c| c.paper.clone()), Some(None));

    for bad in [grid("white"), grid("#12345"), CanvasPaper { spacing: 4, ..grid("#FFFFFF") }, CanvasPaper { spacing: 200, ..grid("#FFFFFF") }] {
        assert!(matches!(s.create_canvas_with_paper("x", "x", Some(&bad), 3, &FreeQuota), Err(CanvasError::InvalidPaper(_))));
        assert!(matches!(s.set_paper("a", &bad), Err(CanvasError::InvalidPaper(_))));
    }
    let dots = CanvasPaper { kind: PaperKind::Dots, background: "#1f2125".into(), guide: "#5b5f66".into(), spacing: 16, extra: Default::default() };
    let saved = s.set_paper("b", &dots).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(saved.background, "#1F2125");
    let list = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(list[0].canvas_id, "b", "换纸不改更新时间");
    assert_eq!(list[0].updated_at, 2);
    assert_eq!(list[0].paper.as_ref().map(|p| p.kind), Some(PaperKind::Dots));
    assert!(matches!(s.set_paper("missing", &dots), Err(CanvasError::CanvasNotFound)));
}

#[test]
fn version_one_database_gains_paper_column_and_keeps_canvases() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = dir.path().join("canvas.sqlite");
    {
        let conn = rusqlite::Connection::open(&path).unwrap_or_else(|e| panic!("{e}"));
        conn.execute_batch(
            "CREATE TABLE canvas (canvas_id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
             CREATE TABLE canvas_element (rowid INTEGER PRIMARY KEY, canvas_id TEXT NOT NULL, element_id TEXT NOT NULL, kind TEXT NOT NULL, z TEXT NOT NULL,
               min_x REAL NOT NULL, min_y REAL NOT NULL, max_x REAL NOT NULL, max_y REAL NOT NULL, payload BLOB NOT NULL, version TEXT NOT NULL, deleted_at INTEGER, UNIQUE (canvas_id, element_id));
             CREATE VIRTUAL TABLE canvas_element_rtree USING rtree(id, min_x, max_x, min_y, max_y);
             CREATE TABLE canvas_op_journal (seq INTEGER PRIMARY KEY AUTOINCREMENT, canvas_id TEXT NOT NULL, element_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL);
             CREATE TABLE canvas_writable (canvas_id TEXT PRIMARY KEY);
             INSERT INTO canvas VALUES ('old', '旧画布', 1, 5, NULL);
             INSERT INTO canvas_op_journal (canvas_id, element_id, op, created_at) VALUES ('old', 'e1', 'add', 3);
             PRAGMA user_version = 1;",
        ).unwrap_or_else(|e| panic!("{e}"));
    }
    let mut s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("升级：{e}"));
    let list = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!((list.len(), list[0].title.as_str(), list[0].paper.clone()), (1, "旧画布", None));
    s.set_paper("old", &grid("#FFFFFF")).unwrap_or_else(|e| panic!("{e}"));
    drop(s);
    let s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("再次打开：{e}"));
    assert!(s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"))[0].paper.is_some());
    // 升级到 v3：旧队列记录补上操作编号和本库设备号，序号保留。
    let device = s.device_id().unwrap_or_else(|e| panic!("{e}"));
    let journal = s.journal_after(0, 10).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(journal.len(), 2);
    assert_eq!((journal[0].seq, journal[0].element_id.as_str(), journal[0].device_id.as_str()), (1, "e1", device.as_str()));
    assert_eq!((journal[1].op.as_str(), journal[1].generation), ("canvas.paper", 1));
    assert_ne!(journal[0].op_id, journal[1].op_id);
}

#[test]
fn journal_records_canvas_and_element_ops_with_identity() {
    let (_dir, mut s) = store();
    let device = s.device_id().unwrap_or_else(|e| panic!("{e}"));
    assert!(!device.is_empty());
    assert!(s.create_canvas("c", "c", 1, &FreeQuota).is_ok());
    assert!(s.apply_ops("c", &[ElementOp::Add { element: stroke("s1", 0.0, 0.0) }], 2, &FreeQuota).is_ok());
    assert!(s.rename_canvas("c", "新名").is_ok());
    assert!(s.delete_canvas("c", 3).is_ok());
    let all = s.journal_after(0, 100).unwrap_or_else(|e| panic!("{e}"));
    let ops: Vec<_> = all.iter().map(|j| (j.op.as_str(), j.element_id.as_str())).collect();
    assert_eq!(ops, vec![("canvas.create", ""), ("add", "s1"), ("canvas.rename", ""), ("canvas.delete", "")]);
    assert!(all.iter().all(|j| j.device_id == device && j.generation == 1));
    assert!(all.windows(2).all(|w| w[0].seq < w[1].seq));
    let ids: std::collections::HashSet<_> = all.iter().map(|j| j.op_id.clone()).collect();
    assert_eq!(ids.len(), all.len());
    assert_eq!(s.journal_after(all[1].seq, 1).unwrap_or_default()[0].op, "canvas.rename");
    // 换设备号后新记录用新号，旧记录不变。
    let fresh = s.reset_device_id().unwrap_or_else(|e| panic!("{e}"));
    assert_ne!(fresh, device);
    assert!(s.create_canvas("d", "d", 4, &FreeQuota).is_ok());
    let last = s.journal_after(0, 100).unwrap_or_default();
    assert_eq!(last.last().map(|j| j.device_id.clone()), Some(fresh));
    assert_eq!(last[0].device_id, device);
}

#[test]
fn workspace_binding_rejects_another_workspace() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = dir.path().join("canvas.sqlite3");
    let mut s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(s.workspace_id().unwrap_or_else(|e| panic!("{e}")), None);
    assert!(s.bind_workspace("ws-1").is_ok());
    assert!(s.bind_workspace("ws-1").is_ok());
    assert!(matches!(s.bind_workspace("ws-2"), Err(CanvasError::WorkspaceMismatch)));
    drop(s);
    let s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(s.workspace_id().unwrap_or_default().as_deref(), Some("ws-1"));
    let mut s = s;
    assert!(matches!(s.rebind_workspace("ws-9", "ws-2"), Err(CanvasError::WorkspaceMismatch)));
    assert!(s.rebind_workspace("ws-1", "ws-2").is_ok());
    assert!(s.bind_workspace("ws-2").is_ok());
}

fn layout(pages: &[[i32; 2]]) -> CanvasLayout {
    CanvasLayout { pages: pages.to_vec(), anchors: vec![CanvasAnchor { id: "p1".into(), name: "位置1".into(), wx: 10.0, wy: 20.0, z: 0.5, extra: Default::default() }], extra: Default::default() }
}

#[test]
fn layout_is_saved_validated_and_rejected_on_read_only_canvases() {
    let (_dir, mut s) = store();
    for (i, id) in ["a", "b", "c", "d"].iter().enumerate() {
        s.create_canvas(id, id, i as i64 + 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    }
    let list = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    assert!(list.iter().all(|c| c.layout.is_none()), "旧画布没有布局，界面按一页显示");

    let saved = s.set_layout("d", &layout(&[[0, 0], [1, 0], [0, -1]]), 10, &FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(saved.pages.len(), 3);
    let list = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    let d = list.iter().find(|c| c.canvas_id == "d").and_then(|c| c.layout.clone());
    assert_eq!(d, Some(layout(&[[0, 0], [1, 0], [0, -1]])));
    let journal = s.journal_after(0, 100).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(journal.last().map(|j| j.op.as_str()), Some("canvas.layout"));

    s.set_layout("d", &saved, 11, &FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(s.journal_after(0, 100).unwrap_or_else(|e| panic!("{e}")).len(), journal.len());
    let after = s.list_canvases(&FreeQuota).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(after.iter().find(|c| c.canvas_id == "d").map(|c| c.updated_at), Some(10));

    for bad in [layout(&[]), layout(&[[0, 0], [0, 0]]), layout(&[[5000, 0]])] {
        assert!(matches!(s.set_layout("d", &bad, 11, &FreeQuota), Err(CanvasError::InvalidLayout(_))));
    }
    let mut nan = layout(&[[0, 0]]);
    nan.anchors[0].z = 0.0;
    assert!(matches!(s.set_layout("d", &nan, 11, &FreeQuota), Err(CanvasError::InvalidLayout(_))));
    // 免费版第 4 张画布只读：布局是对画布的编辑，一样拒绝。
    let read_only = list.iter().find(|c| !c.writable).map(|c| c.canvas_id.clone()).unwrap_or_default();
    assert!(matches!(s.set_layout(&read_only, &layout(&[[0, 0]]), 12, &FreeQuota), Err(CanvasError::ReadOnly { .. })));
    assert!(matches!(s.set_layout("missing", &layout(&[[0, 0]]), 12, &FreeQuota), Err(CanvasError::CanvasNotFound)));
}

#[test]
fn version_three_database_gains_layout_and_keeps_device_id() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = dir.path().join("canvas.sqlite3");
    let device = {
        let mut s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
        s.create_canvas("a", "a", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
        s.device_id().unwrap_or_else(|e| panic!("{e}"))
    };
    // 退回第 3 版的样子：去掉布局列。
    let conn = rusqlite::Connection::open(&path).unwrap_or_else(|e| panic!("{e}"));
    conn.execute_batch("ALTER TABLE canvas DROP COLUMN layout; PRAGMA user_version = 3;").unwrap_or_else(|e| panic!("{e}"));
    drop(conn);
    let mut s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(s.device_id().unwrap_or_default(), device, "升级不换设备号，同步身份不变");
    assert!(s.set_layout("a", &layout(&[[0, 0], [1, 0]]), 2, &Unlimited).is_ok());
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfake-png-bytes";

fn image_element(id: &str, payload: String) -> Element {
    Element { element_id: id.into(), kind: "image".into(), z: "m".into(), bounds: Bounds { min_x: 0.0, min_y: 0.0, max_x: 40.0, max_y: 20.0 }, payload: payload.into_bytes(), version: "1@t".into() }
}

#[test]
fn images_are_stored_once_as_assets_and_elements_must_reference_them() {
    let (_dir, mut s) = store();
    s.create_canvas("a", "a", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    let first = s.put_asset(PNG, 2).unwrap_or_else(|e| panic!("{e}"));
    let again = s.put_asset(PNG, 3).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(first, again, "同一张图按内容编号，只存一份");
    assert_eq!(first.mime, "image/png");
    assert_eq!(first.asset_id.len(), 64);
    let puts = s.journal_after(0, 100).unwrap_or_default().iter().filter(|j| j.op == "asset.put").count();
    assert_eq!(puts, 1, "重复存不重复记出站");
    assert_eq!(s.get_asset(&first.asset_id).unwrap_or_default(), Some(("image/png".into(), PNG.to_vec())));
    assert_eq!(s.get_asset("../etc").unwrap_or_default(), None);
    assert!(matches!(s.put_asset(b"not an image", 4), Err(CanvasError::InvalidAsset(_))));

    let ok = image_element("i1", format!(r#"{{"v":2,"asset":"{}","nw":4,"nh":2}}"#, first.asset_id));
    assert!(s.apply_ops("a", &[ElementOp::Add { element: ok }], 5, &Unlimited).is_ok());
    let missing = image_element("i2", format!(r#"{{"v":2,"asset":"{}","nw":4,"nh":2}}"#, "0".repeat(64)));
    assert!(matches!(s.apply_ops("a", &[ElementOp::Add { element: missing }], 6, &Unlimited), Err(CanvasError::InvalidElement(_))));
    let inline = image_element("i3", r#"{"v":1,"src":"data:image/png;base64,AAAA","nw":4,"nh":2}"#.into());
    assert!(matches!(s.apply_ops("a", &[ElementOp::Add { element: inline }], 7, &Unlimited), Err(CanvasError::InvalidElement(_))), "不再接受内联图片");
}

#[test]
fn version_four_database_moves_inline_images_into_assets() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let path = dir.path().join("canvas.sqlite3");
    {
        let mut s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
        s.create_canvas("a", "a", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    }
    // 退回第 4 版：没有资源表，图片内联在 payload 里。
    let conn = rusqlite::Connection::open(&path).unwrap_or_else(|e| panic!("{e}"));
    let payload = format!(r#"{{"v":1,"src":"data:image/png;base64,{}","nw":4,"nh":2,"rot":90}}"#, STANDARD.encode(PNG));
    conn.execute_batch("DROP TABLE canvas_asset; PRAGMA user_version = 4;").unwrap_or_else(|e| panic!("{e}"));
    conn.execute(
        "INSERT INTO canvas_element (canvas_id, element_id, kind, z, min_x, min_y, max_x, max_y, payload, version) VALUES ('a','i','image','m',0,0,40,20,?1,'1@t')",
        [payload.into_bytes()],
    ).unwrap_or_else(|e| panic!("{e}"));
    drop(conn);
    let s = CanvasStore::open(&path).unwrap_or_else(|e| panic!("{e}"));
    let conn = rusqlite::Connection::open(&path).unwrap_or_else(|e| panic!("{e}"));
    let payload: Vec<u8> = conn.query_row("SELECT payload FROM canvas_element WHERE element_id = 'i'", [], |r| r.get(0)).unwrap_or_else(|e| panic!("{e}"));
    let meta: serde_json::Value = serde_json::from_slice(&payload).unwrap_or_else(|e| panic!("{e}"));
    assert!(meta.get("src").is_none(), "内联数据已移走");
    assert_eq!(meta["v"], 2);
    assert_eq!(meta["rot"], 90, "其他显示参数保留");
    let id = meta["asset"].as_str().unwrap_or_default();
    assert_eq!(s.get_asset(id).unwrap_or_default().map(|(_, b)| b), Some(PNG.to_vec()));
}

#[test]
fn purge_keeps_referenced_recent_and_new_assets() {
    use memokeep_storage::canvas::ASSET_GRACE_MS;
    let (_dir, mut s) = store();
    s.create_canvas("a", "a", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    s.create_canvas("b", "b", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    let png = |tag: &str| [PNG, tag.as_bytes()].concat();
    let put = |s: &mut CanvasStore, tag: &str| s.put_asset(&png(tag), 1).unwrap_or_else(|e| panic!("{e}")).asset_id;
    let (live, old_del, new_del, gone_canvas, orphan) = (put(&mut s, "1"), put(&mut s, "2"), put(&mut s, "3"), put(&mut s, "4"), put(&mut s, "5"));
    let add = |s: &mut CanvasStore, canvas: &str, id: &str, asset: &str, now: i64| {
        let e = image_element(id, format!(r#"{{"v":2,"asset":"{asset}","nw":4,"nh":2}}"#));
        s.apply_ops(canvas, &[ElementOp::Add { element: e }], now, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    };
    add(&mut s, "a", "i1", &live, 2);
    add(&mut s, "a", "i2", &old_del, 2);
    add(&mut s, "a", "i3", &new_del, 2);
    add(&mut s, "b", "i4", &gone_canvas, 2);
    let now = 10 * ASSET_GRACE_MS;
    s.apply_ops("a", &[ElementOp::Delete { element_id: "i2".into(), version: "2@t".into() }], 3, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    s.apply_ops("a", &[ElementOp::Delete { element_id: "i3".into(), version: "2@t".into() }], now - 1000, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    s.delete_canvas("b", 4).unwrap_or_else(|e| panic!("{e}"));
    // 删除画布时已回收（宽限期按删除时刻算：此时资源都还是刚存的，所以都留着）。
    let fresh = s.put_asset(&png("6"), now - 1000).unwrap_or_else(|e| panic!("{e}")).asset_id;
    assert_eq!(s.purge_unreferenced_assets(now).unwrap_or_default(), 3);
    let has = |s: &CanvasStore, id: &str| s.get_asset(id).unwrap_or_default().is_some();
    assert!(has(&s, &live) && has(&s, &new_del) && has(&s, &fresh), "在用的、刚删的、刚存的保留");
    assert!(!has(&s, &old_del) && !has(&s, &gone_canvas) && !has(&s, &orphan), "早删的、删掉画布里的、没放上画布的回收");
}

#[test]
fn deleting_a_canvas_reclaims_its_images() {
    use memokeep_storage::canvas::ASSET_GRACE_MS;
    let (_dir, mut s) = store();
    s.create_canvas("a", "a", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    s.create_canvas("b", "b", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    let only_a = s.put_asset(&[PNG, b"a"].concat(), 1).unwrap_or_else(|e| panic!("{e}")).asset_id;
    let shared = s.put_asset(&[PNG, b"s"].concat(), 1).unwrap_or_else(|e| panic!("{e}")).asset_id;
    for (canvas, id, asset) in [("a", "i1", &only_a), ("a", "i2", &shared), ("b", "i3", &shared)] {
        let e = image_element(id, format!(r#"{{"v":2,"asset":"{asset}","nw":4,"nh":2}}"#));
        s.apply_ops(canvas, &[ElementOp::Add { element: e }], 2, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    }
    s.delete_canvas("a", 2 * ASSET_GRACE_MS).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(s.get_asset(&only_a).unwrap_or_default(), None, "只在删掉的画布里用的图片回收");
    assert!(s.get_asset(&shared).unwrap_or_default().is_some(), "别的画布还在用的保留");
}

#[test]
fn fields_added_by_newer_versions_survive_a_read_and_write_back() {
    // 新版本写入的数据：布局、定位点、纸张都带了旧版本不认识的字段，纸张类型也是新的。
    let layout: CanvasLayout = serde_json::from_str(r#"{"pages":[[0,0],[1,0]],"mode":"infinite","anchors":[{"id":"a","name":"x","wx":1,"wy":2,"z":1,"color":"red"}],"pageSize":{"w":800}}"#)
        .unwrap_or_else(|e| panic!("{e}"));
    let (_dir, mut s) = store();
    s.create_canvas("a", "a", 1, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    // 旧版本改了页面再写回：新字段不丢。
    let mut changed = layout.clone();
    changed.pages.push([2, 0]);
    s.set_layout("a", &changed, 2, &Unlimited).unwrap_or_else(|e| panic!("{e}"));
    let saved = s.list_canvases(&Unlimited).unwrap_or_default().remove(0).layout.unwrap_or_else(|| panic!("布局应能读出"));
    assert_eq!(saved.pages.len(), 3);
    assert_eq!(saved.extra.get("mode").and_then(|v| v.as_str()), Some("infinite"));
    assert!(saved.extra.contains_key("pageSize"));
    assert_eq!(saved.anchors[0].extra.get("color").and_then(|v| v.as_str()), Some("red"));

    // 新的纸张类型：照常读出，不当作没有纸张。
    let paper: CanvasPaper = serde_json::from_str(r##"{"kind":"music","background":"#FFFFFF","guide":"#000000","spacing":24,"staff":5}"##)
        .unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(paper.kind, PaperKind::Unknown);
    assert_eq!(paper.extra.get("staff").and_then(|v| v.as_u64()), Some(5));
    // 旧版本不能主动写入不认识的纸张类型。
    assert!(matches!(s.set_paper("a", &paper), Err(CanvasError::InvalidPaper(_))));
    let mut big = changed.clone();
    big.extra.insert("blob".into(), "x".repeat(70 * 1024).into());
    assert!(matches!(s.set_layout("a", &big, 3, &Unlimited), Err(CanvasError::InvalidLayout(_))), "异常大的数据拒绝写入");
}

/// 每张表的列名（按名字排序），用来比较升级上来的库和新建库的结构。
fn columns(path: &std::path::Path) -> Vec<(String, Vec<String>)> {
    let conn = rusqlite::Connection::open(path).unwrap_or_else(|e| panic!("{e}"));
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'canvas_element_rtree_%' ORDER BY name").unwrap_or_else(|e| panic!("{e}"));
    let tables: Vec<String> = stmt.query_map([], |r| r.get(0)).unwrap_or_else(|e| panic!("{e}")).filter_map(Result::ok).collect();
    tables.into_iter().map(|t| {
        let mut cols: Vec<String> = conn.prepare(&format!("PRAGMA table_info({t})")).unwrap_or_else(|e| panic!("{e}"))
            .query_map([], |r| r.get(1)).unwrap_or_else(|e| panic!("{e}")).filter_map(Result::ok).collect();
        cols.sort();
        (t, cols)
    }).collect()
}

#[test]
fn upgraded_database_has_the_same_structure_as_a_new_one_and_keeps_a_backup() {
    let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
    let fresh = dir.path().join("fresh.sqlite3");
    drop(CanvasStore::open(&fresh).unwrap_or_else(|e| panic!("{e}")));
    let old = dir.path().join("old.sqlite3");
    {
        let conn = rusqlite::Connection::open(&old).unwrap_or_else(|e| panic!("{e}"));
        conn.execute_batch(
            "CREATE TABLE canvas (canvas_id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
             CREATE TABLE canvas_element (rowid INTEGER PRIMARY KEY, canvas_id TEXT NOT NULL, element_id TEXT NOT NULL, kind TEXT NOT NULL, z TEXT NOT NULL,
               min_x REAL NOT NULL, min_y REAL NOT NULL, max_x REAL NOT NULL, max_y REAL NOT NULL, payload BLOB NOT NULL, version TEXT NOT NULL, deleted_at INTEGER, UNIQUE (canvas_id, element_id));
             CREATE VIRTUAL TABLE canvas_element_rtree USING rtree(id, min_x, max_x, min_y, max_y);
             CREATE TABLE canvas_op_journal (seq INTEGER PRIMARY KEY AUTOINCREMENT, canvas_id TEXT NOT NULL, element_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL);
             CREATE TABLE canvas_writable (canvas_id TEXT PRIMARY KEY);
             INSERT INTO canvas VALUES ('old', '旧画布', 1, 5, NULL);
             PRAGMA user_version = 1;",
        ).unwrap_or_else(|e| panic!("{e}"));
    }
    drop(CanvasStore::open(&old).unwrap_or_else(|e| panic!("升级：{e}")));
    assert_eq!(columns(&old), columns(&fresh), "从第 1 版一步步升上来的结构应和新建库一致（SCHEMA 与升级步骤同步维护）");
    // 升级前的备份：还是第 1 版，数据都在。
    let backup = dir.path().join("old.sqlite3.v1.bak");
    let conn = rusqlite::Connection::open(&backup).unwrap_or_else(|e| panic!("备份应存在：{e}"));
    let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or_default();
    let n: i64 = conn.query_row("SELECT COUNT(*) FROM canvas", [], |r| r.get(0)).unwrap_or_default();
    assert_eq!((v, n), (1, 1));
}

#[test]
fn compaction_requires_offline_ack_undo_window_and_recoverable_prefix() -> Result<(), Box<dyn std::error::Error>> {
    let (dir, mut store) = store();
    store.create_canvas("c", "canvas", 1, &Unlimited)?;
    let mut element = stroke("old", 0., 0.);
    element.payload = vec![7; 65536];
    let add = ElementOp::Add { element };
    store.apply_ops("c", std::slice::from_ref(&add), 2, &Unlimited)?;
    let offline = store.journal_checkpoint()?;
    store.apply_ops("c", &[ElementOp::Delete {element_id:"old".into(), version:"2@ipad".into()}], 3, &Unlimited)?;
    let db = rusqlite::Connection::open(dir.path().join("canvas.sqlite"))?;
    let backup = dir.path().join("backup.sqlite");
    db.execute("VACUUM INTO ?1", [backup.to_string_lossy().as_ref()])?;
    let mut restored = CanvasStore::open(&backup)?;
    let base = restored.journal_checkpoint()?;
    let now = ASSET_GRACE_MS + 20;
    let size = || db.query_row("SELECT length(payload) FROM canvas_element WHERE element_id='old'", [], |r| r.get::<_,i64>(0));
    assert_eq!(store.compact_journal(&base, &[None], 10, now)?, 0);
    assert_eq!(store.compact_journal(&base, &[Some(base.clone())], 10, 5)?, 0);
    assert_eq!(store.compact_journal(&base, &[Some(offline.clone()),Some(base.clone())], 10, now)?, 2);
    assert_eq!(size()?,65536);
    assert_eq!(store.journal_after(offline.seq,10)?[0].op,"delete");
    assert_eq!(store.compact_journal(&offline, &[Some(base.clone())], 10, now)?, 0);
    assert_eq!(store.compact_journal(&base, &[Some(base.clone())], 10, now)?, 1);
    assert_eq!(size()?,0);
    assert!(matches!(store.journal_after(offline.seq,10), Err(CanvasError::BaselineRequired)));
    assert_eq!(store.apply_ops("c", &[add], now, &Unlimited)?.applied, 0);
    store.rename_canvas("c","continued")?;
    assert_eq!(store.journal_after(base.seq,10)?[0].seq,base.seq+1);
    restored.reset_device_id()?;
    assert_eq!(restored.compact_journal(&base, &[Some(base.clone())], 10, now)?,0);
    assert_eq!(restored.journal_after(0,10)?.len(),3);
    Ok(())
}

#[test]
#[ignore = "isolated mixed canvas save benchmark"]
fn mixed_canvas_save() -> Result<(), Box<dyn std::error::Error>> {
    for _ in 0..3 {
        let (_dir, mut s) = store();
        s.create_canvas("a", "Canvas", 1, &Unlimited)?;
        let start = std::time::Instant::now();
        for i in 1..=200 {
            let ops = [ElementOp::Add { element: stroke(&format!("s{i}"), f64::from(i), 2.0) }];
            let pages = layout(&[[0,0],[i,0]]);
            s.save_batch("a", &ops, Some(&pages), i64::from(i), &Unlimited)?;
        }
        println!("mixed_save_us={}", start.elapsed().as_micros());
        assert_eq!(s.query_viewport("a", ALL)?.len(), 200);
        assert_eq!(s.list_canvases(&Unlimited)?[0].layout, Some(layout(&[[0,0],[200,0]])));
    }
    Ok(())
}

#[test]
fn mixed_save_rolls_back_index_journal_and_layout_and_retries_once() -> Result<(), Box<dyn std::error::Error>> {
    let (dir, mut s) = store();
    s.create_canvas("a", "A", 1, &Unlimited)?;
    let baseline = s.pending_journal("a")?;
    let ops = [ElementOp::Add { element: stroke("s", 800.0, 3.0) }];
    let pages = layout(&[[0, 0], [1, 0]]);
    let db = rusqlite::Connection::open(dir.path().join("canvas.sqlite"))?;
    db.execute_batch("CREATE TRIGGER fail_layout BEFORE UPDATE OF layout ON canvas BEGIN SELECT RAISE(ABORT, 'failure'); END;")?;
    assert!(s.save_batch("a", &ops, Some(&pages), 2, &Unlimited).is_err());
    assert_eq!(s.pending_journal("a")?, baseline);
    assert!(s.list_canvases(&Unlimited)?[0].layout.is_none());
    assert_eq!(db.query_row("SELECT count(*) FROM canvas_element_rtree", [], |r| r.get::<_, i64>(0))?, 0);
    assert!(s.query_viewport("a", ALL)?.is_empty());
    db.execute_batch("DROP TRIGGER fail_layout")?;
    assert!(s.save_batch("a", &ops, Some(&layout(&[])), 2, &Unlimited).is_err());
    assert_eq!(s.save_batch("a", &ops, Some(&pages), 3, &Unlimited)?.applied, 1);
    assert_eq!(s.save_batch("a", &ops, Some(&pages), 4, &Unlimited)?.ignored, 1);
    assert_eq!(s.pending_journal("a")?, baseline + 2);
    assert_eq!(s.query_viewport("a", ALL)?.len(), 1);
    let info = &s.list_canvases(&Unlimited)?[0];
    assert_eq!(info.layout, Some(pages));
    assert_eq!(info.updated_at, 3);
    Ok(())
}

#[test]
fn library_survives_stale_layout_rename_and_reopen() -> Result<(), Box<dyn std::error::Error>> {
    use memokeep_storage::canvas_api::{handle, CanvasRequest};
    use serde_json::json;
    let (dir, mut db) = store();
    let create = |folder: &str| CanvasRequest::parse(json!({
        "op":"create", "canvasId":"a", "title":"旧名", "organization":{"folder":folder}
    }));
    assert!(handle(&mut db, create("../失败")?, &Unlimited, 1).is_err());
    handle(&mut db, create("学习")?, &Unlimited, 2)?;
    let mut stale = db.list_canvases(&Unlimited)?[0].layout.clone().ok_or("layout")?;
    assert_eq!(stale.extra["organization"]["folder"], "学习");
    stale.extra.insert("future".into(), json!(1));
    db.set_layout("a", &stale, 3, &Unlimited)?;
    let organize = CanvasRequest::parse(json!({
        "op":"organize", "canvasId":"a",
        "organization":{"folder":" 学习 / Kafka /", "tags":[" Log ", "log", "笔记"], "favorite":true}
    }))?;
    let moved = handle(&mut db, organize, &Unlimited, 4)?;
    assert_eq!(moved["future"], 1);
    assert_eq!(db.list_canvases(&Unlimited)?[0].updated_at, 3);
    stale.pages.push([1, 0]);
    let updated = db.set_layout("a", &stale, 5, &Unlimited)?;
    assert_eq!(updated.extra["organization"], moved["organization"]);
    db.rename_canvas("a", "新名")?;
    drop(db);
    let db = CanvasStore::open(&dir.path().join("canvas.sqlite"))?;
    let info = &db.list_canvases(&Unlimited)?[0];
    assert_eq!(info.title, "新名");
    let saved = info.layout.as_ref().ok_or("layout")?;
    assert_eq!(saved.pages, stale.pages);
    assert_eq!(saved.extra["organization"], json!({"folder":"学习/Kafka","tags":["Log","笔记"],"favorite":true}));
    Ok(())
}

#[test]
fn folder_rename_and_removal_preserve_boards_and_relative_paths() -> Result<(), Box<dyn std::error::Error>> {
    use memokeep_storage::canvas_api::{handle, CanvasRequest};
    use serde_json::json;
    let (dir, mut db) = store();
    for (id, folder) in [("a", "学习"), ("b", "学习/Kafka"), ("c", "学习笔记"), ("d", "学习"), ("e", "学习"), ("f", "")] {
        let create = CanvasRequest::parse(json!({
            "op":"create", "canvasId":id, "title":id,
            "organization":{"folder":folder,"tags":["笔记"],"favorite":true}
        }))?;
        handle(&mut db, create, &Unlimited, 1)?;
    }
    db.delete_canvas("e", 2)?;
    db.apply_ops("a", &[ElementOp::Add { element: stroke("s", 1., 2.) }], 3, &Unlimited)?;
    db.choose_writable(&["a".into(), "c".into(), "f".into()], &FreeQuota)?;
    let list = |db: &mut CanvasStore| handle(db, CanvasRequest::List, &FreeQuota, 4);
    let before = list(&mut db)?;
    let change = |from: &str, to: &str| CanvasRequest::parse(json!({"op":"moveFolder", "from":from, "to":to}));
    let baseline = db.pending_journal("a")?;
    assert_eq!(handle(&mut db, change("学习", "工作")?, &FreeQuota, 5)?, 3);
    let mut expected = before.clone();
    for (index, name) in [(0, "工作"), (1, "工作/Kafka"), (3, "工作")] {
        expected[index]["layout"]["organization"]["folder"] = json!(name);
    }
    assert_eq!(list(&mut db)?, expected);
    assert_eq!(db.pending_journal("a")?, baseline + 1);
    assert_eq!(handle(&mut db, change("工作", "")?, &FreeQuota, 6)?, 3);
    drop(db);
    let mut db = CanvasStore::open(&dir.path().join("canvas.sqlite"))?;
    for (index, name) in [(0, ""), (1, "Kafka"), (3, "")] {
        expected[index]["layout"]["organization"]["folder"] = json!(name);
    }
    assert_eq!(list(&mut db)?, expected);
    assert_eq!(db.pending_journal("a")?, baseline + 2);
    assert_eq!(ids(&db.query_viewport("a", ALL)?), ["s"]);
    Ok(())
}

#[test]
fn folder_conflicts_and_failed_writes_leave_layouts_and_journals_intact() -> Result<(), Box<dyn std::error::Error>> {
    use serde_json::json;
    let (dir, mut db) = store();
    for (id, folder) in [("a", "旧"), ("b", "旧/子"), ("c", "子"), ("d", "已有/子")] {
        let org = serde_json::from_value(json!({"folder":folder}))?;
        db.create_organized(id, id, None, Some(&org), 1, &Unlimited)?;
    }
    let before = serde_json::to_value(db.list_canvases(&Unlimited)?)?;
    let journal = db.pending_journal("a")?;
    assert_eq!(db.move_folder("空目录", "新", 2)?, 0);
    assert_eq!(db.move_folder("旧", "旧", 2)?, 0);
    for (from, to) in [("", "新"), ("旧", "/"), ("旧", ".."), ("旧", "旧/新"), ("旧", "子"),
                       ("旧", "已有"), ("旧", ""), ("旧", "1/2/3/4/5/6/7/8")] {
        assert!(db.move_folder(from, to, 2).is_err(), "{from} -> {to}");
    }
    let sql = rusqlite::Connection::open(dir.path().join("canvas.sqlite"))?;
    sql.execute_batch("CREATE TRIGGER fail_second BEFORE UPDATE OF layout ON canvas
                       WHEN OLD.canvas_id='b' BEGIN SELECT RAISE(ABORT, 'failure'); END;")?;
    assert!(db.move_folder("旧", "新", 3).is_err());
    assert_eq!(serde_json::to_value(db.list_canvases(&Unlimited)?)?, before);
    assert_eq!(db.pending_journal("a")?, journal);
    sql.execute_batch("DROP TRIGGER fail_second")?;
    assert_eq!(db.move_folder("旧", "新", 4)?, 2);
    Ok(())
}

#[test]
fn library_search_pages_filters_and_tracks_edits() -> Result<(), Box<dyn std::error::Error>> {
    use memokeep_storage::canvas_api::{handle, CanvasRequest};
    use serde_json::json;
    let (_dir, mut db) = store();
    db.create_canvas("a", "A", 1, &Unlimited)?;
    let note = |i: usize| {
        let mut e = stroke(&i.to_string(), 4300., -900.);
        e.kind = "note".into();
        e.payload = json!({"text":"学习 Kafka", "style":if i==0 {"textbox"} else {"plain"}}).to_string().into_bytes();
        e
    };
    let mut ops: Vec<_> = (0..52).map(|i| ElementOp::Add { element: note(i) }).collect();
    let mut ink = note(53);
    ink.kind = "stroke".into();
    ops.push(ElementOp::Add { element: ink });
    db.apply_ops("a", &ops, 2, &Unlimited)?;
    let search = |after: i64| CanvasRequest::parse(json!({"op":"searchNotes","query":"KAfka","after":after,"canvasIds":["a"]}));
    let page = handle(&mut db, search(0)?, &Unlimited, 3)?;
    assert_eq!(page.as_array().map(Vec::len), Some(51));
    assert_eq!(page[0]["kind"], "textbox");
    assert_eq!(page[0]["bounds"]["minX"], 4300.);
    assert_eq!(page[1]["kind"], "note");
    let more = handle(&mut db, search(page[49]["cursor"].as_i64().ok_or("cursor")?)?, &Unlimited, 3)?;
    assert_eq!(more.as_array().map(Vec::len), Some(2));
    assert_eq!(more[0]["elementId"], "50");
    assert!(db.search_notes("学习", 0, Some(&[]))?.is_empty());
    let mut updated = note(0);
    updated.payload = json!({"text":"更新"}).to_string().into_bytes();
    updated.version = "2@ipad".into();
    db.apply_ops("a", &[ElementOp::Update { element: updated }, ElementOp::Delete {
        element_id: "1".into(), version: "3@ipad".into()
    }], 4, &Unlimited)?;
    assert_eq!(db.search_notes("学习", 0, None)?.len(), 50);
    assert_eq!(db.search_notes("更新", 0, None)?.len(), 1);
    db.delete_canvas("a", 5)?;
    assert!(db.search_notes("学习", 0, None)?.is_empty());
    Ok(())
}

#[test]
fn independent_folder_upgrade_preserves_layout_and_does_not_rewrite_boards() -> Result<(),Box<dyn std::error::Error>> {
    use memokeep_storage::canvas::Folder;
    let (dir,mut db)=store();
    let org=serde_json::from_value(serde_json::json!({"folder":"研究/专题","tags":["笔记","主题"],"favorite":true}))?;
    db.create_organized("a","笔记",None,Some(&org),1,&Unlimited)?;
    db.create_canvas("b","无布局",2,&Unlimited)?;
    let before=serde_json::to_value(db.list_canvases(&Unlimited)?)?;
    db.upgrade_folders(&[Folder{path:"研究/空".into(),color:Some("blue".into())}])?;
    assert_eq!(serde_json::to_value(db.list_canvases(&Unlimited)?)?,before);
    let path=dir.path().join("canvas.sqlite");
    let conn=rusqlite::Connection::open(&path)?;
    conn.execute_batch("CREATE TRIGGER immutable BEFORE UPDATE ON canvas BEGIN SELECT RAISE(ABORT,'rewritten'); END;")?;
    assert_eq!(db.move_folder("研究","学习",3)?,1);
    assert!(db.folders()?.iter().any(|f| f.path=="学习/空" && f.color.as_deref()==Some("blue")));
    let id:String=conn.query_row("SELECT id FROM canvas_paths WHERE path='学习'",[],|r|r.get(0))?;
    db.organize("b",&org,5)?;
    assert!(db.move_folder("学习","研究",6).is_err());
    assert_eq!(conn.query_row("SELECT id FROM canvas_paths WHERE path='学习'",[],|r|r.get::<_,String>(0))?,id);
    drop(db);
    let db=CanvasStore::open(&path)?;
    let rows=db.list_canvases(&Unlimited)?;
    assert_eq!(rows[0].canvas_id,"b");
    assert_eq!(rows[1].layout.as_ref().ok_or("missing layout")?.extra["organization"]["folder"],"学习/专题");
    Ok(())
}
