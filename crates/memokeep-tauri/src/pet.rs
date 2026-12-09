//! Desktop companion (小久): a small transparent, always-on-top window showing
//! web/pet.html. It only reads the workspace, drives the timer and asks the main
//! window to open a page; the main window owns the `petEnabled` setting.
use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{
    menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem},
    AppHandle, Emitter, LogicalPosition, Manager, Runtime, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::{
    background::BackgroundError,
    float::{areas, clamp, Area, Point},
    Database, PET,
};

/// Gap from the work-area corner for the first position.
const EDGE: f64 = 12.0;
/// Pages the companion may ask the main window to open.
const TARGETS: [&str; 5] = ["app", "review", "growth", "memos", "cards"];
const MENU: [(&str, &str); 4] = [
    ("pet-open-app", "显示应用"),
    ("pet-open-review", "开始复习"),
    ("pet-open-memos", "显示备忘录"),
    ("pet-hide", "隐藏小久"),
];

/// A notice another part of the app shows in the companion's bubble: plain text, up to
/// two buttons and an optional "look at me" hop. The companion only echoes the opaque
/// notice and action ids back to the main window, which decides what they mean.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct PetNotice {
    id: String,
    text: String,
    #[serde(default)]
    actions: Vec<PetNoticeAction>,
    #[serde(default)]
    alert: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct PetNoticeAction {
    id: String,
    label: String,
    /// Bring the main window forward when the button is pressed.
    #[serde(default)]
    open: bool,
}

const NOTICE_TEXT: usize = 160;
const NOTICE_LABEL: usize = 12;

fn notice_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':' | '.'))
}

fn valid_notice(notice: &PetNotice) -> bool {
    let text = notice.text.trim();
    notice_id(&notice.id)
        && !text.is_empty()
        && text.chars().count() <= NOTICE_TEXT
        && notice.actions.len() <= 2
        && notice.actions.iter().all(|action| {
            let label = action.label.trim();
            notice_id(&action.id) && !label.is_empty() && label.chars().count() <= NOTICE_LABEL
        })
}

fn require_main<R: Runtime>(
    window: &WebviewWindow<R>,
    database: &Database,
) -> Result<(), BackgroundError> {
    database
        .access(window.label(), "desktop")
        .map_err(|_| BackgroundError::Permission)?;
    if window.label() == "main" {
        Ok(())
    } else {
        Err(BackgroundError::Permission)
    }
}

/// Window size from the display: the cat is 140–190pt wide (pet-scale.css adds
/// 32pt on either side, 96pt above for the bubble and 14pt below).
fn size(area: Option<Area>) -> (f64, f64) {
    let (width, height) = area.map_or((1440.0, 900.0), |area| (area.width, area.height));
    let cat = (width * 0.12).min(height * 0.2).clamp(140.0, 190.0).round();
    (
        (cat + 64.0).min(width),
        // 多出的 24px 在小久脚下，给番茄钟计时牌（pet-pomodoro.css）。
        ((cat * 760.0 / 1254.0).ceil() + 134.0).min(height),
    )
}

fn primary_area<R: Runtime>(app: &AppHandle<R>) -> Option<Area> {
    let monitor = app.primary_monitor().ok().flatten()?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    Some(Area {
        x: f64::from(area.position.x) / scale,
        y: f64::from(area.position.y) / scale,
        width: f64::from(area.size.width) / scale,
        height: f64::from(area.size.height) / scale,
    })
}

/// Bottom-right corner of the primary work area.
fn default_position(area: Option<Area>, width: f64, height: f64) -> Point {
    area.map_or(Point { x: EDGE, y: EDGE }, |area| Point {
        x: area.x + area.width - width - EDGE,
        y: area.y + area.height - height - EDGE,
    })
}

/// The position is device-local (like a window frame), so it lives beside the app config, not in the workspace.
fn position_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("pet-position.json"))
}

