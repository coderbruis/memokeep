//! 几何计算：工具参数、输入处理（压力灵敏度、防抖）、半径、包围盒、提交前整理、命中测试、橡皮擦切分。

use crate::codec::{quantize, InkError};
use crate::model::{InkPoint, Rect, Stroke, Tool, MAX_POINTS};

/// 工具的形状参数（只影响轮廓几何；透明度、纸面颗粒等由渲染端按工具决定）。不认识的工具按钢笔处理。
///
/// 防抖和压力灵敏度是用户设置，在输入阶段用 [`stabilize`]、[`adjust_pressure`] 处理后再保存，
/// 不在这里：保存下来的点就是最终形状，局部擦除切开后剩余部分不会变形。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ToolStyle {
    /// 压力对粗细的影响，0 为恒定粗细。
    pub thinning: f64,
    /// 两端收尖的长度，以笔宽为单位，0 为不收尖。用绝对长度而不是全长的比例：
    /// 一笔被擦断后，没擦到的那一端收尖形状不变。
    pub taper: f64,
}

impl ToolStyle {
    pub fn of(tool: Tool) -> Self {
        let (thinning, taper) = match tool {
            Tool::PENCIL => (0.35, 1.0),
            Tool::HIGHLIGHTER | Tool::FINELINER => (0.0, 0.0),
            Tool::BALLPOINT => (0.18, 0.0),
            Tool::BRUSH => (0.9, 5.0),
            Tool::CALLIGRAPHY => (0.25, 0.5),
            Tool::MARKER => (0.05, 0.0),
            Tool::CRAYON => (0.2, 0.5),
            _ => (0.62, 2.5),
        };
        ToolStyle { thinning, taper }
    }
}

/// 压力灵敏度：`gain` 为 1 时不变，0 时压力恒为 0.5（粗细不随压力变化），大于 1 时放大压力的影响。
pub fn adjust_pressure(pressure: f64, gain: f64) -> f64 {
    (0.5 + (pressure - 0.5) * gain.max(0.0)).clamp(0.0, 1.0)
}

/// 防抖：路径跟随平滑。`amount` 0–1，0 原样返回，越大越平滑但越「拖」。最后一个点保持在抬笔位置。
/// 只处理坐标和压力，倾角、方位角和时间保留原值。书写中和抬笔时对整笔调用，结果一致。
pub fn stabilize(points: &[InkPoint], amount: f64) -> Vec<InkPoint> {
    let amount = if amount.is_finite() { amount.clamp(0.0, 1.0) } else { 0.0 };
    let follow = 1.0 - amount * 0.85;
    let pressure_rate = 1.0 - amount * 0.5;
    let mut out = Vec::with_capacity(points.len());
    let Some(first) = points.first() else { return out };
    let (mut x, mut y, mut pressure) = (first.x, first.y, first.pressure);
    out.push(*first);
    let last_index = points.len() - 1;
    for (i, p) in points.iter().enumerate().skip(1) {
        let t = if i == last_index { 1.0 } else { follow };
        x += (p.x - x) * t;
        y += (p.y - y) * t;
        pressure += (p.pressure - pressure) * pressure_rate;
        out.push(InkPoint { x, y, pressure, ..*p });
    }
    out
}

/// 某个压力下的笔画半径。压力 0.5 时等于基础宽度的一半；最小不低于基础宽度的 5%。
pub fn radius(width: f64, thinning: f64, pressure: f64) -> f64 {
    let p = pressure.clamp(0.0, 1.0);
    (width * (0.5 - thinning * (0.5 - p))).max(width * 0.05)
}

/// 这一笔可能达到的最大半径（用于包围盒和命中测试）。
pub fn max_radius(stroke: &Stroke) -> f64 {
    let style = ToolStyle::of(stroke.tool);
    stroke.points.iter().map(|p| radius(stroke.width, style.thinning, p.pressure)).fold(0.0, f64::max)
}

