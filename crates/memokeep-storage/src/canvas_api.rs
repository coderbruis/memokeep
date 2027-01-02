//! 画布存储的统一请求入口：桌面（Tauri）和 iPad（C 接口）都把网页的请求原样转到这里。
//!
//! - 请求、结果都是 JSON；元素内容和图片以 base64 传给网页。
//! - 加一个画布操作：在 [`CanvasRequest`] 加一项、在 [`handle`] 里处理，再在网页的存储对象里加一行，两端同时可用。
//! - 出错时 [`CanvasError::code`] 给网页一个稳定的代码（编辑器按代码决定是否重试、是否转为只读）。
//! - 和存储库绑定有关的请求（工作空间、库文件位置）不在这里，由各宿主自己处理。

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::canvas::{Bounds, CanvasError, CanvasLayout, CanvasPaper, CanvasQuota, CanvasStore, Element, ElementOp};

impl CanvasError {
    /// 给网页的错误代码，两端一致。
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidElement(_) | Self::InvalidTitle { .. } | Self::InvalidPaper(_) | Self::InvalidLayout(_) | Self::InvalidAsset(_) => "INVALID_DATA",
            Self::QuotaExceeded { .. } => "CANVAS_QUOTA",
            Self::ReadOnly { .. } => "CANVAS_READ_ONLY",
            Self::CanvasNotFound => "NOT_FOUND",
            Self::BaselineRequired => "BASELINE_REQUIRED",
            Self::WorkspaceMismatch => "WORKSPACE_MISMATCH",
            _ => "STORAGE_FAILURE",
        }
    }
}

/// 网页看到的元素：内容为 base64，避免 JSON 数字数组的体积和解析开销。
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WireElement {
    element_id: String,
    kind: String,
    z: String,
    bounds: Bounds,
    payload: String,
    version: String,
}

