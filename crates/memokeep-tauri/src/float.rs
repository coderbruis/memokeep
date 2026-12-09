//! Pinned focus timer: a small always-on-top window that only shows the
//! timer and sends commands. The timer itself stays in the background worker.
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

use memokeep_storage::pomodoro;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::{
    background::{now, writer, BackgroundError},
    Database, PET, POMODORO_FLOAT,
};

const EDGE: f64 = 16.0;
/// A finished pill-sized timer shows the result card briefly, then shrinks back.
const SHRINK_DELAY: Duration = Duration::from_secs(6);
static SHRINK: AtomicU64 = AtomicU64::new(0);
/// Transparent room above the timer for tooltips. It is always part of the
/// window (resizing on hover makes the timer flicker); the page is laid out from
/// the bottom, and saved or dragged positions refer to the timer itself.
const HEADROOM: f64 = 30.0;
/// Whether clicks currently pass through the window (cursor over the empty room).
static PASS_THROUGH: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct Point {
    pub(crate) x: f64,
    pub(crate) y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Area {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

fn size(name: &str) -> (f64, f64) {
    if name == "card" {
        (300.0, 252.0)
    } else {
        (382.0, 66.0)
    }
}

/// Work areas in logical points; macOS places every display in one point space.
pub(crate) fn areas<R: Runtime>(app: &AppHandle<R>) -> Vec<Area> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            Area {
                x: f64::from(area.position.x) / scale,
                y: f64::from(area.position.y) / scale,
                width: f64::from(area.size.width) / scale,
                height: f64::from(area.size.height) / scale,
            }
        })
        .collect()
}

/// Keeps the whole window inside the work area nearest to its centre; it is not snapped to edges.
pub(crate) fn clamp(point: Point, width: f64, height: f64, areas: &[Area]) -> Point {
    let (cx, cy) = (point.x + width / 2.0, point.y + height / 2.0);
    let distance = |area: &Area| {
        let dx = (area.x - cx).max(cx - (area.x + area.width)).max(0.0);
        let dy = (area.y - cy).max(cy - (area.y + area.height)).max(0.0);
        dx * dx + dy * dy
    };
    let Some(area) = areas
        .iter()
        .min_by(|left, right| distance(left).total_cmp(&distance(right)))
    else {
        return point;
    };
    Point {
        x: point.x.min(area.x + area.width - width).max(area.x),
        y: point.y.min(area.y + area.height - height).max(area.y),
    }
}

fn saved_position(settings: &Value) -> Option<Point> {
    let x = settings["floatPosition"]["x"].as_f64()?;
    let y = settings["floatPosition"]["y"].as_f64()?;
    (x.is_finite() && y.is_finite()).then_some(Point { x, y })
}

fn default_position<R: Runtime>(app: &AppHandle<R>, width: f64) -> Point {
    let primary = app.primary_monitor().ok().flatten().map(|monitor| {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        Area {
            x: f64::from(area.position.x) / scale,
            y: f64::from(area.position.y) / scale,
            width: f64::from(area.size.width) / scale,
            height: f64::from(area.size.height) / scale,
        }
    });
    primary.map_or(Point { x: EDGE, y: EDGE }, |area| Point {
        x: area.x + area.width - width - EDGE,
        y: area.y + EDGE,
    })
}

/// The timer's own top-left corner: tooltip headroom above it is not part of the
/// saved or dragged position.
fn position<R: Runtime>(window: &WebviewWindow<R>) -> Option<Point> {
    let scale = window.scale_factor().ok()?;
    let position = window.outer_position().ok()?.to_logical::<f64>(scale);
    Some(Point {
        x: position.x,
        y: position.y + HEADROOM,
    })
}

/// Headroom is only granted when it stays on the timer's display.
fn room_above(top_left: Point, areas: &[Area]) -> bool {
    areas.iter().any(|area| {
        top_left.x >= area.x
            && top_left.x < area.x + area.width
            && top_left.y >= area.y + HEADROOM
            && top_left.y < area.y + area.height
    })
}