/// 包围盒：采样点的范围向外扩展最大半径。渲染轮廓一定落在其中。
pub fn bounds(stroke: &Stroke) -> Option<Rect> {
    let first = stroke.points.first()?;
    let r = max_radius(stroke);
    let mut rect = Rect { min_x: first.x, min_y: first.y, max_x: first.x, max_y: first.y };
    for p in &stroke.points {
        rect.min_x = rect.min_x.min(p.x);
        rect.min_y = rect.min_y.min(p.y);
        rect.max_x = rect.max_x.max(p.x);
        rect.max_y = rect.max_y.max(p.y);
    }
    Some(Rect { min_x: rect.min_x - r, min_y: rect.min_y - r, max_x: rect.max_x + r, max_y: rect.max_y + r })
}

/// 提交前整理：去掉与前一点距离小于 `min_distance` 的冗余点（保留最后一个点），
/// 超过 4096 点时切成首尾相接的多笔，并按存储精度量化。
pub fn prepare_for_commit(stroke: &Stroke, min_distance: f64) -> Result<Vec<Stroke>, InkError> {
    if stroke.points.is_empty() { return Err(InkError::Empty); }
    let mut kept: Vec<InkPoint> = Vec::with_capacity(stroke.points.len());
    for p in &stroke.points {
        match kept.last_mut() {
            Some(last) if distance(last.x, last.y, p.x, p.y) < min_distance => {
                // 太近的点不新增，但把压力取较大值，避免丢失落笔时的重压。
                last.pressure = last.pressure.max(p.pressure);
            }
            _ => kept.push(*p),
        }
    }
    // 最后一个原始点被合并掉时，把最后保留的点挪到笔尖抬起的位置，笔画终点不缩短。
    // 只剩一个点（点按出的圆点）时保持落笔位置。
    if kept.len() > 1 {
        if let (Some(last_raw), Some(last_kept)) = (stroke.points.last(), kept.last_mut()) {
            last_kept.x = last_raw.x;
            last_kept.y = last_raw.y;
            last_kept.t = last_raw.t;
        }
    }
    let mut pieces = Vec::new();
    let mut start = 0;
    loop {
        let end = (start + MAX_POINTS).min(kept.len());
        let mut piece = Stroke { points: kept[start..end].to_vec(), ..stroke.clone() };
        piece.points.shrink_to_fit();
        // 切开的接缝处不收尖，拼起来与一整笔一样。
        if start > 0 { piece.cut_start = true; }
        if end < kept.len() { piece.cut_end = true; }
        pieces.push(quantize(&piece)?);
        if end == kept.len() { break; }
        // 下一段从本段最后一个点开始，首尾相接不断笔。
        start = end - 1;
    }
    Ok(pieces)
}

fn distance(ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    (ax - bx).hypot(ay - by)
}

/// 点到线段的距离。
fn segment_distance(px: f64, py: f64, a: &InkPoint, b: &InkPoint) -> f64 {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let len2 = dx * dx + dy * dy;
    if len2 == 0.0 { return distance(px, py, a.x, a.y); }
    let t = (((px - a.x) * dx + (py - a.y) * dy) / len2).clamp(0.0, 1.0);
    distance(px, py, a.x + t * dx, a.y + t * dy)
}

/// 命中测试：点 (x, y) 是否落在笔画上（允许 `tolerance` 的误差）。
pub fn hit_test(stroke: &Stroke, x: f64, y: f64, tolerance: f64) -> bool {
    let reach = max_radius(stroke) + tolerance;
    if let Some(b) = bounds(stroke) {
        if x < b.min_x - tolerance || x > b.max_x + tolerance || y < b.min_y - tolerance || y > b.max_y + tolerance {
            return false;
        }
    }
    match stroke.points.as_slice() {
        [] => false,
        [only] => distance(x, y, only.x, only.y) <= reach,
        pts => pts.windows(2).any(|w| segment_distance(x, y, &w[0], &w[1]) <= reach),
    }
}