fn parse_position(text: &str) -> Option<Point> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let (x, y) = (value["x"].as_f64()?, value["y"].as_f64()?);
    (x.is_finite() && y.is_finite()).then_some(Point { x, y })
}

fn saved_position<R: Runtime>(app: &AppHandle<R>) -> Option<Point> {
    parse_position(&fs::read_to_string(position_file(app)?).ok()?)
}

fn save_position<R: Runtime>(app: &AppHandle<R>, at: Point) {
    let Some(file) = position_file(app) else {
        return;
    };
    let write = || -> std::io::Result<()> {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        let temporary = file.with_extension("json.tmp");
        fs::write(&temporary, json!({ "x": at.x, "y": at.y }).to_string())?;
        fs::rename(&temporary, &file)
    };
    if let Err(error) = write() {
        eprintln!("小久的位置没有保存：{error}");
    }
}

fn position<R: Runtime>(window: &WebviewWindow<R>) -> Option<Point> {
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    Some(Point { x: at.x, y: at.y })
}

fn create<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let primary = primary_area(app);
    let (width, height) = size(primary);
    let origin = saved_position(app).unwrap_or_else(|| default_position(primary, width, height));
    let at = clamp(origin, width, height, &areas(app));
    let window = WebviewWindowBuilder::new(app, PET, WebviewUrl::App("web/pet.html".into()))
        .title("小久")
        .inner_size(width, height)
        .position(at.x, at.y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        // Clicking the companion must not pull MemoKeep in front of the current app.
        .focused(false)
        .focusable(false)
        .accept_first_mouse(true)
        .on_navigation(|url| {
            url.scheme() == "tauri"
                && url.host_str() == Some("localhost")
                && url.path() == "/web/pet.html"
        })
        .build()?;
    let app = app.clone();
    window.on_menu_event(move |_, event: MenuEvent| match event.id().as_ref() {
        "pet-open-app" => open(&app, "app"),
        "pet-open-review" => open(&app, "review"),
        "pet-open-memos" => open(&app, "memos"),
        "pet-hide" => hide(&app, true),
        _ => {}
    });
    Ok(window)
}

/// Shows the companion, creating its window on first use.
pub(crate) fn show<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let shown = match app.get_webview_window(PET) {
        Some(window) => window.show(),
        None => create(app).map(|_| ()),
    };
    // 小久出来后计时显示在小久身上，固定在桌面的悬浮窗收起。
    crate::float::resync(app);
    shown
}

/// Closes the companion. `from_pet` tells the main window to turn the setting off.
pub(crate) fn hide<R: Runtime>(app: &AppHandle<R>, from_pet: bool) {
    if let Some(window) = app.get_webview_window(PET) {
        let _ = window.destroy();
    }
    // 小久收起后，打开了「固定在桌面」的番茄钟回到悬浮窗。
    crate::float::resync(app);
    if from_pet {
        let _ = app.emit_to("main", "workspace-pet", json!({ "type": "hidden" }));
    }
}

/// Brings the main window forward and asks it to open a page.
fn open<R: Runtime>(app: &AppHandle<R>, target: &str) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    if target != "app" {
        let _ = app.emit_to(
            "main",
            "workspace-pet",
            json!({ "type": "open", "target": target }),
        );
    }
}

fn require_pet<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), BackgroundError> {
    if window.label() == PET {
        Ok(())
    } else {
        Err(BackgroundError::Permission)
    }
}

/// The main window shows or hides the companion when the setting changes or the app starts.
#[tauri::command]
pub(crate) async fn pet_visible<R: Runtime>(
    window: WebviewWindow<R>,
    database: State<'_, Database>,
    visible: bool,
) -> Result<bool, BackgroundError> {
    if window.label() == PET {
        // The companion may only hide itself.
        if visible {
            return Err(BackgroundError::Permission);
        }
        hide(window.app_handle(), true);
        return Ok(false);
    }
    database
        .access(window.label(), "desktop")
        .map_err(|_| BackgroundError::Permission)?;
    if window.label() != "main" {
        return Err(BackgroundError::Permission);
    }
    if visible {
        show(window.app_handle())?;
    } else {
        hide(window.app_handle(), false);
    }
    Ok(visible)
}