impl WireElement {
    fn decode(self) -> Result<Element, CanvasError> {
        Ok(Element {
            payload: STANDARD.decode(self.payload).map_err(|_| CanvasError::InvalidElement(format!("{} 的内容无效", self.element_id)))?,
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
pub enum WireOp {
    Add { element: WireElement },
    Update { element: WireElement },
    #[serde(rename_all = "camelCase")]
    Delete { element_id: String, version: String },
}

fn decode_ops(ops: Vec<WireOp>) -> Result<Vec<ElementOp>, CanvasError> {
    ops.into_iter().map(|op| Ok(match op {
        WireOp::Add { element } => ElementOp::Add { element: element.decode()? },
        WireOp::Update { element } => ElementOp::Update { element: element.decode()? },
        WireOp::Delete { element_id, version } => ElementOp::Delete { element_id, version },
    })).collect()
}

/// 网页发来的画布请求：`{ "op": "...", ...参数 }`。
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum CanvasRequest {
    List,
    #[serde(rename_all = "camelCase")]
    Create { canvas_id: String, title: String, paper: Option<CanvasPaper>, organization: Option<crate::canvas::Organization> },
    #[serde(rename_all = "camelCase")]
    Organize { canvas_id: String, organization: crate::canvas::Organization },
    UpgradeFolders { folders: Vec<crate::canvas::Folder> },
    Folders,
    MoveFolder { from: String, to: String },
    #[serde(rename_all = "camelCase")]
    SearchNotes { query: String, #[serde(default)] after: i64, canvas_ids: Option<Vec<String>> },
    #[serde(rename_all = "camelCase")]
    SetPaper { canvas_id: String, paper: CanvasPaper },
    #[serde(rename_all = "camelCase")]
    SetLayout { canvas_id: String, layout: CanvasLayout },
    #[serde(rename_all = "camelCase")]
    Delete { canvas_id: String },
    #[serde(rename_all = "camelCase")]
    ChooseWritable { canvas_ids: Vec<String> },
    #[serde(rename_all = "camelCase")]
    Rename { canvas_id: String, title: String },
    #[serde(rename_all = "camelCase")]
    Apply { canvas_id: String, ops: Vec<WireOp> },
    #[serde(rename_all = "camelCase")]
    SaveBatch { canvas_id: String, ops: Vec<WireOp>, layout: Option<CanvasLayout> },
    #[serde(rename_all = "camelCase")]
    Query { canvas_id: String, bounds: Bounds },
    PutAsset { data: String },
    #[serde(rename_all = "camelCase")]
    GetAsset { asset_id: String },
    PurgeAssets,
    /// 本库的设备号和绑定的工作空间。
    Meta,
}

impl CanvasRequest {
    /// 解析网页发来的 JSON；格式不对时为 INVALID_DATA。
    pub fn parse(value: Value) -> Result<Self, CanvasError> {
        serde_json::from_value(value).map_err(|e| CanvasError::InvalidElement(format!("请求格式无效：{e}")))
    }
}

fn to_value<T: Serialize>(value: T) -> Result<Value, CanvasError> {
    serde_json::to_value(value).map_err(|e| CanvasError::InvalidElement(e.to_string()))
}

/// 执行一条请求，返回给网页的 JSON 结果。
pub fn handle(store: &mut CanvasStore, request: CanvasRequest, quota: &dyn CanvasQuota, now: i64) -> Result<Value, CanvasError> {
    Ok(match request {
        CanvasRequest::List => to_value(store.list_canvases(quota)?)?,
        CanvasRequest::Organize { canvas_id, organization } => to_value(store.organize(&canvas_id, &organization, now)?)?,
        CanvasRequest::UpgradeFolders { folders } => { store.upgrade_folders(&folders)?; Value::Null },
        CanvasRequest::Folders => to_value(store.folders()?)?,
        CanvasRequest::MoveFolder { from, to } => to_value(store.move_folder(&from, &to, now)?)?,
        CanvasRequest::SearchNotes { query, after, canvas_ids } => to_value(store.search_notes(&query, after, canvas_ids.as_deref())?)?,
        CanvasRequest::Create { canvas_id, title, paper, organization } => {
            store.create_organized(&canvas_id, &title, paper.as_ref(), organization.as_ref(), now, quota)?;
            Value::Null
        }
        CanvasRequest::SetPaper { canvas_id, paper } => to_value(store.set_paper(&canvas_id, &paper)?)?,
        CanvasRequest::SetLayout { canvas_id, layout } => to_value(store.set_layout(&canvas_id, &layout, now, quota)?)?,
        CanvasRequest::Delete { canvas_id } => {
            store.delete_canvas(&canvas_id, now)?;
            Value::Null
        }
        CanvasRequest::ChooseWritable { canvas_ids } => {
            store.choose_writable(&canvas_ids, quota)?;
            Value::Null
        }
        CanvasRequest::Rename { canvas_id, title } => to_value(store.rename_canvas(&canvas_id, &title)?)?,
        CanvasRequest::Apply { canvas_id, ops } => to_value(store.apply_ops(&canvas_id, &decode_ops(ops)?, now, quota)?)?,
        CanvasRequest::SaveBatch { canvas_id, ops, layout } => {
            to_value(store.save_batch(&canvas_id, &decode_ops(ops)?, layout.as_ref(), now, quota)?)?
        }
        CanvasRequest::Query { canvas_id, bounds } => {
            to_value(store.query_viewport(&canvas_id, bounds)?.into_iter().map(WireElement::encode).collect::<Vec<_>>())?
        }
        CanvasRequest::PutAsset { data } => {
            let bytes = STANDARD.decode(data).map_err(|e| CanvasError::InvalidAsset(format!("图片数据无效：{e}")))?;
            to_value(store.put_asset(&bytes, now)?)?
        }
        CanvasRequest::GetAsset { asset_id } => match store.get_asset(&asset_id)? {
            Some((mime, bytes)) => json!({ "assetId": asset_id, "mime": mime, "data": STANDARD.encode(bytes) }),
            None => Value::Null,
        },
        CanvasRequest::PurgeAssets => to_value(store.purge_unreferenced_assets(now)?)?,
        CanvasRequest::Meta => {
            let mut meta = json!({ "deviceId": store.device_id()?, "workspaceId": store.workspace_id()?, "writableLimit": quota.writable_limit() });
            if let Some(previous) = store.previous_workspace_id()? {
                meta["previousWorkspaceId"] = json!(previous);
            }
            meta
        }
    })
}
