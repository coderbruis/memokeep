//! 几何计算：工具参数、输入处理（压力灵敏度、防抖）、半径、包围盒、提交前整理、命中测试、橡皮擦切分。

use crate::codec::{quantize, InkError};
use crate::model::{InkPoint, Rect, Stroke, Tool, MAX_POINTS};

/// 工具的形状参数（只影响轮廓几何；透明度、纸面颗粒等由渲染端按工具决定）。不认识的工具按钢笔处理。
///
/// 防抖和压力灵敏度是用户设置，在输入阶段用 [`crate::stabilize`]、[`adjust_pressure`] 处理后再保存，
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
            Tool::ART_PEN_V1 => (0.28, 1.5),
            Tool::ART_PEN => (0.86, 0.0),
            _ => (0.62, 2.5),
        };
        ToolStyle { thinning, taper }
    }
}

/// 压力灵敏度：`gain` 为 1 时不变，0 时压力恒为 0.5（粗细不随压力变化），大于 1 时放大压力的影响。
pub fn adjust_pressure(pressure: f64, gain: f64) -> f64 {
    (0.5 + (pressure - 0.5) * gain.max(0.0)).clamp(0.0, 1.0)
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
    bounds_with_radius(stroke, max_radius(stroke))
}

fn bounds_with_radius(stroke: &Stroke, r: f64) -> Option<Rect> {
    let first = stroke.points.first()?;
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
    let mut kept = stroke.points.clone();
    compact_points(&mut kept, min_distance);
    split_quantized(stroke, &kept)
}

/// 预览和提交使用相同的去重阈值。
pub(crate) fn compact_points(points: &mut Vec<InkPoint>, min_distance: f64) {
    if min_distance <= 0.0 { return; }
    let last_raw = points.last().copied();
    let limit = min_distance * min_distance;
    points.dedup_by(|current, last| {
        let (dx, dy) = (last.x - current.x, last.y - current.y);
        if dx * dx + dy * dy < limit {
            last.pressure = last.pressure.max(current.pressure);
            true
        } else { false }
    });
    // 末点合并时仍保留抬笔位置。只剩一点时保持落笔位置。
    if points.len() > 1 {
        if let (Some(raw), Some(kept)) = (last_raw, points.last_mut()) {
            kept.x = raw.x;
            kept.y = raw.y;
            kept.t = raw.t;
        }
    }
}

/// 输入阶段已经去重的笔画直接切分、量化。
pub fn finish_writing(stroke: &Stroke) -> Result<Vec<Stroke>, InkError> {
    if stroke.points.is_empty() { return Err(InkError::Empty); }
    if stroke.points.len() <= MAX_POINTS { return Ok(vec![quantize(stroke)?]); }
    split_quantized(stroke, &stroke.points)
}

