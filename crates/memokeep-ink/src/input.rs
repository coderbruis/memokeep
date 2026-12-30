//! 只在书写阶段处理。保存最终的坐标和压力，回放、擦除不再平滑。
use crate::{adjust_pressure, InkPoint, Stroke, ToolStyle};

/// 两遍对称滤波，等速直线没有相位滞后。首尾锁定，追加点只影响末端局部。
pub fn stabilize(points: &[InkPoint], amount: f64) -> Vec<InkPoint> {
    smooth(points.to_vec(), amount, 1.0)
}

fn smooth(mut points: Vec<InkPoint>, amount: f64, scale: f64) -> Vec<InkPoint> {
    if points.len() < 3 || !amount.is_finite() || amount <= 0.0 {
        return points;
    }
    let strength = amount.min(1.0).sqrt();
    let weight = 0.25 * strength;
    // 小范围的来回摆动仍需平滑。对大幅偏离邻点中线的折角逐渐减弱处理。
    let limit2 = ((0.8 + 3.3 * amount.min(1.0)) / scale).powi(2);
    for _ in 0..2 {
        let mut prev = points[0];
        for i in 1..points.len() - 1 {
            let p = points[i];
            let next = points[i + 1];
            let dx = (prev.x - p.x) + (next.x - p.x);
            let dy = (prev.y - p.y) + (next.y - p.y);
            let deviation2 = (dx * dx + dy * dy) * 0.25;
            let k = weight * (2.0 - deviation2 / limit2).clamp(0.0, 1.0);
            points[i].x += k * dx;
            points[i].y += k * dy;
            points[i].pressure += weight * (prev.pressure + next.pressure - 2.0 * p.pressure);
            prev = p;
        }
    }
    points
}

/// 以屏幕距离和时间调节笔锋。相邻两段合并估速，避免单个密集采样造成粗细跳变。
fn speed_bias(a: InkPoint, b: InkPoint, scale: f64) -> f64 {
    let dt = b.t - a.t;
    if !(1.0..=64.0).contains(&dt) {
        return 0.0;
    }
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let speed = (dx * dx + dy * dy).sqrt() * scale / dt;
    // 慢写略饱满，快写略纤细。速度在 0.45 CSS px/ms 附近不改变原有力度。
    0.16 * (0.45 - speed) / (0.45 + speed)
}

