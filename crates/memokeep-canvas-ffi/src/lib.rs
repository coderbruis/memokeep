//! 画布存储的 C 接口，给 iOS（以及以后的 Android）原生层调用，规则仍只在 `memokeep-storage` 里实现一份。
//!
//! - 一个入口 [`mk_canvas_call`]：请求、结果都是 JSON，笔画二进制用 base64，和桌面 Tauri 命令的格式一致。
//! - 任何错误（包括 Rust panic）都变成 `{"ok":false,"code","message"}` 返回，不让 App 崩溃。
//! - 同一路径的库只打开一次，之后复用连接；调用方（原生层）在后台串行队列里调用。
//! - 可写画布数量默认按免费版；只有原生层校验 Pro 权益后能调用 [`mk_canvas_set_unlimited`] 放开，网页改不了。
//!
//! 请求（`op` 字段）：
//! - `list` → `CanvasInfo[]`
//! - `create { canvasId, title, paper? }`
//! - `setPaper { canvasId, paper }` → 规范化后的 paper
//! - `delete { canvasId }`
//! - `chooseWritable { canvasIds }`
//! - `rename { canvasId, title }` → 规范化后的名称
//! - `apply { canvasId, ops }` → `{ applied, ignored }`；ops 同桌面：`{op:"add"|"update", element}` / `{op:"delete", elementId, version}`
//! - `query { canvasId, bounds }` → 元素数组（payload 为 base64）

// C 接口必须用裸指针，只在本 crate 放开 unsafe；每处都有说明。
#![allow(unsafe_code)]
// C 调用方不认 Rust 的 unsafe 标记；指针要求写在头文件和各函数的 SAFETY 说明里。
#![allow(clippy::not_unsafe_ptr_arg_deref)]

use std::collections::HashMap;
use std::ffi::{c_char, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use memokeep_storage::canvas::{Bounds, CanvasError, CanvasPaper, CanvasQuota, CanvasStore, Element, ElementOp, FreeQuota};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

static UNLIMITED: AtomicBool = AtomicBool::new(false);

fn stores() -> &'static Mutex<HashMap<PathBuf, CanvasStore>> {
    static STORES: OnceLock<Mutex<HashMap<PathBuf, CanvasStore>>> = OnceLock::new();
    STORES.get_or_init(|| Mutex::new(HashMap::new()))
}

struct Unlimited;
impl CanvasQuota for Unlimited {
    fn writable_limit(&self) -> Option<usize> {
        None
    }
}

fn quota() -> &'static dyn CanvasQuota {
    if UNLIMITED.load(Ordering::Relaxed) {
        &Unlimited
    } else {
        &FreeQuota
    }
}

/// 出错时返回给网页的代码，与桌面 Tauri 命令一致（编辑器按代码决定是否重试）。
struct Failure {
    code: &'static str,
    message: String,
}

impl From<CanvasError> for Failure {
    fn from(error: CanvasError) -> Self {
        let code = match &error {
            CanvasError::InvalidElement(_) | CanvasError::InvalidTitle { .. } | CanvasError::InvalidPaper(_) => "INVALID_DATA",
            CanvasError::QuotaExceeded { .. } => "CANVAS_QUOTA",
            CanvasError::ReadOnly { .. } => "CANVAS_READ_ONLY",
            CanvasError::CanvasNotFound => "NOT_FOUND",
            _ => "STORAGE_FAILURE",
        };
        Self { code, message: error.to_string() }
    }
}

