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
//! - `setLayout { canvasId, layout }` → 保存后的布局（页面与定位点）
//! - `delete { canvasId }`
//! - `chooseWritable { canvasIds }`
//! - `rename { canvasId, title }` → 规范化后的名称
//! - `saveBatch { canvasId, ops, layout? }` → 同一事务提交元素与布局。
//! - `apply { canvasId, ops }` → `{ applied, ignored }`；ops 同桌面：`{op:"add"|"update", element}` / `{op:"delete", elementId, version}`
//! - `query { canvasId, bounds }` → 元素数组（payload 为 base64）
//! - `putAsset { data }`（图片 base64）→ `{ assetId, mime, size }`
//! - `getAsset { assetId }` → `{ assetId, mime, data }`（base64），不存在时为 null
//! - `purgeAssets` → 回收的图片资源个数
//! - `meta` → `{ deviceId, workspaceId, previousWorkspaceId? }`
//! - `adopt { from }`（带 `workspaceId` 为新工作空间）：库当前绑定在 `from` 时改绑到新工作空间，用于手机配对后并入未配对时的画布
//!
//! 任何请求都可以带 `workspaceId`：库第一次见到时绑定，之后别的工作空间来访问会被拒绝（`WORKSPACE_MISMATCH`）。
//! 原生层按工作空间把库放在不同目录，这一检查防止路径算错时把画布混到别的工作空间。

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

use memokeep_storage::canvas::{CanvasError, CanvasQuota, CanvasStore, FreeQuota};
use memokeep_storage::canvas_api::{handle, CanvasRequest};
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

/// 出错时返回给网页的代码（与桌面一致，见 [`CanvasError::code`]）。
struct Failure {
    code: &'static str,
    message: String,
}

impl From<CanvasError> for Failure {
    fn from(error: CanvasError) -> Self {
        Self { code: error.code(), message: error.to_string() }
    }
}

fn invalid(message: impl Into<String>) -> Failure {
    Failure { code: "INVALID_DATA", message: message.into() }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// 处理一条 JSON 请求，返回 JSON 结果（供测试和其他 Rust 调用方直接使用）。
pub fn call(db_path: &Path, request: &str) -> String {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<Value, Failure> {
        let raw: Value = serde_json::from_str(request).map_err(|e| invalid(format!("请求格式无效：{e}")))?;
        let workspace = match raw.get("workspaceId") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) if !id.is_empty() => Some(id.clone()),
            Some(_) => return Err(invalid("workspaceId 无效")),
        };
        // adopt 涉及库和工作空间的绑定，只在这里处理；其余请求交给存储层的统一入口。
        let adopt_from = if raw.get("op").and_then(Value::as_str) == Some("adopt") {
            Some(raw.get("from").and_then(Value::as_str).ok_or_else(|| invalid("缺少 from"))?.to_owned())
        } else {
            None
        };
        let mut stores = stores().lock().map_err(|_| Failure { code: "STORAGE_FAILURE", message: "画布存储已损坏，请重启 App".into() })?;
        if !stores.contains_key(db_path) {
            let store = CanvasStore::open(db_path)?;
            stores.insert(db_path.to_path_buf(), store);
        }
        let store = stores.get_mut(db_path).ok_or_else(|| Failure { code: "STORAGE_FAILURE", message: "画布数据库未打开".into() })?;
        if let Some(from) = adopt_from {
            let to = workspace.ok_or_else(|| invalid("缺少 workspaceId"))?;
            store.rebind_workspace(&from, &to)?;
            return Ok(Value::Null);
        }
        if let Some(workspace) = workspace { store.bind_workspace(&workspace)?; }
        let mut request = raw;
        if let Some(map) = request.as_object_mut() { map.remove("workspaceId"); }
        Ok(handle(store, CanvasRequest::parse(request)?, quota(), now_ms())?)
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
    use base64::{engine::general_purpose::STANDARD, Engine as _};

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
        let saved = ask(&db, json!({"op":"saveBatch","canvasId":"c1","ops":[{"op":"add","element":element}],"layout":{"pages":[[0,0],[1,0]],"anchors":[]}}));
        assert_eq!(saved["value"]["ignored"], 1, "{saved}");
        let found = ask(&db, json!({ "op": "query", "canvasId": "c1", "bounds": { "minX": -5.0, "minY": -5.0, "maxX": 5.0, "maxY": 5.0 } }));
        assert_eq!(found["value"][0]["payload"], STANDARD.encode([1u8, 2, 3]), "{found}");
        let list = ask(&db, json!({ "op": "list" }));
        assert_eq!(list["value"][0]["title"], "第一张");
        assert_eq!(list["value"][0]["layout"]["pages"], json!([[0,0],[1,0]]));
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
    fn workspace_binding_and_meta() {
        let dir = tempfile::tempdir().unwrap_or_else(|_| panic!("tempdir"));
        let db = dir.path().join("canvas.sqlite3");
        assert_eq!(ask(&db, json!({ "op": "list", "workspaceId": "ws-a" }))["ok"], true);
        let meta = ask(&db, json!({ "op": "meta" }));
        assert_eq!(meta["value"]["workspaceId"], "ws-a", "{meta}");
        assert!(meta["value"]["deviceId"].as_str().is_some_and(|d| !d.is_empty()));
        assert_eq!(ask(&db, json!({ "op": "list", "workspaceId": "ws-b" }))["code"], "WORKSPACE_MISMATCH");
        assert_eq!(ask(&db, json!({ "op": "list", "workspaceId": 3 }))["code"], "INVALID_DATA");
        assert_eq!(ask(&db, json!({ "op": "adopt", "from": "ws-x", "workspaceId": "ws-b" }))["code"], "WORKSPACE_MISMATCH");
        assert_eq!(ask(&db, json!({ "op": "adopt", "from": "ws-a", "workspaceId": "ws-b" }))["ok"], true);
        assert_eq!(ask(&db, json!({ "op": "list", "workspaceId": "ws-b" }))["ok"], true);
    }

    #[test]
    fn adoption_preserves_draft_identity_after_reopen() {
        let dir = tempfile::tempdir().unwrap_or_else(|_| panic!("tempdir"));
        let db = dir.path().join("canvas.sqlite3");
        let original = ask(&db, json!({"op":"meta","workspaceId":"unpaired"}));
        assert!(original["value"]["previousWorkspaceId"].is_null());
        let bad = ask(&db, json!({"op":"adopt","from":"other","workspaceId":"paired"}));
        assert_eq!(bad["code"], "WORKSPACE_MISMATCH");
        assert_eq!(ask(&db, json!({"op":"meta"})), original);
        assert_eq!(ask(&db, json!({"op":"adopt","from":"unpaired","workspaceId":"paired"}))["ok"], true);
        let path = CString::new(db.to_string_lossy().as_bytes()).unwrap_or_default();
        mk_canvas_close(path.as_ptr());
        let paired = ask(&db, json!({"op":"meta","workspaceId":"paired"}));
        assert_eq!(paired["value"]["previousWorkspaceId"], "unpaired");
        assert_eq!(paired["value"]["workspaceId"], "paired");
        assert_eq!(paired["value"]["deviceId"], original["value"]["deviceId"]);
        assert_eq!(ask(&db, json!({"op":"meta","workspaceId":"unpaired"}))["code"], "WORKSPACE_MISMATCH");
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