pub fn shape_input(
    stroke: &mut Stroke,
    gain: f64,
    amount: f64,
    zoom: f64,
    speed: f64,
    tolerance: f64,
) {
    let scale = if zoom.is_finite() && zoom > 0.0 {
        zoom
    } else {
        1.0
    };
    let speed = if speed.is_finite() {
        speed.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let pts = &mut stroke.points;
    for i in 0..pts.len() {
        let bias = if speed > 0.0 {
            speed
                * speed_bias(
                    pts[i.saturating_sub(1)],
                    pts[(i + 1).min(pts.len() - 1)],
                    scale,
                )
        } else {
            0.0
        };
        pts[i].pressure = adjust_pressure(pts[i].pressure + bias, gain);
    }
    *pts = smooth(std::mem::take(pts), amount, scale);
    if tolerance > 0.0 {
        crate::geometry::compact_points(pts, tolerance);
    }
    let span = ToolStyle::of(stroke.tool).taper * stroke.width;
    if span > tolerance.max(0.0) && pts.len() >= 2 {
        complete_taper(pts, span, tolerance.max(0.0));
    }
}

/// 在已经防抖、补点的中心线上按弧长收尖。用 v1 压力和两端免收尖标记固化结果，
/// 旧画布仍走原轮廓算法，重放或擦除时不再对新笔锋叠加一次固定收尖。
pub fn shape_tip(stroke: &mut Stroke, sharpness: f64) {
    let span = ToolStyle::of(stroke.tool).taper * stroke.width;
    let pts = &mut stroke.points;
    if !sharpness.is_finite() || span <= 0.0 || pts.len() < 2 { return; }
    let distance = |a: &InkPoint, b: &InkPoint| (a.x - b.x).hypot(a.y - b.y);
    let total: f64 = pts.windows(2).map(|pair| distance(&pair[0], &pair[1])).sum();
    if total < 1e-6 { return; }
    let span = span.min(total * 0.5);
    let mut run = 0.0;
    for i in 0..pts.len() {
        if i > 0 { run += distance(&pts[i - 1], &pts[i]); }
        let start = if stroke.cut_start { span } else { run };
        let end = if stroke.cut_end { span } else { total - run };
        let weight = (1.0 - start.min(end) / span).clamp(0.0, 1.0);
        pts[i].pressure *= 1.0 - sharpness.clamp(0.0, 1.0) * weight;
    }
    stroke.cut_start = true;
    stroke.cut_end = true;
}

// 快划时可能一段就跨过整个收尖区，只有两个尖端会使整笔变成细丝。
// 仅在两端缺少过渡点时补点。短笔在中点相遇，长笔最多补两个点。
fn complete_taper(points: &mut Vec<InkPoint>, span: f64, tolerance: f64) {
    let last = points.len() - 1;
    let a = points[0];
    let b = points[last];
    let second = points[1]; // 两点快划补完尾端后，points[1] 不再是原始终点。
    let start = (a.x - second.x).hypot(a.y - second.y);
    let end = (b.x - points[last - 1].x).hypot(b.y - points[last - 1].y);
    let interpolate = |from: InkPoint, to: InkPoint, k: f64| InkPoint {
        x: from.x + (to.x - from.x) * k,
        y: from.y + (to.y - from.y) * k,
        t: from.t + (to.t - from.t) * k,
        pressure: from.pressure + (to.pressure - from.pressure) * k,
        ..from
    };
    if last == 1 && start <= 2.0 * span {
        if start > 2.0 * tolerance {
            points.insert(1, interpolate(a, b, 0.5));
        }
        return;
    }
    if end > span + tolerance {
        points.insert(last, interpolate(b, points[last - 1], span / end));
    }
    if start > span + tolerance {
        points.insert(1, interpolate(a, second, span / start));
    }
}


/// 流线按屏幕距离对坐标做双向低通，保留首尾与原始压力。独立于局部防抖和采样频率。
pub fn streamline(points: &mut [InkPoint], amount: f64, zoom: f64) {
    if points.len() < 3 || !amount.is_finite() || amount <= 0.0 { return; }
    let span = (12.0 * amount.min(1.0).powi(2)) / zoom.max(0.01);
    let last = points.len() - 1;
    let mut forward = Vec::with_capacity(points.len());
    let filter = |a: InkPoint, b: InkPoint, (x, y): (f64, f64)| {
        let d = (b.x - a.x).hypot(b.y - a.y);
        let k = 1.0 - (-d / span).exp();
        (x + k * (b.x - x), y + k * (b.y - y))
    };
    forward.push((points[0].x, points[0].y));
    for i in 1..=last {
        forward.push(filter(points[i-1], points[i], forward[i-1]));
    }
    let mut next = points[last];
    let mut back = (next.x, next.y);
    for i in (1..last).rev() {
        back = filter(next, points[i], back);
        next = points[i];
        points[i].x = (forward[i].0 + back.0) / 2.0;
        points[i].y = (forward[i].1 + back.1) / 2.0;
    }
}

/// 沿笔尖方向的笔画变细，垂直方向变粗。反差写入压力，扁平度仍单独控制笔尖轮廓。
pub fn apply_contrast(stroke: &mut Stroke, contrast: f64, angle: f64) {
    if !contrast.is_finite() || contrast <= 0.0 || !angle.is_finite() { return; }
    let (sin, cos) = angle.sin_cos();
    let points = &mut stroke.points;
    for i in 0..points.len() {
        let a = points[i.saturating_sub(1)];
        let b = points[(i + 1).min(points.len() - 1)];
        let (dx, dy) = (b.x - a.x, b.y - a.y);
        let len = dx.hypot(dy);
        if len < 1e-6 { continue; }
        let normal = (dx * sin - dy * cos) / len;
        let bias = contrast.min(1.0) * (normal * normal - 0.5);
        points[i].pressure = (points[i].pressure + bias).clamp(0.0, 1.0);
    }
}
