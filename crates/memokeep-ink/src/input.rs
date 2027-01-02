//! 只在书写阶段处理。保存最终的坐标和压力，回放、擦除不再平滑。
use crate::{adjust_pressure, InkPoint, Stroke, Tool, ToolStyle};

/// 两遍对称滤波，等速直线没有相位滞后。首尾锁定，追加点只影响末端局部。
pub fn stabilize(points: &[InkPoint], amount: f64) -> Vec<InkPoint> {
    let mut points = points.to_vec();
    smooth_samples(&mut points, amount, 1.0, true);
    points
}

fn smooth_samples(points: &mut [InkPoint], amount: f64, scale: f64, pressure: bool) {
    if points.len() < 3 || !amount.is_finite() || amount <= 0.0 {
        return;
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
            if pressure {
                points[i].pressure += weight * (prev.pressure + next.pressure - 2.0 * p.pressure);
            }
            prev = p;
        }
    }
}

// 只处理新落笔的输入。没有这些选项的旧草稿沿用原先的计算。
#[derive(Clone, Copy, Default)]
pub struct PenInput {
    pub soft_start: bool,
    pub adaptive: bool,
    pub pressure: bool,
    pub history: usize,
}

// 以时间控制压力响应。首尾保持真值，均匀提按不被抹平，重复时间戳不参与估速。
fn smooth_pressure(points: &mut [InkPoint]) {
    if points.len() < 3 { return; }
    let mut prev = points[0];
    for i in 1..points.len() - 1 {
        let p = points[i];
        let next = points[i + 1];
        let (a, b) = (p.t - prev.t, next.t - p.t);
        if a >= 1.0 && b >= 1.0 && a.max(b) <= 32.0 {
            let target = (prev.pressure * b + next.pressure * a) / (a + b);
            let weight = 6.0 / (6.0 + a + b);
            points[i].pressure += ((target - p.pressure) * weight).clamp(-0.10, 0.10);
        }
        prev = p;
    }
}

// 比较转向角的余弦平方，避免逐点求角度。重复坐标没有有效方向。
fn turns(a: InkPoint, p: InkPoint, b: InkPoint, cos2: f64) -> bool {
    let (x, y, u, v) = (p.x - a.x, p.y - a.y, b.x - p.x, b.y - p.y);
    let dot = x * u + y * v;
    dot < 0.0 || dot * dot < cos2 * (x * x + y * y) * (u * u + v * v)
}

fn corner(a: InkPoint, p: InkPoint, b: InkPoint) -> bool {
    turns(a, p, b, 0.25) // 60°
}

fn distance(a: InkPoint, b: InkPoint) -> f64 {
    let (x, y) = (a.x - b.x, a.y - b.y);
    (x * x + y * y).sqrt()
}

// 按屏幕弧长就近取已有样本，不在稀疏长线内插点；始终保留起止、转折和提按。
fn spatial_samples(points: &mut Vec<InkPoint>, spacing: f64) {
    let last = points.len() - 1;
    let mut prev = points[0];
    let mut saved = 1;
    let mut arc = distance(prev, points[1]);
    for i in 1..last {
        let p = points[i];
        let next = points[i + 1];
        let step = distance(p, next);
        let peak = (p.pressure - prev.pressure) * (next.pressure - p.pressure) < 0.0
            && (p.pressure - points[saved - 1].pressure).abs() > 0.035;
        // 小字的圈和弧不能被抽成三角形。相对上次保留点已偏转约 15° 就提前取点。
        if arc + 0.5 * step >= spacing || peak || turns(points[saved - 1], p, next, 0.933) {
            points[saved] = p;
            saved += 1;
            arc = 0.0;
        }
        prev = p;
        arc += step;
    }
    points[saved] = points[last];
    points.truncate(saved + 1);
}

