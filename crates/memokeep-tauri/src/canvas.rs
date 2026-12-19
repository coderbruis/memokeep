//! 无限画布的桌面命令：网页经这些命令读写工作空间目录下的 `canvas.sqlite3`。
//!
//! - 画布库与业务库分开，连接常驻（打开一次），所有读写在阻塞线程里排队执行。
//! - 可写画布数量在这里（Rust 写入入口）校验：默认免费版 3 张；Pro 在权益校验通过后
//!   `manage` 一个 [`DesktopCanvasQuota`] 替换。
//! - 读写请求只有一个命令 [`canvas_call`]，转给存储层的统一入口；导出另有 `canvas_save_export`（要弹系统保存窗口）。

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use memokeep_storage::canvas::{CanvasError, CanvasQuota, CanvasStore, FreeQuota};
use memokeep_storage::canvas_api::{handle, CanvasRequest};
use serde_json::Value;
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
    /// 关掉连接并在持有锁期间运行 `run`（恢复备份时替换画布库文件），期间画布命令会等待。
    pub(crate) fn exclusive<T>(&self, run: impl FnOnce() -> T) -> Result<T, CanvasCommandError> {
        let mut guard = self.store.lock().map_err(|_| CanvasCommandError::Worker)?;
        *guard = None;
        Ok(run())
    }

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
    #[error("导出失败：{0}")]
    Export(String),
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
            Self::Export(_) => "EXPORT_FAILED",
            Self::InvalidPayload => "INVALID_DATA",
            Self::Worker => "STORAGE_FAILURE",
            Self::Canvas(error) => error.code(),
        };
        Reply { code, message: self.to_string() }.serialize(serializer)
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

/// 画布的读写请求都走这一个命令：`{ op, ...参数 }`，由存储层的统一入口执行（与 iPad 的 C 接口相同）。
#[tauri::command]
pub(crate) async fn canvas_call<R: Runtime>(window: WebviewWindow<R>, request: Value) -> Result<Value, CanvasCommandError> {
    let request = CanvasRequest::parse(request)?;
    blocking(&window, move |store, quota| handle(store, request, quota, now())).await
}

/// 导出的图片格式；只接受这两种，扩展名由这里决定。
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExportFormat {
    Png,
    Svg,
}

impl ExportFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Svg => "svg",
        }
    }
}

/// 文件名里去掉路径分隔符等不能用的字符；为空时用「画布」。
fn export_file_name(name: &str, format: ExportFormat) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() { ' ' } else { c })
        .collect();
    let cleaned = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let stem: String = if cleaned.is_empty() { "画布".into() } else { cleaned.chars().take(80).collect() };
    format!("{stem}.{}", format.extension())
}

/// 网页渲染好的导出图片：弹出系统「存储为」窗口，写到用户选的位置。取消时返回 `None`。
#[tauri::command]
pub(crate) async fn canvas_save_export<R: Runtime>(
    window: WebviewWindow<R>,
    file_name: String,
    format: ExportFormat,
    data: String,
) -> Result<Option<String>, CanvasCommandError> {
    check(&window)?;
    let bytes = STANDARD.decode(data).map_err(|_| CanvasCommandError::InvalidPayload)?;
    let name = export_file_name(&file_name, format);
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, CanvasCommandError> {
        let Some(path) = choose_export_path(&app, &name, format)? else {
            return Ok(None);
        };
        std::fs::write(&path, bytes).map_err(|error| CanvasCommandError::Export(error.to_string()))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| CanvasCommandError::Worker)?
}

#[cfg(target_os = "macos")]
fn choose_export_path<R: Runtime>(
    app: &tauri::AppHandle<R>,
    name: &str,
    format: ExportFormat,
) -> Result<Option<PathBuf>, CanvasCommandError> {
    // 冒烟测试不弹窗，直接写到测试数据目录。
    #[cfg(feature = "smoke-test")]
    if let Some(dir) = std::env::var_os("MEMOKEEP_SMOKE_DATA_DIR") {
        let _ = app;
        return Ok(Some(PathBuf::from(dir).join(name)));
    }
    use tauri_plugin_dialog::DialogExt;
    let (label, extension) = match format {
        ExportFormat::Png => ("PNG 图片", "png"),
        ExportFormat::Svg => ("SVG 矢量图", "svg"),
    };
    let Some(path) = app
        .dialog()
        .file()
        .set_title("导出画布")
        .set_file_name(name)
        .add_filter(label, &[extension])
        .blocking_save_file()
    else {
        return Ok(None);
    };
    path.into_path()
        .map(Some)
        .map_err(|_| CanvasCommandError::Export("没能识别所选位置".into()))
}

#[cfg(not(target_os = "macos"))]
fn choose_export_path<R: Runtime>(
    _app: &tauri::AppHandle<R>,
    _name: &str,
    _format: ExportFormat,
) -> Result<Option<PathBuf>, CanvasCommandError> {
    Err(CanvasCommandError::Export("当前系统暂不支持导出到文件".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_names_are_safe_and_keep_the_chosen_extension() {
        assert_eq!(export_file_name("读书/笔记:1", ExportFormat::Png), "读书 笔记 1.png");
        assert_eq!(export_file_name("  ../.. ", ExportFormat::Svg), "画布.svg");
        assert_eq!(export_file_name("", ExportFormat::Svg), "画布.svg");
        assert_eq!(export_file_name("a\nb", ExportFormat::Png), "a b.png");
    }
}
