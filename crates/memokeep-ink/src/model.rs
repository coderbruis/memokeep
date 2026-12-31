//! 笔画数据模型。坐标单位是「画布单位」，世界坐标系，原点和方向由画布决定。

/// 单笔最多点数；超出时由 [`crate::prepare_for_commit`] 切成首尾相接的多笔。
pub const MAX_POINTS: usize = 4096;
/// 坐标定点精度：1/16 画布单位。
pub const COORD_SCALE: f64 = 16.0;
/// 宽度定点精度：1/100 画布单位。
pub const WIDTH_SCALE: f64 = 100.0;

/// 书写工具。用原始数值保存：旧版本遇到不认识的工具时按钢笔渲染，但原值原样保留，不改写数据。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Tool(pub u8);

impl Tool {
    /// 钢笔。
    pub const PEN: Tool = Tool(0);
    pub const PENCIL: Tool = Tool(1);
    pub const HIGHLIGHTER: Tool = Tool(2);
    pub const BALLPOINT: Tool = Tool(3);
    /// 针管笔：粗细固定。
    pub const FINELINER: Tool = Tool(4);
    /// 毛笔：粗细变化大，两头收尖。
    pub const BRUSH: Tool = Tool(5);
    /// 旧书法笔，保留原轮廓用于回放。
    pub const CALLIGRAPHY: Tool = Tool(6);
    pub const MARKER: Tool = Tool(7);
    pub const CRAYON: Tool = Tool(8);
    /// 初版艺术钢笔，回放时使用固定收锋。
    pub const ART_PEN_V1: Tool = Tool(9);
    /// 艺术钢笔，实际笔锋随压力保存，回放时只绘制椭圆笔尖。
    pub const ART_PEN: Tool = Tool(10);

    pub fn is_art_pen(self) -> bool {
        matches!(self, Self::ART_PEN_V1 | Self::ART_PEN)
    }
}

/// 扁笔尖。笔画方向与笔尖角度平行时最细，垂直时最粗。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Nib {
    /// 扁平度，0 为圆头，1 为最扁。
    pub flatness: f64,
    /// 笔尖角度（弧度），0–π，0 为水平。
    pub angle: f64,
}

/// 一个采样点。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InkPoint {
    pub x: f64,
    pub y: f64,
    /// 压力，0–1。
    pub pressure: f64,
    /// 倾角（弧度），0 为笔垂直于屏幕，π/2 为平躺。
    pub tilt: f64,
    /// 方位角（弧度），0–2π。
    pub azimuth: f64,
    /// 距落笔时刻的毫秒数。
    pub t: f64,
}

impl InkPoint {
    /// 只有坐标和压力的点（鼠标、手指或不提供倾角的设备）。
    pub fn new(x: f64, y: f64, pressure: f64) -> Self {
        Self { x, y, pressure, tilt: 0.0, azimuth: 0.0, t: 0.0 }
    }
}

/// 一笔。提交后不可变：修改等于删除旧笔、新增新笔。
#[derive(Clone, Debug, PartialEq)]
pub struct Stroke {
    pub tool: Tool,
    /// 0xRRGGBBAA。
    pub color: u32,
    /// 基础宽度（画布单位）。
    pub width: f64,
    pub has_tilt: bool,
    pub has_azimuth: bool,
    pub has_time: bool,
    /// 扁笔尖；`None` 为圆头。
    pub nib: Option<Nib>,
    /// 起点是被橡皮擦断的：这一端不收尖。
    pub cut_start: bool,
    /// 终点是被橡皮擦断的：这一端不收尖。
    pub cut_end: bool,
    pub points: Vec<InkPoint>,
}

impl Stroke {
    pub fn new(tool: Tool, color: u32, width: f64, points: Vec<InkPoint>) -> Self {
        Self { tool, color, width, has_tilt: false, has_azimuth: false, has_time: false, nib: None, cut_start: false, cut_end: false, points }
    }
}

/// 轴对齐包围盒。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

impl Rect {
    pub fn intersects(&self, other: &Rect) -> bool {
        self.min_x <= other.max_x && other.min_x <= self.max_x && self.min_y <= other.max_y && other.min_y <= self.max_y
    }
}
