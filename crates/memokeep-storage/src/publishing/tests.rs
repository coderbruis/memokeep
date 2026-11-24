use super::*;
use serde_json::json;
use std::{hint::black_box, time::Instant};

// Pre-indexing projection retained only as a regression and performance reference.
fn legacy_outputs(data: &Fields) -> Vec<Output<'_>> {
    fn legacy_folder(data: &Fields, collection: &str, id: &str) -> PathBuf {
        let by_id = rows(data, collection)
            .map(|row| (text(row, "id"), row))
            .collect();
        folder_path(&by_id, id)
    }
    let mut result = Vec::new();
    for document in rows(data, "documents") {
        let library_id = text(document, "knowledgeBaseId");
        if !rows(data, "knowledgeBases").any(|library| text(library, "id") == library_id) {
            continue;
        }
        let relative = Path::new("知识库")
            .join(legacy_folder(data, "knowledgeBases", library_id))
            .join(output_name(
                text(document, "title"),
                text(document, "id"),
                document,
            ));
        result.push(Output {
            key: format!("document:{}", text(document, "id")),
            relative: relative.to_string_lossy().into_owned(),
            document,
        });
    }
    for notebook in rows(data, "cardNotebooks") {
        let source_id = text(notebook, "sourceDocumentId");
        let Some(document) = rows(data, "documents")
            .chain(rows(data, "cardDocuments"))
            .find(|row| text(row, "id") == source_id)
        else {
            continue;
        };
        let title = notebook["name"]
            .as_str()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| text(document, "title"));
        let relative = Path::new("记忆卡片")
            .join(legacy_folder(
                data,
                "cardFolders",
                text(notebook, "folderId"),
            ))
            .join(output_name(title, text(notebook, "id"), document));
        result.push(Output {
            key: format!("notebook:{}", text(notebook, "id")),
            relative: relative.to_string_lossy().into_owned(),
            document,
        });
    }
    result
}

fn assert_same_projection(data: &Fields) {
    let previous = legacy_outputs(data);
    let current = outputs(data);
    assert_eq!(previous.len(), current.len());
    for (before, after) in previous.iter().zip(&current) {
        assert_eq!(before.key, after.key);
        assert_eq!(before.relative, after.relative);
        assert!(std::ptr::eq(before.document, after.document));
    }
}

#[test]
fn projection_indexes_preserve_duplicate_precedence_missing_links_and_cycles(
) -> Result<(), Box<dyn std::error::Error>> {
    let data: Fields = serde_json::from_value(json!({
        "knowledgeBases": [
            {"id":"root","name":"旧目录"}, {"id":"root","name":"新目录"},
            {"id":"a","name":"A","parentId":"b"}, {"id":"b","name":"B","parentId":"a"}
        ],
        "cardFolders": [{"id":"folder","name":"旧卡片目录"},{"id":"folder","name":"新卡片目录"}],
        "documents": [
            {"id":"same","title":"first","content":"first source","knowledgeBaseId":"root"},
            {"id":"same","title":"later","content":"later source","knowledgeBaseId":"a"},
            {"id":"orphan","knowledgeBaseId":"missing"}, {"id":"empty-library"}
        ],
        "cardDocuments": [
            {"id":"same","content":"card source"}, {"id":"card-only","content":"card-only source"}
        ],
        "cardNotebooks": [
            {"id":"linked","sourceDocumentId":"same","folderId":"folder"},
            {"id":"card","sourceDocumentId":"card-only","folderId":"missing"},
            {"id":"missing","sourceDocumentId":"missing"}
        ]
    }))?;
    assert_same_projection(&data);
    let result = outputs(&data);
    assert_eq!(result.len(), 4);
    assert!(result[0].relative.starts_with("知识库/新目录/"));
    assert!(result[1].relative.starts_with("知识库/B/A/"));
    assert_eq!(result[2].document["content"], "first source");
    assert!(result[2].relative.starts_with("记忆卡片/新卡片目录/"));
    assert_eq!(result[3].document["content"], "card-only source");
    assert_same_projection(&Fields::new());
    Ok(())
}

#[test]
#[ignore = "explicit synthetic 1k/10k publishing projection benchmark"]
fn synthetic_publishing_projection_benchmark() -> Result<(), Box<dyn std::error::Error>> {
    for count in [1000usize, 10000] {
        let folders = count / 10;
        let data: Fields = serde_json::from_value(json!({
            "knowledgeBases": (0..folders).map(|id| json!({"id":format!("folder-{id}"),"name":format!("Folder {id}")})).collect::<Vec<_>>(),
            "cardFolders": (0..folders).map(|id| json!({"id":format!("folder-{id}"),"name":format!("Folder {id}")})).collect::<Vec<_>>(),
            "documents": (0..count).map(|id| json!({"id":format!("note-{id}"),"title":format!("Note {id}"),"content":"synthetic","knowledgeBaseId":format!("folder-{}",id%folders)})).collect::<Vec<_>>(),
            "cardNotebooks": (0..count).map(|id| json!({"id":format!("book-{id}"),"sourceDocumentId":format!("note-{id}"),"folderId":format!("folder-{}",id%folders)})).collect::<Vec<_>>()
        }))?;
        assert_same_projection(&data);
        let mut measured = BTreeMap::new();
        for (name, project) in [
            (
                "beforeMedianUs",
                legacy_outputs as fn(&Fields) -> Vec<Output<'_>>,
            ),
            ("afterMedianUs", outputs as fn(&Fields) -> Vec<Output<'_>>),
        ] {
            let mut elapsed = Vec::new();
            for _ in 0..3 {
                let started = Instant::now();
                let result = black_box(project(black_box(&data)));
                elapsed.push(started.elapsed().as_micros());
                assert_eq!(result.len(), count * 2);
            }
            elapsed.sort_unstable();
            measured.insert(name, elapsed[1]);
        }
        println!(
            "{}",
            json!({"benchmark":"publishing-projection","notes":count,"notebooks":count,"folders":folders,"samples":3,
            "scope":"Synthetic output path/source projection only; excludes SQLite, rendering and filesystem I/O.","results":measured})
        );
    }
    Ok(())
}