fn split_quantized(stroke: &Stroke, kept: &[InkPoint]) -> Result<Vec<Stroke>, InkError> {
    let mut pieces = Vec::new();
    let mut start = 0;
    loop {
        let end = (start + MAX_POINTS).min(kept.len());
        let mut piece = Stroke { points: kept[start..end].to_vec(), ..*stroke };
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
    hit_path(stroke, &[[x, y]], tolerance)
}

/// 整笔擦除：各圆共用笔画半径和包围盒，命中任一圆即停止。
pub fn hit_path(stroke: &Stroke, centers: &[[f64; 2]], tolerance: f64) -> bool {
    let r = max_radius(stroke);
    let Some(b) = bounds_with_radius(stroke, r) else { return false };
    let reach = r + tolerance;
    centers.iter().any(|&[x, y]| {
        if x < b.min_x - tolerance || x > b.max_x + tolerance || y < b.min_y - tolerance || y > b.max_y + tolerance {
            return false;
        }
        match stroke.points.as_slice() {
            [only] => distance(x, y, only.x, only.y) <= reach,
            pts => pts.windows(2).any(|w| segment_distance(x, y, &w[0], &w[1]) <= reach),
        }
    })
}

/// 像素橡皮擦：用圆心 (cx, cy)、半径 r 的圆擦这一笔，在圆的边界上精确切断。
///
/// - 没擦到返回 `None`，调用方什么都不做。
/// - 擦到了返回剩下的几段（可能为空，表示整笔被擦掉）。调用方删除原笔、新增这几段，原笔画本身不被修改。
/// - 被擦断的一端标记为 `cut_start` / `cut_end`，渲染时不收尖；原笔两端的标记保持不变。
/// - 切点由相邻两点插值得到，没有量化；写库前照常经过 [`crate::encode`]。
/// - `r` 是圆心到笔画中心线的距离；想让橡皮碰到笔迹边缘就擦，调用方可以加上半个笔宽。
pub fn erase(stroke: &Stroke, cx: f64, cy: f64, r: f64) -> Option<Vec<Stroke>> {
    erase_on(stroke, &stroke.points, cx, cy, r)
}

// 命中用显示轨迹，切割用相同参数插值原迹，保证恢复时不会复活擦掉的部分。
pub(crate) fn erase_on(stroke: &Stroke, shown: &[InkPoint], cx: f64, cy: f64, r: f64) -> Option<Vec<Stroke>> {
    let pts = &stroke.points;
    let first = shown.first()?;
    if pts.len() == 1 {
        return (distance(cx, cy, first.x, first.y) <= r).then(Vec::new);
    }
    let mut pieces: Vec<(Vec<InkPoint>, bool, bool)> = Vec::new();
    let mut current: Vec<InkPoint> = Vec::new();
    let mut current_cut_start = stroke.cut_start;
    let mut touched = false;
    if distance(cx, cy, first.x, first.y) > r { current.push(pts[0]); } else { touched = true; }
    for (w, visible) in pts.windows(2).zip(shown.windows(2)) {
        let (a, b) = (&w[0], &w[1]);
        match inside_interval(&visible[0], &visible[1], cx, cy, r) {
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

/// 圆珠笔、划线笔和荧光笔的点线和虚线按弧长切分，分段与普通笔画共用回放、导出和擦除。
pub fn highlight_segments(stroke: &Stroke, dots: bool) -> Result<Vec<Stroke>, InkError> {
    let Some(&first) = stroke.points.first() else { return Err(InkError::Empty) };
    let width = stroke.width.max(1.0);
    let dash = if dots { 0.0 } else { 2.0 * width };
    let period = dash + 1.8 * width;
    let segment = |point| Stroke { points: vec![point], ..*stroke };
    let mut pieces = vec![segment(first)];
    let mut run = 0.0;
    let mut next = if dots { period } else { dash };
    let mut drawing = !dots;
    for pair in stroke.points.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        let length = distance(a.x, a.y, b.x, b.y);
        if !length.is_finite() { return Err(InkError::NotFinite); }
        if length < 1e-9 { continue; }
        while next <= run + length {
            let point = lerp(a, b, (next - run) / length);
            if drawing {
                if let Some(piece) = pieces.last_mut() { piece.points.push(point); }
                next += period - dash;
                drawing = false;
            } else {
                if pieces.len() >= MAX_POINTS { return Err(InkError::TooManyPoints(pieces.len() + 1)); }
                pieces.push(segment(point));
                next += if dots { period } else { dash };
                drawing = !dots;
            }
        }
        run += length;
        if drawing && next - run < dash {
            if let Some(piece) = pieces.last_mut() { piece.points.push(*b); }
        }
    }
    Ok(pieces)
}

/// 按起止点和法向量构造波浪线、锯齿线或双线，结果仍为普通 v1 笔画。
pub fn underline(stroke: &Stroke, pattern: u8, height: f64, width: f64) -> Result<Vec<Stroke>, InkError> {
    let Some((&a, &b)) = stroke.points.first().zip(stroke.points.last()) else { return Err(InkError::Empty) };
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let len = dx.hypot(dy);
    if !len.is_finite() || !height.is_finite() || !width.is_finite() { return Err(InkError::NotFinite); }
    if len < 1e-6 { return Ok(vec![stroke.clone()]); }
    let offset = |t, h: f64| {
        let mut p = lerp(&a, &b, t);
        p.x -= dy / len * h;
        p.y += dx / len * h;
        p
    };
    let amp = height.clamp(0.5, 16.0);
    if pattern == 5 {
        let gap = amp.max(stroke.width);
        return Ok([-gap, gap].map(|h| Stroke { points: vec![offset(0.0, h), offset(1.0, h)], ..*stroke }).into());
    }
    let steps = if pattern == 3 { 16 } else { 4 };
    let cycles = (len / (width.clamp(1.0, 32.0) * 2.0)).round().clamp(1.0, (MAX_POINTS / steps) as f64) as usize;
    let n = cycles * steps;
    let points = (0..=n).map(|i| {
        let phase = (i % steps) as f64 / steps as f64;
        let h = (std::f64::consts::TAU * phase).sin() * amp.min(len / 2.0);
        offset(i as f64 / n as f64, h)
    }).collect();
    Ok(vec![Stroke { points, ..*stroke }])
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
