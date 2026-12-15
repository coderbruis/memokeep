//! 无限画布的桌面命令：网页经这些命令读写工作空间目录下的 `canvas.sqlite3`。
//!
//! - 画布库与业务库分开，连接常驻（打开一次），所有读写在阻塞线程里排队执行。
//! - 可写画布数量在这里（Rust 写入入口）校验：默认免费版 3 张；Pro 在权益校验通过后
//!   `manage` 一个 [`DesktopCanvasQuota`] 替换。
//! - 元素内容（笔画二进制）以 base64 传给网页，避免 JSON 数字数组的体积和解析开销。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use memokeep_storage::canvas::{
    ApplyReport, Bounds, CanvasError, CanvasInfo, CanvasQuota, CanvasStore, Element, ElementOp, FreeQuota,
};
use serde::{Deserialize, Serialize, Serializer};
use tauri::{Manager, Runtime, WebviewWindow};
use thiserror::Error;

/// 可写画布数量的来源；不 `manage` 时按免费版处理。
pub struct DesktopCanvasQuota(pub Arc<dyn CanvasQuota + Send + Sync>);

pub(crate) struct CanvasDatabase {
    path: PathBuf,
    store: Mutex<Option<CanvasStore>>,
}

impl CanvasDatabase {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self { path, store: Mutex::new(None) }
    }

    /// 在已打开的连接上执行；第一次使用时打开（失败下次再试）。
    fn with<T>(&self, run: impl FnOnce(&mut CanvasStore) -> Result<T, CanvasError>) -> Result<T, CanvasCommandError> {
        let mut guard = self.store.lock().map_err(|_| CanvasCommandError::Worker)?;
        if guard.is_none() {
            *guard = Some(CanvasStore::open(&self.path)?);
        }
        match guard.as_mut() {
            Some(store) => Ok(run(store)?),
            None => Err(CanvasCommandError::Worker),
        }
    }
}

#[derive(Debug, Error)]
pub(crate) enum CanvasCommandError {
    #[error("此页面无权访问画布")]
    Permission,
    #[error("画布任务意外停止")]
    Worker,
    #[error("画布元素内容无效")]
    InvalidPayload,
    #[error(transparent)]
    Canvas(#[from] CanvasError),
}

impl Serialize for CanvasCommandError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Reply<'a> {
            code: &'a str,
            message: String,
        }
        let code = match self {
            Self::Permission => "PERMISSION_DENIED",
            Self::InvalidPayload | Self::Canvas(CanvasError::InvalidElement(_)) => "INVALID_DATA",
            Self::Canvas(CanvasError::QuotaExceeded { .. }) => "CANVAS_QUOTA",
            Self::Canvas(CanvasError::ReadOnly { .. }) => "CANVAS_READ_ONLY",
            Self::Canvas(CanvasError::CanvasNotFound) => "NOT_FOUND",
            Self::Worker | Self::Canvas(_) => "STORAGE_FAILURE",
        };
        Reply { code, message: self.to_string() }.serialize(serializer)
    }
}

/// 网页看到的元素：内容为 base64。
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WireElement {
    element_id: String,
    kind: String,
    z: String,
    bounds: Bounds,
    payload: String,
    version: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum WireOp {
    Add { element: WireElement },
    Update { element: WireElement },
    #[serde(rename_all = "camelCase")]
    Delete { element_id: String, version: String },
}

impl WireElement {
    fn decode(self) -> Result<Element, CanvasCommandError> {
        Ok(Element {
            element_id: self.element_id,
            kind: self.kind,
            z: self.z,
            bounds: self.bounds,
            payload: STANDARD.decode(self.payload).map_err(|_| CanvasCommandError::InvalidPayload)?,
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

impl WireOp {
    fn decode(self) -> Result<ElementOp, CanvasCommandError> {
        Ok(match self {
            Self::Add { element } => ElementOp::Add { element: element.decode()? },
            Self::Update { element } => ElementOp::Update { element: element.decode()? },
            Self::Delete { element_id, version } => ElementOp::Delete { element_id, version },
        })
    }
}

/// 只有主窗口能读写画布。
fn check<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), CanvasCommandError> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err(CanvasCommandError::Permission)
    }
}

fn quota<R: Runtime>(window: &WebviewWindow<R>) -> Arc<dyn CanvasQuota + Send + Sync> {
    window
        .try_state::<DesktopCanvasQuota>()
        .map(|quota| Arc::clone(&quota.0))
        .unwrap_or_else(|| Arc::new(FreeQuota))
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// 在阻塞线程里执行一次画布操作。
async fn blocking<R: Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    run: impl FnOnce(&mut CanvasStore, &dyn CanvasQuota) -> Result<T, CanvasError> + Send + 'static,
) -> Result<T, CanvasCommandError> {
    check(window)?;
    let database = window.state::<Arc<CanvasDatabase>>().inner().clone();
    let quota = quota(window);
    tauri::async_runtime::spawn_blocking(move || database.with(|store| run(store, quota.as_ref())))
        .await
        .map_err(|_| CanvasCommandError::Worker)?
}

#[tauri::command]
pub(crate) async fn canvas_list<R: Runtime>(window: WebviewWindow<R>) -> Result<Vec<CanvasInfo>, CanvasCommandError> {
    blocking(&window, |store, quota| store.list_canvases(quota)).await
}

#[tauri::command]
pub(crate) async fn canvas_create<R: Runtime>(
    window: WebviewWindow<R>,
    canvas_id: String,
    title: String,
) -> Result<(), CanvasCommandError> {
    blocking(&window, move |store, quota| store.create_canvas(&canvas_id, &title, now(), quota)).await
}

#[tauri::command]
pub(crate) async fn canvas_delete<R: Runtime>(window: WebviewWindow<R>, canvas_id: String) -> Result<(), CanvasCommandError> {
    blocking(&window, move |store, _| store.delete_canvas(&canvas_id, now())).await
}

#[tauri::command]
pub(crate) async fn canvas_choose_writable<R: Runtime>(
    window: WebviewWindow<R>,
    canvas_ids: Vec<String>,
) -> Result<(), CanvasCommandError> {
    blocking(&window, move |store, quota| store.choose_writable(&canvas_ids, quota)).await
}

#[tauri::command]
pub(crate) async fn canvas_apply<R: Runtime>(
    window: WebviewWindow<R>,
    canvas_id: String,
    ops: Vec<WireOp>,
) -> Result<ApplyReport, CanvasCommandError> {
    let ops = ops.into_iter().map(WireOp::decode).collect::<Result<Vec<_>, _>>()?;
    blocking(&window, move |store, quota| store.apply_ops(&canvas_id, &ops, now(), quota)).await
}

#[tauri::command]
pub(crate) async fn canvas_query<R: Runtime>(
    window: WebviewWindow<R>,
    canvas_id: String,
    bounds: Bounds,
) -> Result<Vec<WireElement>, CanvasCommandError> {
    let elements = blocking(&window, move |store, _| store.query_viewport(&canvas_id, bounds)).await?;
    Ok(elements.into_iter().map(WireElement::encode).collect())
}