fn stabilize_pen(points: &mut Vec<InkPoint>, amount: f64, scale: f64) {
    if points.len() < 3 || !amount.is_finite() || amount <= 0.0 { return; }
    let amount = amount.min(1.0);
    let spacing = (0.5 + 5.0 * amount).min(2.0) / scale;
    spatial_samples(points, spacing);
    let weight = 0.25 * amount.sqrt();
    let last = points.len() - 1;
    for _ in 0..2 {
        let mut prev = points[0];
        for i in 1..last {
            let p = points[i];
            let next = points[i + 1];
            // 小圈和尖角的点比直线密，按实际距离复核折角，避免把单点突刺锁死。
            if corner(prev, p, next) {
                let reach = 4.0 / scale;
                let mut a = i - 1;
                let mut b = i + 1;
                while a > 0 && i - a < 6 && distance(points[a], p) < reach { a -= 1; }
                while b < last && b - i < 6 && distance(points[b], p) < reach { b += 1; }
                if corner(points[a], p, points[b]) {
                    prev = p;
                    continue;
                }
            }
            let dx = (prev.x - p.x) + (next.x - p.x);
            let dy = (prev.y - p.y) + (next.y - p.y);
            let dt = next.t - prev.t;
            let velocity = if (1.0..=64.0).contains(&dt) {
                distance(prev, next) * scale / dt
            } else { 0.3 };
            // 低速压抖，快划降低干预；邻点过远时限制单点位移。
            let speed = (1.3 / (1.0 + velocity)).clamp(0.35, 1.15);
            let k = weight * speed * (2.0 - (dx * dx + dy * dy) / (4.0 * spacing * spacing)).clamp(0.0, 1.0);
            points[i].x += k * dx;
            points[i].y += k * dy;
            prev = p;
        }
    }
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

// 在原始采样上估算屏幕速度。只看已经走过的路程，连续补点不改变前一段的速度。
// 按时间滤波，重复时间沿用上一段，长时间停笔后重置。
fn art_pressure(points: &mut [InkPoint], gain: f64, speed: f64, scale: f64, limit_turn: bool) {
    let sensitivity = if gain.is_finite() { 0.205 * gain.clamp(0.0, 2.0).sqrt() } else { 0.0 };
    let mut motion: Option<f64> = None;
    for i in 0..points.len() {
        let p = points[i];
        if speed > 0.0 && i > 0 {
            let prev = points[i - 1];
            let dt = p.t - prev.t;
            if (1.0..=64.0).contains(&dt) {
                let length = if limit_turn { distance(prev, p) } else { (p.x - prev.x).hypot(p.y - prev.y) };
                let v = length * scale / dt;
                let bias = (0.35 - v) / (0.35 + v);
                // 转向的减速不等于加压，保留真实重按带来的变化。
                let turning = limit_turn && i >= 2 && corner(points[i - 2], prev, p);
                motion = Some(motion.map_or(bias, |old| {
                    if turning && bias > old { old } else { old + (bias - old) * dt / (dt + 9.0) }
                }));
            } else if !(0.0..1.0).contains(&dt) {
                motion = None;
            }
        }
        // 中压附近灵敏，极轻和极重处平缓。速度单独作用，关闭压感仍能提按。
        let x = 2.0 * p.pressure.clamp(0.0, 1.0) - 1.0;
        let pressure = sensitivity * 1.8 * x / (1.0 + 0.8 * x * x);
        points[i].pressure = 0.5 + pressure + 0.16 * speed * motion.unwrap_or(0.0);
    }
}

pub fn shape_input(
    stroke: &mut Stroke,
    gain: f64,
    amount: f64,
    zoom: f64,
    speed: f64,
    tolerance: f64,
) {
    shape_pen_input(stroke, gain, amount, zoom, speed, tolerance, PenInput::default());
}

pub fn shape_pen_input(
    stroke: &mut Stroke,
    gain: f64,
    amount: f64,
    zoom: f64,
    speed: f64,
    tolerance: f64,
    pen: PenInput,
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
    if pen.pressure { smooth_pressure(pts); }
    if stroke.tool == Tool::ART_PEN {
        art_pressure(pts, gain, speed, scale, pen.pressure);
    } else {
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
    }
    // 临时续段的历史只用于预热压力和速度，已经显示过的部分不能再叠一层墨。
    if pen.history > 0 && pen.history < pts.len() {
        pts.drain(..pen.history);
    }
    if pen.adaptive {
        stabilize_pen(pts, amount, scale);
    } else {
        smooth_samples(pts, amount, scale, !pen.pressure);
    }
    if tolerance > 0.0 {
        crate::geometry::compact_points(pts, tolerance);
    }
    let span = if stroke.tool == Tool::ART_PEN { ART_TAPER } else { ToolStyle::of(stroke.tool).taper } * stroke.width;
    if span > tolerance.max(0.0) && pts.len() >= 2 {
        complete_taper(pts, span, tolerance.max(0.0));
    }
}

// 快划出锋最长占 1.5 个笔宽，稀疏采样的补点范围与之保持一致。
const ART_TAPER: f64 = 1.5;

fn ease(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

// 沿末段回看一至三个笔宽。提笔、斜撇和折后上挑多收锋，重按顿笔少收锋。
// 在叠加笔尖方向反差之前判断提按，避免横转竖本身被误判为加压。
fn release(points: &[InkPoint], width: f64, zoom: f64, speed: f64) -> f64 {
    let last = points.len() - 1;
    let end = points[last];
    let mut pivot = last;
    let mut i = last;
    let mut arc = 0.0;
    while i > 0 && arc < 3.0 * width {
        let (a, b) = (points[i - 1], points[i]);
        arc += (b.x - a.x).hypot(b.y - a.y);
        i -= 1;
        if pivot == last && arc >= width { pivot = i; }
    }
    let p = points[pivot];
    let (dx, dy) = (end.x - p.x, end.y - p.y);
    let len = dx.hypot(dy).max(1e-6);
    let (ax, ay) = (p.x - points[i].x, p.y - points[i].y);
    let before = ax.hypot(ay);
    let turn = if before > 1e-6 { 1.0 - (ax * dx + ay * dy) / (before * len) } else { 0.0 };
    let hook = (-dy / len).max(0.0) * turn.min(1.0);
    let diagonal = (2.0 * dx * dy / (len * len)).abs();
    let dt = end.t - p.t;
    let motion = if dt >= 1.0 && zoom.is_finite() && zoom > 0.0 && speed.is_finite() {
        let v = len * zoom / dt;
        speed * (v - 0.25) / (v + 0.25)
    } else { 0.0 };
    let lift = (p.pressure - end.pressure).max(0.0);
    (0.46 + 0.46 * motion + 1.4 * (0.5 - end.pressure) + 1.2 * lift
        + 0.14 * diagonal + 0.20 * hook).clamp(0.08, 0.82)
}

/// 把实际出墨宽度写进压力。运笔时保持笔腹，完成后才收尾；短点没有首尾重叠的收锋区。
pub fn shape_art_tip(stroke: &mut Stroke, contrast: f64, angle: f64, zoom: f64, speed: f64, finished: bool) {
    let points = &stroke.points;
    if points.len() < 2 || stroke.width <= 0.0 { return; }
    let width = stroke.width;
    let distance = |a: InkPoint, b: InkPoint| (b.x - a.x).hypot(b.y - a.y);
    let total: f64 = points.windows(2).map(|p| distance(p[0], p[1])).sum();
    // 长笔的临时续写段即使只有两个点，也应延续整笔的方向反差。
    let strength = if stroke.cut_start || stroke.cut_end { 1.0 } else { ease((total / width - 0.45) / 1.8) };
    let start = if stroke.cut_start { 0.0 } else { (0.24 + 1.3 * (0.5 - points[0].pressure)).clamp(0.06, 0.52) };
    let end = if finished && !stroke.cut_end && total > width {
        release(points, width, zoom, speed.clamp(0.0, 1.0)) * ease(total / width - 1.0)
    } else { 0.0 };
    // 顿笔只收最末一小段，提笔越明显，出锋越长。
    let tail = width * (0.65 + end).min(ART_TAPER);
    let thinning = ToolStyle::of(stroke.tool).thinning;
    // 保留原有横竖反差，在更宽的压力范围里为提按和收锋留出空间。
    let original = ToolStyle::of(Tool::ART_PEN_V1).thinning;
    apply_contrast(stroke, contrast.min(1.0) * strength * original / thinning, angle);
    let points = &mut stroke.points;
    let mut run = 0.0;
    for i in 0..points.len() {
        if i > 0 { run += distance(points[i - 1], points[i]); }
        let entry = start * (1.0 - ease(run / (0.8 * width)));
        let exit = end * (1.0 - ease((total - run) / tail));
        let p = &mut points[i].pressure;
        let body = (1.0 + 2.0 * thinning * (*p - 0.5)).clamp(0.40, 1.65);
        let factor = body * (1.0 - strength * entry.max(exit));
        *p = (0.5 + (factor - 1.0) / (2.0 * thinning)).clamp(0.0, 1.0);
    }
}

/// 在已经防抖、补点的中心线上按弧长收尖。用 v1 压力和两端免收尖标记固化结果，
/// 旧画布仍走原轮廓算法，重放或擦除时不再对新笔锋叠加一次固定收尖。
pub fn shape_tip(stroke: &mut Stroke, sharpness: f64) {
    shape_pen_tip(stroke, sharpness, false);
}

pub fn shape_pen_tip(stroke: &mut Stroke, sharpness: f64, soft_start: bool) {
    let span = ToolStyle::of(stroke.tool).taper * stroke.width;
    let pts = &mut stroke.points;
    if !sharpness.is_finite() || span <= 0.0 || pts.len() < 2 { return; }
    let length = |a: InkPoint, b: InkPoint| if soft_start { distance(a, b) } else { (a.x - b.x).hypot(a.y - b.y) };
    let total: f64 = pts.windows(2).map(|pair| length(pair[0], pair[1])).sum();
    if total < 1e-6 { return; }
    // 从单点过渡到短横时，两端不能同时收成细丝。只改新钢笔的输入，不改剪断端。
    let mut sharpness = sharpness.clamp(0.0, 1.0);
    if soft_start && !stroke.cut_start && !stroke.cut_end {
        sharpness *= ease((total / stroke.width - 0.35) / 1.65);
        // 两端收尖区相遇时，稀疏采样可能正好跳过最宽处。只在缺少笔腹时补一个点。
        if sharpness > 0.0 && total <= 2.0 * span {
            let middle = 0.5 * total;
            let mut left = middle;
            for i in 1..pts.len() {
                let step = distance(pts[i - 1], pts[i]);
                if step >= left {
                    if left.min(step - left) > 0.1 * middle {
                        pts.insert(i, interpolate(pts[i - 1], pts[i], left / step));
                    }
                    break;
                }
                left -= step;
            }
        }
    }
    let span = span.min(total * 0.5);
    let mut run = 0.0;
    for i in 0..pts.len() {
        if i > 0 { run += length(pts[i - 1], pts[i]); }
        let start = if stroke.cut_start { span } else { run };
        let end = if stroke.cut_end { span } else { total - run };
        let weight = (1.0 - start.min(end) / span).clamp(0.0, 1.0);
        pts[i].pressure *= 1.0 - sharpness * weight;
    }
    stroke.cut_start = true;
    stroke.cut_end = true;
}

fn interpolate(from: InkPoint, to: InkPoint, k: f64) -> InkPoint {
    InkPoint {
        x: from.x + (to.x - from.x) * k,
        y: from.y + (to.y - from.y) * k,
        t: from.t + (to.t - from.t) * k,
        pressure: from.pressure + (to.pressure - from.pressure) * k,
        ..from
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
    if stroke.tool.is_art_pen() {
        // 分别计算入笔和出笔的反差再取平均。快慢不一的折角不会偏向长边，回钩也不会抵消。
        let mut incoming = None;
        for i in 0..points.len() {
            let outgoing = points.get(i + 1).and_then(|q| {
                let (dx, dy) = (q.x - points[i].x, q.y - points[i].y);
                let d2 = dx * dx + dy * dy;
                (d2 > 1e-12).then(|| (dx * sin - dy * cos).powi(2) / d2 - 0.5)
            });
            let bias = match (incoming, outgoing) {
                (Some(a), Some(b)) => (a + b) * 0.5,
                (a, b) => a.or(b).unwrap_or(0.0),
            };
            points[i].pressure = (points[i].pressure + contrast.min(1.0) * bias).clamp(0.0, 1.0);
            incoming = outgoing;
        }
        return;
    }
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