#[derive(Debug, Serialize)]
pub(crate) struct PetPosition {
    x: f64,
    y: f64,
}

#[tauri::command]
pub(crate) async fn pet_position<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<Option<PetPosition>, BackgroundError> {
    require_pet(&window)?;
    Ok(position(&window).map(|at| PetPosition { x: at.x, y: at.y }))
}

/// The page drags itself with pointer events (system drag regions are unreliable on a
/// window that never becomes key); `save` stores the final position.
#[tauri::command]
pub(crate) async fn pet_move<R: Runtime>(
    window: WebviewWindow<R>,
    x: f64,
    y: f64,
    save: Option<bool>,
) -> Result<Option<PetPosition>, BackgroundError> {
    require_pet(&window)?;
    if !x.is_finite() || !y.is_finite() {
        return Ok(position(&window).map(|at| PetPosition { x: at.x, y: at.y }));
    }
    let scale = window.scale_factor()?;
    let size = window.inner_size()?.to_logical::<f64>(scale);
    let at = clamp(
        Point { x, y },
        size.width,
        size.height,
        &areas(window.app_handle()),
    );
    window.set_position(LogicalPosition::new(at.x, at.y))?;
    if save == Some(true) {
        save_position(window.app_handle(), at);
    }
    Ok(Some(PetPosition { x: at.x, y: at.y }))
}

#[tauri::command]
pub(crate) async fn pet_menu<R: Runtime>(window: WebviewWindow<R>) -> Result<(), BackgroundError> {
    require_pet(&window)?;
    let app = window.app_handle();
    let items = MENU
        .iter()
        .map(|(id, label)| MenuItem::with_id(app, *id, *label, true, None::<&str>))
        .collect::<tauri::Result<Vec<_>>>()?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[&items[0], &items[1], &items[2], &separator, &items[3]],
    )?;
    window.popup_menu(&menu)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn pet_open<R: Runtime>(
    window: WebviewWindow<R>,
    target: String,
) -> Result<(), BackgroundError> {
    require_pet(&window)?;
    if !TARGETS.contains(&target.as_str()) {
        return Err(BackgroundError::Permission);
    }
    open(window.app_handle(), &target);
    Ok(())
}

/// The main window shows a notice in the bubble. Returns false when the companion is
/// hidden: a notice never brings it back against the user's setting.
#[tauri::command]
pub(crate) async fn pet_notice<R: Runtime>(
    window: WebviewWindow<R>,
    database: State<'_, Database>,
    notice: PetNotice,
) -> Result<bool, BackgroundError> {
    require_main(&window, &database)?;
    if !valid_notice(&notice) {
        return Err(BackgroundError::Permission);
    }
    if window.app_handle().get_webview_window(PET).is_none() {
        return Ok(false);
    }
    window.app_handle().emit_to(
        PET,
        "pet-notice",
        json!({ "type": "show", "notice": notice }),
    )?;
    Ok(true)
}

/// The main window withdraws a notice it no longer needs (handled elsewhere).
#[tauri::command]
pub(crate) async fn pet_notice_clear<R: Runtime>(
    window: WebviewWindow<R>,
    database: State<'_, Database>,
    id: String,
) -> Result<(), BackgroundError> {
    require_main(&window, &database)?;
    if !notice_id(&id) {
        return Err(BackgroundError::Permission);
    }
    if window.app_handle().get_webview_window(PET).is_some() {
        window
            .app_handle()
            .emit_to(PET, "pet-notice", json!({ "type": "clear", "id": id }))?;
    }
    Ok(())
}