/// 像素橡皮擦：用圆心 (cx, cy)、半径 r 的圆擦这一笔，在圆的边界上精确切断。
///
/// - 没擦到返回 `None`，调用方什么都不做。
/// - 擦到了返回剩下的几段（可能为空，表示整笔被擦掉）。调用方删除原笔、新增这几段，原笔画本身不被修改。
/// - 被擦断的一端标记为 `cut_start` / `cut_end`，渲染时不收尖；原笔两端的标记保持不变。
/// - 切点由相邻两点插值得到，没有量化；写库前照常经过 [`crate::encode`]。
/// - `r` 是圆心到笔画中心线的距离；想让橡皮碰到笔迹边缘就擦，调用方可以加上半个笔宽。
pub fn erase(stroke: &Stroke, cx: f64, cy: f64, r: f64) -> Option<Vec<Stroke>> {
    let pts = &stroke.points;
    let first = pts.first()?;
    if pts.len() == 1 {
        return (distance(cx, cy, first.x, first.y) <= r).then(Vec::new);
    }
    let mut pieces: Vec<(Vec<InkPoint>, bool, bool)> = Vec::new();
    let mut current: Vec<InkPoint> = Vec::new();
    let mut current_cut_start = stroke.cut_start;
    let mut touched = false;
    if distance(cx, cy, first.x, first.y) > r { current.push(*first); } else { touched = true; }
    for w in pts.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        match inside_interval(a, b, cx, cy, r) {
            None => {
                if current.is_empty() { current_cut_start = true; }
                current.push(*b);
            }
            Some((t1, t2)) => {
                touched = true;
                if t1 > 0.0 {
                    current.push(lerp(a, b, t1));
                    pieces.push((std::mem::take(&mut current), current_cut_start, true));
                } else if !current.is_empty() {
                    pieces.push((std::mem::take(&mut current), current_cut_start, true));
                }
                if t2 < 1.0 {
                    current_cut_start = true;
                    current.push(lerp(a, b, t2));
                    current.push(*b);
                }
            }
        }
    }
    if !touched { return None; }
    if !current.is_empty() { pieces.push((current, current_cut_start, stroke.cut_end)); }
    Some(
        pieces
            .into_iter()
            // 切下来的一段只剩一个点或长度为 0 时丢掉，不留下孤立的小圆点。
            .filter(|(p, _, _)| p.windows(2).any(|w| distance(w[0].x, w[0].y, w[1].x, w[1].y) > 1e-9))
            .map(|(points, cut_start, cut_end)| Stroke { points, cut_start, cut_end, ..stroke.clone() })
            .collect(),
    )
}

/// 线段 a→b 落在圆内的参数区间 [t1, t2]（已裁到 0–1）；不相交返回 `None`。
fn inside_interval(a: &InkPoint, b: &InkPoint, cx: f64, cy: f64, r: f64) -> Option<(f64, f64)> {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let (fx, fy) = (a.x - cx, a.y - cy);
    let qa = dx * dx + dy * dy;
    let qc = fx * fx + fy * fy - r * r;
    if qa == 0.0 { return (qc <= 0.0).then_some((0.0, 1.0)); }
    let qb = 2.0 * (fx * dx + fy * dy);
    let disc = qb * qb - 4.0 * qa * qc;
    if disc < 0.0 { return None; }
    let sq = disc.sqrt();
    let (t1, t2) = ((-qb - sq) / (2.0 * qa), (-qb + sq) / (2.0 * qa));
    if t2 < 0.0 || t1 > 1.0 { return None; }
    Some((t1.max(0.0), t2.min(1.0)))
}

fn lerp(a: &InkPoint, b: &InkPoint, t: f64) -> InkPoint {
    let mix = |u: f64, v: f64| u + (v - u) * t;
    // 方位角走较短的一边。
    let turn = (b.azimuth - a.azimuth + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI;
    InkPoint {
        x: mix(a.x, b.x),
        y: mix(a.y, b.y),
        pressure: mix(a.pressure, b.pressure),
        tilt: mix(a.tilt, b.tilt),
        azimuth: (a.azimuth + turn * t).rem_euclid(std::f64::consts::TAU),
        t: mix(a.t, b.t),
    }
}
