//! MemoKeep 无限画布的笔迹核心。
//!
//! 纯计算、不做 I/O、不依赖平台：同一份代码编译为 WASM 给 WebView（桌面 Tauri、手机 Capacitor）使用，
//! 也可编译为 iOS 静态库给原生湿墨层使用。笔迹格式、几何与合并规则只在这里有一份权威实现。
//! 格式与算法说明见各模块文档。

pub mod codec;
pub mod geometry;
mod input;
pub mod model;
pub mod natural;
pub mod outline;

pub use codec::{decode, encode, quantize, InkError, FORMAT_VERSION};
pub use geometry::{adjust_pressure, bounds, erase, hit_test, max_radius, prepare_for_commit, radius, ToolStyle};
pub use input::{apply_contrast, shape_art_tip, shape_input, shape_pen_input, shape_pen_tip, shape_tip, stabilize, streamline, PenInput};
pub use model::{InkPoint, Nib, Rect, Stroke, Tool, COORD_SCALE, MAX_POINTS, WIDTH_SCALE};
pub use outline::outline;