/// The companion reports a pressed notice button (or a dismissal, `action` = "dismiss").
#[tauri::command]
pub(crate) async fn pet_notice_action<R: Runtime>(
    window: WebviewWindow<R>,
    id: String,
    action: String,
    open: Option<bool>,
) -> Result<(), BackgroundError> {
    require_pet(&window)?;
    if !notice_id(&id) || !notice_id(&action) {
        return Err(BackgroundError::Permission);
    }
    let app = window.app_handle();
    if open == Some(true) {
        self::open(app, "app");
    }
    app.emit_to(
        "main",
        "workspace-pet",
        json!({ "type": "notice", "id": id, "action": action }),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        default_position, notice_id, parse_position, size, valid_notice, Area, PetNotice,
        PetNoticeAction, Point, MENU, TARGETS,
    };

    fn notice(text: &str, actions: Vec<PetNoticeAction>) -> PetNotice {
        PetNotice {
            id: "plugin:1".into(),
            text: text.into(),
            actions,
            alert: true,
        }
    }
    fn action(id: &str, label: &str) -> PetNoticeAction {
        PetNoticeAction {
            id: id.into(),
            label: label.into(),
            open: false,
        }
    }

    #[test]
    fn notices_are_short_plain_messages_with_at_most_two_buttons() {
        assert!(valid_notice(&notice(
            "有新消息",
            vec![action("open", "去看看"), action("later", "稍后")]
        )));
        assert!(valid_notice(&notice("只有文字", vec![])));
        assert!(!valid_notice(&notice("  ", vec![])));
        assert!(!valid_notice(&notice(&"字".repeat(161), vec![])));
        let three = vec![action("a", "一"), action("b", "二"), action("c", "三")];
        assert!(!valid_notice(&notice("三个按钮", three)));
        assert!(!valid_notice(&notice(
            "按钮太长",
            vec![action("a", &"长".repeat(13))]
        )));
        assert!(notice_id("plugin:item-1.2_x") && !notice_id("a b") && !notice_id(""));
        assert!(!notice_id(&"x".repeat(65)));
    }

    const LAPTOP: Area = Area {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 850.0,
    };

    #[test]
    fn the_window_fits_the_cat_bubble_and_margins_for_the_display() {
        assert_eq!(size(Some(LAPTOP)), (234.0, 238.0));
        // A large display caps the cat at 190pt, a small one keeps it at 140pt.
        assert_eq!(
            size(Some(Area {
                width: 3840.0,
                height: 2100.0,
                ..LAPTOP
            }))
            .0,
            254.0
        );
        assert_eq!(
            size(Some(Area {
                width: 800.0,
                height: 600.0,
                ..LAPTOP
            }))
            .0,
            204.0
        );
        assert_eq!(size(None).0, 237.0);
    }

    #[test]
    fn the_first_position_is_the_bottom_right_corner_of_the_work_area() {
        let (width, height) = size(Some(LAPTOP));
        assert_eq!(
            default_position(Some(LAPTOP), width, height),
            Point {
                x: 1440.0 - width - 12.0,
                y: 875.0 - height - 12.0
            }
        );
        assert_eq!(
            default_position(None, width, height),
            Point { x: 12.0, y: 12.0 }
        );
    }

    #[test]
    fn only_a_finite_saved_pair_restores_the_position() {
        assert_eq!(
            parse_position(r#"{"x":10,"y":20.5}"#),
            Some(Point { x: 10.0, y: 20.5 })
        );
        assert_eq!(parse_position(r#"{"x":10}"#), None);
        assert_eq!(parse_position("not json"), None);
    }

    #[test]
    fn the_menu_and_page_targets_stay_within_the_known_actions() {
        assert!(MENU.iter().all(|(id, _)| id.starts_with("pet-")));
        assert!(TARGETS.contains(&"review") && !TARGETS.contains(&"settings"));
    }
}
