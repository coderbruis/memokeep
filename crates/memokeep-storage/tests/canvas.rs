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
    assert_eq!(s.pending_journal("c").unwrap_or(-1), 2);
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
    CanvasPaper { kind: PaperKind::Grid, background: background.into(), guide: "#c9cdd3".into(), spacing: 24 }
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
    let dots = CanvasPaper { kind: PaperKind::Dots, background: "#1f2125".into(), guide: "#5b5f66".into(), spacing: 16 };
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
}