fn invalid(message: impl Into<String>) -> Failure {
    Failure { code: "INVALID_DATA", message: message.into() }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WireElement {
    element_id: String,
    kind: String,
    z: String,
    bounds: Bounds,
    payload: String,
    version: String,
}

impl WireElement {
    fn decode(self) -> Result<Element, Failure> {
        Ok(Element {
            payload: STANDARD.decode(self.payload).map_err(|_| invalid("画布元素内容无效"))?,
            element_id: self.element_id,
            kind: self.kind,
            z: self.z,
            bounds: self.bounds,
            version: self.version,
        })
    }

    fn encode(element: Element) -> Self {
        Self {
            payload: STANDARD.encode(&element.payload),
            element_id: element.element_id,
            kind: element.kind,
            z: element.z,
            bounds: element.bounds,
            version: element.version,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum WireOp {
    Add { element: WireElement },
    Update { element: WireElement },
    #[serde(rename_all = "camelCase")]
    Delete { element_id: String, version: String },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Request {
    List,
    #[serde(rename_all = "camelCase")]
    Create { canvas_id: String, title: String, paper: Option<CanvasPaper> },
    #[serde(rename_all = "camelCase")]
    SetPaper { canvas_id: String, paper: CanvasPaper },
    #[serde(rename_all = "camelCase")]
    Delete { canvas_id: String },
    #[serde(rename_all = "camelCase")]
    ChooseWritable { canvas_ids: Vec<String> },
    #[serde(rename_all = "camelCase")]
    Rename { canvas_id: String, title: String },
    #[serde(rename_all = "camelCase")]
    Apply { canvas_id: String, ops: Vec<WireOp> },
    #[serde(rename_all = "camelCase")]
    Query { canvas_id: String, bounds: Bounds },
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn to_value<T: Serialize>(value: T) -> Result<Value, Failure> {
    serde_json::to_value(value).map_err(|e| Failure { code: "STORAGE_FAILURE", message: e.to_string() })
}

fn run(store: &mut CanvasStore, request: Request) -> Result<Value, Failure> {
    let quota = quota();
    match request {
        Request::List => to_value(store.list_canvases(quota)?),
        Request::Create { canvas_id, title, paper } => {
            store.create_canvas_with_paper(&canvas_id, &title, paper.as_ref(), now_ms(), quota)?;
            Ok(Value::Null)
        }
        Request::SetPaper { canvas_id, paper } => to_value(store.set_paper(&canvas_id, &paper)?),
        Request::Delete { canvas_id } => {
            store.delete_canvas(&canvas_id, now_ms())?;
            Ok(Value::Null)
        }
        Request::ChooseWritable { canvas_ids } => {
            store.choose_writable(&canvas_ids, quota)?;
            Ok(Value::Null)
        }
        Request::Rename { canvas_id, title } => to_value(store.rename_canvas(&canvas_id, &title)?),
        Request::Apply { canvas_id, ops } => {
            let ops = ops
                .into_iter()
                .map(|op| {
                    Ok(match op {
                        WireOp::Add { element } => ElementOp::Add { element: element.decode()? },
                        WireOp::Update { element } => ElementOp::Update { element: element.decode()? },
                        WireOp::Delete { element_id, version } => ElementOp::Delete { element_id, version },
                    })
                })
                .collect::<Result<Vec<_>, Failure>>()?;
            to_value(store.apply_ops(&canvas_id, &ops, now_ms(), quota)?)
        }
        Request::Query { canvas_id, bounds } => {
            to_value(store.query_viewport(&canvas_id, bounds)?.into_iter().map(WireElement::encode).collect::<Vec<_>>())
        }
    }
}

/// 处理一条 JSON 请求，返回 JSON 结果（供测试和其他 Rust 调用方直接使用）。
pub fn call(db_path: &Path, request: &str) -> String {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<Value, Failure> {
        let request: Request = serde_json::from_str(request).map_err(|e| invalid(format!("请求格式无效：{e}")))?;
        let mut stores = stores().lock().map_err(|_| Failure { code: "STORAGE_FAILURE", message: "画布存储已损坏，请重启 App".into() })?;
        if !stores.contains_key(db_path) {
            let store = CanvasStore::open(db_path)?;
            stores.insert(db_path.to_path_buf(), store);
        }
        let store = stores.get_mut(db_path).ok_or_else(|| Failure { code: "STORAGE_FAILURE", message: "画布数据库未打开".into() })?;
        run(store, request)
    }));
    let reply = match result {
        Ok(Ok(value)) => json!({ "ok": true, "value": value }),
        Ok(Err(f)) => json!({ "ok": false, "code": f.code, "message": f.message }),
        Err(_) => json!({ "ok": false, "code": "STORAGE_FAILURE", "message": "画布存储意外出错" }),
    };
    reply.to_string()
}

fn c_str<'a>(value: *const c_char) -> Option<&'a str> {
    if value.is_null() {
        return None;
    }
    // SAFETY: 调用方保证非空指针指向以 NUL 结尾、在本次调用期间有效的字符串。
    unsafe { CStr::from_ptr(value) }.to_str().ok()
}

fn into_c(value: String) -> *mut c_char {
    // JSON 里不会有 NUL；万一有，返回一条固定的错误。
    CString::new(value)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"code":"STORAGE_FAILURE","message":"结果编码失败"}"#).unwrap_or_default())
        .into_raw()
}

/// 见 `include/memokeep_canvas.h`。
#[no_mangle]
pub extern "C" fn mk_canvas_call(db_path: *const c_char, request: *const c_char) -> *mut c_char {
    let reply = match (c_str(db_path), c_str(request)) {
        (Some(path), Some(request)) => call(Path::new(path), request),
        _ => json!({ "ok": false, "code": "INVALID_DATA", "message": "路径或请求不是有效的 UTF-8 字符串" }).to_string(),
    };
    into_c(reply)
}

#[no_mangle]
pub extern "C" fn mk_canvas_set_unlimited(unlimited: bool) {
    UNLIMITED.store(unlimited, Ordering::Relaxed);
}

#[no_mangle]
pub extern "C" fn mk_canvas_close(db_path: *const c_char) {
    if let (Some(path), Ok(mut stores)) = (c_str(db_path), stores().lock()) {
        stores.remove(Path::new(path));
    }
}

#[no_mangle]
pub extern "C" fn mk_canvas_free(value: *mut c_char) {
    if value.is_null() {
        return;
    }
    // SAFETY: 只接受 mk_canvas_call 返回、尚未释放的指针（由 CString::into_raw 产生）。
    drop(unsafe { CString::from_raw(value) });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(path: &Path, request: Value) -> Value {
        serde_json::from_str(&call(path, &request.to_string())).unwrap_or(Value::Null)
    }

    #[test]
    fn round_trip_and_errors() {
        let dir = tempfile::tempdir().unwrap_or_else(|_| panic!("tempdir"));
        let db = dir.path().join("canvas.sqlite3");
        let created = ask(&db, json!({ "op": "create", "canvasId": "c1", "title": "第一张" }));
        assert_eq!(created["ok"], true, "{created}");
        let element = json!({ "elementId": "e1", "kind": "stroke", "z": "a0", "bounds": { "minX": 0.0, "minY": 0.0, "maxX": 10.0, "maxY": 10.0 }, "payload": STANDARD.encode([1u8, 2, 3]), "version": "1" });
        let applied = ask(&db, json!({ "op": "apply", "canvasId": "c1", "ops": [{ "op": "add", "element": element }] }));
        assert_eq!(applied["value"]["applied"], 1, "{applied}");
        let found = ask(&db, json!({ "op": "query", "canvasId": "c1", "bounds": { "minX": -5.0, "minY": -5.0, "maxX": 5.0, "maxY": 5.0 } }));
        assert_eq!(found["value"][0]["payload"], STANDARD.encode([1u8, 2, 3]), "{found}");
        let list = ask(&db, json!({ "op": "list" }));
        assert_eq!(list["value"][0]["title"], "第一张");
        // 免费版第 4 张被拒，返回代码而不是崩溃。
        for i in 2..=3 {
            assert_eq!(ask(&db, json!({ "op": "create", "canvasId": format!("c{i}"), "title": "x" }))["ok"], true);
        }
        let over = ask(&db, json!({ "op": "create", "canvasId": "c4", "title": "x" }));
        assert_eq!(over["code"], "CANVAS_QUOTA", "{over}");
        assert_eq!(ask(&db, json!({ "op": "rename", "canvasId": "nope", "title": "x" }))["code"], "NOT_FOUND");
        assert_eq!(ask(&db, json!({ "op": "bogus" }))["code"], "INVALID_DATA");
    }

    #[test]
    fn c_abi_returns_json_and_frees() {
        let dir = tempfile::tempdir().unwrap_or_else(|_| panic!("tempdir"));
        let path = CString::new(dir.path().join("c.sqlite3").to_string_lossy().as_bytes()).unwrap_or_default();
        let request = CString::new(r#"{"op":"list"}"#).unwrap_or_default();
        let reply = mk_canvas_call(path.as_ptr(), request.as_ptr());
        let text = c_str(reply).unwrap_or("").to_string();
        mk_canvas_free(reply);
        assert_eq!(text, r#"{"ok":true,"value":[]}"#);
        let bad = mk_canvas_call(std::ptr::null(), request.as_ptr());
        assert!(c_str(bad).unwrap_or("").contains("INVALID_DATA"));
        mk_canvas_free(bad);
    }
}