fn create<R: Runtime>(
    app: &AppHandle<R>,
    width: f64,
    height: f64,
    settings: &Value,
) -> tauri::Result<()> {
    let origin = saved_position(settings).unwrap_or_else(|| default_position(app, width));
    let at = clamp(origin, width, height, &areas(app));
    // A new window starts out accepting clicks.
    PASS_THROUGH.store(false, Ordering::SeqCst);
    WebviewWindowBuilder::new(
        app,
        POMODORO_FLOAT,
        WebviewUrl::App("web/pomodoro-float.html".into()),
    )
    .title("番茄钟")
    .inner_size(width, height + HEADROOM)
    .position(at.x, at.y - HEADROOM)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .minimizable(false)
    .maximizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    // Showing or clicking the timer must not pull MemoKeep in front of the current app.
    .focused(false)
    .focusable(false)
    .accept_first_mouse(true)
    .on_navigation(|url| {
        url.scheme() == "tauri"
            && url.host_str() == Some("localhost")
            && url.path() == "/web/pomodoro-float.html"
    })
    .build()?;
    #[cfg(target_os = "macos")]
    above_menu_bar(app, at);
    Ok(())
}

/// macOS keeps floating-level windows below the menu bar, so the transparent
/// tooltip room pushed the timer HEADROOM points lower than the work area top
/// and it could never be dragged up to the menu bar. Status-bar windows are not
/// constrained; the timer itself is still clamped to the work area, and only
/// the empty room (which lets clicks pass through) may sit over the menu bar.
/// Menus still open above it.
#[cfg(target_os = "macos")]
fn above_menu_bar<R: Runtime>(app: &AppHandle<R>, at: Point) {
    /// NSStatusWindowLevel.
    const STATUS_WINDOW_LEVEL: isize = 25;
    let Some(window) = app.get_webview_window(POMODORO_FLOAT) else {
        return;
    };
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(pointer) = target.ns_window() else {
            return;
        };
        if pointer.is_null() {
            return;
        }
        // SAFETY: a live NSWindow owned by the window above, used on the main thread.
        #[allow(unsafe_code)]
        let () = unsafe {
            let ns_window = &*pointer.cast::<objc2::runtime::AnyObject>();
            objc2::msg_send![ns_window, setLevel: STATUS_WINDOW_LEVEL]
        };
        // The window was placed while still constrained; place it again.
        let _ = target.set_position(LogicalPosition::new(at.x, at.y - HEADROOM));
    });
}

/// Opens, resizes or closes the timer window to match the committed timer view.
pub(crate) fn sync<R: Runtime>(app: &AppHandle<R>, state: &Value, event: Option<&Value>) {
    let settings = &state["settings"];
    let generation = SHRINK.fetch_add(1, Ordering::SeqCst) + 1;
    // 小久在桌面上时，计时挂在小久身上（design/prototype/pomodoro-pet-20261209.html 方案 A），
    // 不再另开一个悬浮窗；小久隐藏后再按「固定在桌面」的设置打开。
    if settings["pinned"] != true || app.get_webview_window(PET).is_some() {
        if let Some(window) = app.get_webview_window(POMODORO_FLOAT) {
            let _ = window.destroy();
        }
        return;
    }
    let configured = settings["floatSize"].as_str().unwrap_or("pill");
    let completed = event.is_some_and(|event| event["type"] == "focus-complete");
    let (width, height) = size(if completed { "card" } else { configured });
    if completed && configured != "card" {
        let app = app.clone();
        thread::spawn(move || {
            thread::sleep(SHRINK_DELAY);
            if SHRINK.load(Ordering::SeqCst) != generation {
                return;
            }
            let Some(path) = app.try_state::<Database>().map(|db| Arc::clone(&db.path)) else {
                return;
            };
            if let Ok(state) = pomodoro::get(&path, now()) {
                sync(&app, &state, None);
            }
        });
    }
    let Some(window) = app.get_webview_window(POMODORO_FLOAT) else {
        if let Err(error) = create(app, width, height, settings) {
            eprintln!("番茄钟悬浮窗：{error}");
        }
        return;
    };
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let current = window
        .inner_size()
        .map(|size| size.to_logical::<f64>(scale))
        .ok();
    if current
        .is_some_and(|size| {
            (size.width - width).abs() < 0.5 && (size.height - height - HEADROOM).abs() < 0.5
        })
    {
        return;
    }
    // The top-left corner stays put; the window only moves when the new size would not fit.
    let origin = position(&window).unwrap_or_else(|| default_position(app, width));
    let at = clamp(origin, width, height, &areas(app));
    let _ = window.set_size(LogicalSize::new(width, height + HEADROOM));
    let _ = window.set_position(LogicalPosition::new(at.x, at.y - HEADROOM));
}

