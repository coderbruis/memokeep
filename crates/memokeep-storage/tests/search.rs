use std::error::Error;

use memokeep_storage::{initialize, search, write, Fields, StorageError};
use serde_json::json;

fn note(id: &str, title: &str, text: &str) -> search::Entry {
    search::Entry {
        kind: "note".into(),
        id: id.into(),
        title: title.into(),
        text: text.into(),
        normalized_title: title.to_lowercase(),
        normalized_body: format!("{title} {text}").to_lowercase(),
        label: "笔记".into(),
        path: String::new(),
        excerpt: None,
    }
}

#[test]
fn index_is_revision_checked_and_updates_chinese_matches() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("store.sqlite");
    initialize(&path)?;
    let one = Fields::from_iter([("documents".into(), json!([{"id":"a"},{"id":"b"}]))]);
    let revision = write(&path, "desktop", 0, &one)?;
    assert!(search::query(&path, &["事务".into()])?.is_none());
    search::update(
        &path,
        revision,
        &[
            note("a", "事务", "数据库事务隔离"),
            note("b", "数据库", "事务日记"),
        ],
    )?;
    let exact = search::query(&path, &["事务".into()])?.ok_or("index missing")?;
    assert_eq!(
        exact.iter().map(|row| row.id.as_str()).collect::<Vec<_>>(),
        ["a", "b"]
    );
    assert_eq!(
        search::query(&path, &["事务隔离".into()])?
            .ok_or("index missing")?
            .len(),
        1
    );

    let two = Fields::from_iter([("documents".into(), json!([{"id":"b","modified":true}]))]);
    let next = write(&path, "desktop", revision, &two)?;
    assert!(matches!(
        search::update(&path, revision, &[]),
        Err(StorageError::StaleRevision)
    ));
    search::update(&path, next, &[note("b", "数据库", "事务恢复")])?;
    assert!(search::query(&path, &["事务隔离".into()])?
        .ok_or("index missing")?
        .is_empty());
    assert_eq!(
        search::query(&path, &["事务恢复".into(), "数据库".into()])?
            .ok_or("index missing")?
            .len(),
        1
    );
    Ok(())
}

#[test]
fn incremental_terms_are_exact_revision_bound_and_rebuild_on_title_change(
) -> Result<(), Box<dyn Error>> {
    use memokeep_storage::records::{self, CollectionPatch, RecordChange};
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("search.sqlite");
    initialize(&path)?;
    let revision = write(
        &path,
        "desktop",
        0,
        &Fields::from_iter([(
            "documents".into(),
            json!([{"id":"a","title":"甲"},{"id":"b","title":"乙"}]),
        )]),
    )?;
    let rev = records::activate(&path, "desktop", revision)?;
    search::update(
        &path,
        rev,
        &[note("a", "甲", "事务"), note("b", "乙", "事 务 原子")],
    )?;
    let save = |rev, title: &str, body: &str| {
        records::write(
            &path,
            "desktop",
            rev,
            &[CollectionPatch {
                field: "documents".into(),
                changes: vec![RecordChange {
                    id: "a".into(),
                    value: Some(json!({"id":"a","title":title,"content":body})),
                }],
            }],
            &Fields::new(),
            &[],
        )
    };
    let rev = save(rev, "甲", "并发")?;
    let rev = save(rev, "甲", "原子操作")?;
    let pending = search::pending(&path)?.ok_or("missing delta")?;
    assert_eq!(
        pending["data"]["documents"],
        json!([{"id":"a","title":"甲","content":"原子操作"}])
    );
    assert!(matches!(
        search::update_delta(&path, rev - 1, &[]),
        Err(StorageError::StaleRevision)
    ));
    assert!(search::update_delta(&path, rev, &[]).is_err());
    assert!(search::query(&path, &["事务".into()])?.is_none());
    search::update_delta(&path, rev, &[note("a", "甲", "原子操作")])?;
    for (terms, count) in [
        (vec!["事务"], 0),
        (vec!["原子"], 2),
        (vec!["原子", "操作"], 1),
        (vec!["事"], 1),
        (vec!["子操"], 1),
    ] {
        let terms = terms.into_iter().map(str::to_owned).collect::<Vec<_>>();
        assert_eq!(
            search::query(&path, &terms)?.ok_or("missing index")?.len(),
            count
        );
    }
    save(rev, "改名", "新内容")?;
    assert!(search::pending(&path)?.is_none());
    assert!(search::query(&path, &["原子".into()])?.is_none());
    Ok(())
}
