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