/// Re-reads the timer and opens or closes the pinned window, e.g. after the companion is shown or hidden.
pub(crate) fn resync<R: Runtime>(app: &AppHandle<R>) {
    let Some(path) = app.try_state::<Database>().map(|db| Arc::clone(&db.path)) else {
        return;
    };
    let app = app.clone();
    thread::spawn(move || {
        // 小久的窗口刚销毁时还查得到，稍等一下再判断。
        thread::sleep(Duration::from_millis(150));
        sync_saved(&app, &path);
    });
}

pub(crate) fn sync_saved<R: Runtime>(app: &AppHandle<R>, database: &std::path::Path) {
    match pomodoro::get(database, now()) {
        Ok(state) => sync(app, &state, None),
        Err(error) => eprintln!("番茄钟悬浮窗：{error}"),
    }
}

fn require_float<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), BackgroundError> {
    if window.label() == POMODORO_FLOAT {
        Ok(())
    } else {
        Err(BackgroundError::Permission)
    }
}

#[tauri::command]
pub(crate) async fn pomodoro_float_position<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<Option<Point>, BackgroundError> {
    require_float(&window)?;
    Ok(position(&window))
}

/// The pointer inside the timer window, in CSS pixels; `None` when it is outside.
fn pointer_in(cursor: Point, origin: Point, width: f64, height: f64) -> Option<Point> {
    let (x, y) = (cursor.x - origin.x, cursor.y - origin.y);
    (x >= 0.0 && y >= 0.0 && x < width && y < height).then_some(Point { x, y })
}

/// WebKit does not deliver mouse moves to a window that never becomes key while
/// another app is active, so hover styles and tooltips never fire. The timer page
/// polls the system cursor instead.
#[derive(Debug, Serialize)]
pub(crate) struct FloatPointer {
    pointer: Option<Point>,
    /// Usable room above the timer for a tooltip, in CSS pixels; 0 when the
    /// room is above the top of the display.
    headroom: f64,
}

#[tauri::command]
pub(crate) async fn pomodoro_float_pointer<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<FloatPointer, BackgroundError> {
    require_float(&window)?;
    let scale = window.scale_factor()?;
    // tao converts the cursor with the primary display's scale, but the window
    // position with the window's own; they differ when the timer sits on another display.
    let primary = window
        .primary_monitor()?
        .map_or(scale, |monitor| monitor.scale_factor());
    let cursor = window.cursor_position()?.to_logical::<f64>(primary);
    let origin = window.inner_position()?.to_logical::<f64>(scale);
    let size = window.inner_size()?.to_logical::<f64>(scale);
    let pointer = pointer_in(
        Point { x: cursor.x, y: cursor.y },
        Point { x: origin.x, y: origin.y },
        size.width,
        size.height,
    );
    // The empty room must not swallow clicks meant for the app underneath.
    let pass = pointer.is_some_and(|at| at.y < HEADROOM);
    if PASS_THROUGH.swap(pass, Ordering::SeqCst) != pass {
        window.set_ignore_cursor_events(pass)?;
    }
    let timer = Point {
        x: origin.x,
        y: origin.y + HEADROOM,
    };
    Ok(FloatPointer {
        pointer,
        headroom: if room_above(timer, &areas(window.app_handle())) {
            HEADROOM
        } else {
            0.0
        },
    })
}

/// The timer page drags itself with pointer events: system drag regions are
/// unreliable on a window that never becomes key.
#[tauri::command]
pub(crate) async fn pomodoro_float_move<R: Runtime>(
    window: WebviewWindow<R>,
    database: State<'_, Database>,
    x: f64,
    y: f64,
    save: Option<bool>,
) -> Result<Option<Point>, BackgroundError> {
    require_float(&window)?;
    if !x.is_finite() || !y.is_finite() {
        return Ok(position(&window));
    }
    let scale = window.scale_factor()?;
    let size = window.inner_size()?.to_logical::<f64>(scale);
    let at = clamp(
        Point { x, y },
        size.width,
        size.height - HEADROOM,
        &areas(window.app_handle()),
    );
    window.set_position(LogicalPosition::new(at.x, at.y - HEADROOM))?;
    if save == Some(true) {
        let writer = writer(window.app_handle())?;
        let path = Arc::clone(&database.path);
        tauri::async_runtime::spawn_blocking(move || {
            pomodoro::command_with_commit(
                &path,
                "float-position",
                &json!({"x": at.x, "y": at.y}),
                now(),
                |tx, before, after| {
                    if let Some(writer) = writer {
                        writer
                            .prepare(tx, before, after)
                            .map_err(|error| error.to_string())?;
                    }
                    Ok(())
                },
            )
        })
        .await
        .map_err(|_| BackgroundError::Worker)??;
    }
    Ok(Some(at))
}

#[cfg(test)]
mod tests {
    use super::{clamp, pointer_in, room_above, saved_position, size, Area, Point, HEADROOM};

    const MAIN: Area = Area {
        x: 0.0,
        y: 25.0,
        width: 1440.0,
        height: 850.0,
    };
    const RIGHT: Area = Area {
        x: 1440.0,
        y: 0.0,
        width: 1920.0,
        height: 1055.0,
    };

    #[test]
    fn positions_stay_inside_the_display_nearest_to_the_window_centre() {
        let (width, height) = size("pill");
        assert_eq!(
            clamp(Point { x: 100.0, y: 100.0 }, width, height, &[MAIN, RIGHT]),
            Point { x: 100.0, y: 100.0 }
        );
        assert_eq!(
            clamp(Point { x: -50.0, y: 0.0 }, width, height, &[MAIN, RIGHT]),
            Point { x: 0.0, y: 25.0 }
        );
        assert_eq!(
            clamp(
                Point {
                    x: 1400.0,
                    y: 900.0
                },
                width,
                height,
                &[MAIN]
            ),
            Point {
                x: 1440.0 - width,
                y: 875.0 - height
            }
        );
        assert_eq!(
            clamp(
                Point {
                    x: 3200.0,
                    y: 500.0
                },
                width,
                height,
                &[MAIN, RIGHT]
            ),
            Point {
                x: 3360.0 - width,
                y: 500.0
            }
        );
        assert_eq!(
            clamp(Point { x: 5.0, y: 6.0 }, width, height, &[]),
            Point { x: 5.0, y: 6.0 }
        );
    }

    #[test]
    fn the_pointer_is_reported_relative_to_the_window_only_while_inside() {
        let origin = Point { x: 100.0, y: 50.0 };
        assert_eq!(
            pointer_in(Point { x: 130.0, y: 60.5 }, origin, 382.0, 66.0),
            Some(Point { x: 30.0, y: 10.5 })
        );
        assert_eq!(pointer_in(Point { x: 99.0, y: 60.0 }, origin, 382.0, 66.0), None);
        assert_eq!(pointer_in(Point { x: 482.0, y: 60.0 }, origin, 382.0, 66.0), None);
        assert_eq!(pointer_in(Point { x: 130.0, y: 116.0 }, origin, 382.0, 66.0), None);
    }

    #[test]
    fn tooltip_headroom_is_only_granted_below_the_top_of_the_display() {
        assert!(room_above(Point { x: 100.0, y: 25.0 + HEADROOM }, &[MAIN, RIGHT]));
        assert!(!room_above(Point { x: 100.0, y: 40.0 }, &[MAIN, RIGHT]));
        assert!(room_above(Point { x: 2000.0, y: 300.0 }, &[MAIN, RIGHT]));
        assert!(!room_above(Point { x: 5000.0, y: 300.0 }, &[MAIN, RIGHT]));
    }

    #[test]
    fn only_a_finite_saved_pair_restores_the_previous_position() {
        assert_eq!(
            saved_position(&serde_json::json!({"floatPosition": {"x": 10, "y": 20.5}})),
            Some(Point { x: 10.0, y: 20.5 })
        );
        assert_eq!(
            saved_position(&serde_json::json!({"floatPosition": {"x": 10}})),
            None
        );
        assert_eq!(saved_position(&serde_json::json!({})), None);
        assert_eq!(size("card"), (300.0, 252.0));
        assert_eq!(size("unknown"), (382.0, 66.0));
    }
}
