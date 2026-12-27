//! 自然美化只作用于定型的笔迹。v2 = [2, 强度 1..100, 完整 v1]。
//! 不改采样数、笔尖参数和端点坐标。调强度始终从同一份原迹重算，恢复时直接取回原字节。

use crate::{codec::decode_raw, InkError, InkPoint, Stroke, Tool, FORMAT_VERSION};

const NATURAL_VERSION: u8 = 2;

pub fn original(bytes: &[u8]) -> Result<(&[u8], u8), InkError> {
    match bytes {
        [NATURAL_VERSION, strength @ 1..=100, FORMAT_VERSION, ..] => Ok((&bytes[2..], *strength)),
        [NATURAL_VERSION, ..] => Err(InkError::InvalidEffect),
        _ => Ok((bytes, 0)),
    }
}

/// 正值表示两段仍然同向。转折越急，允许跨越的范围越小。
fn alignment(a: InkPoint, p: InkPoint, b: InkPoint) -> f64 {
    let (ux, uy) = (p.x - a.x, p.y - a.y);
    let (vx, vy) = (b.x - p.x, b.y - p.y);
    let spans = ((ux * ux + uy * uy) * (vx * vx + vy * vy)).sqrt();
    if spans == 0.0 {
        return 0.0;
    }
    ((ux * vx + uy * vy) / spans * 1.6).clamp(0.0, 1.0)
}

/// 在旧版平滑轨迹上再处理较长的波浪。用原始采样求投影比例，避免慢写的密集点
/// 把快写的稀疏点拉偏。只在原有轨迹内部插值，轮廓不会超出已存的 v2 包围盒。
fn smooth_path(raw: &[InkPoint], pts: &mut [InkPoint], width: f64, amount: f64) -> bool {
    const WINDOW: usize = 6;
    let reach = (width * 4.5).clamp(3.0, 9.0);
    let limit = (width * 0.85).clamp(0.4, 2.0);
    let mut changed = false;
    // 只缓存已覆盖的几个位置，避免将新坐标传给后续点。
    let mut history = [(pts[0].x, pts[0].y); WINDOW];
    for i in 1..raw.len() - 1 {
        let p = raw[i];
        let local = alignment(raw[i - 1], p, raw[i + 1]);
        let (x, y) = (pts[i].x, pts[i].y);
        let (mut sx, mut sy, mut weight) = (0.0, 0.0, 1.0);
        for k in 1..=WINDOW.min(i).min(raw.len() - i - 1) {
            let (a, b) = (raw[i - k], raw[i + k]);
            let (dx, dy) = (b.x - a.x, b.y - a.y);
            let len2 = dx * dx + dy * dy;
            // 不能隔着转角或回钩取平均。
            if k > 1
                && (len2 > 4.0 * reach * reach
                    || alignment(a, raw[i - k + 1], raw[i - k + 2]) == 0.0
                    || alignment(raw[i + k - 2], raw[i + k - 1], b) == 0.0)
            {
                break;
            }
            let w = if k == 1 { local } else { alignment(a, p, b) };
            if w == 0.0 || len2 == 0.0 {
                break;
            }
            let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / len2).clamp(0.0, 1.0);
            let (ax, ay) = history[(i - k) % WINDOW];
            let b = pts[i + k];
            sx += (ax - x + (b.x - ax) * t) * w;
            sy += (ay - y + (b.y - ay) * t) * w;
            weight += w;
        }
        history[i % WINDOW] = (x, y);
        let scale = amount * local / weight.max((sx * sx + sy * sy).sqrt() / limit);
        pts[i].x += sx * scale;
        pts[i].y += sy * scale;
        changed |= pts[i].x != p.x || pts[i].y != p.y;
    }
    changed
}

fn smooth(stroke: &mut Stroke, strength: u8) -> bool {
    if strength == 0 || stroke.points.len() < 3 || stroke.tool == Tool::HIGHLIGHTER {
        return false;
    }
    let pts = &stroke.points;
    // 图形工具用无倾角的等宽针管笔生成闭合轮廓或折返箭头。
    if stroke.tool == Tool::FINELINER
        && !stroke.has_tilt
        && !stroke.has_azimuth
        && (pts.first() == pts.last() || (pts.len() == 5 && pts[1] == pts[3]))
    {
        return false;
    }
    let amount = f64::from(strength) / 100.0;
    let limit = (stroke.width * 0.45).clamp(0.25, 2.0);
    let mut changed = false;
    let raw = stroke.points.clone();
    let pts = &mut stroke.points;
    for i in 1..pts.len() - 1 {
        let (prev, p, next) = (raw[i - 1], raw[i], raw[i + 1]);
        let (ux, uy) = (p.x - prev.x, p.y - prev.y);
        let (vx, vy) = (next.x - p.x, next.y - p.y);
        let (dx, dy) = (ux + vx, uy + vy);
        let len = (dx * dx + dy * dy).sqrt();
        let spans = ((ux * ux + uy * uy) * (vx * vx + vy * vy)).sqrt();
        if len == 0.0 || spans == 0.0 {
            continue;
        }
        // 直段上衰减高频误差，转折处逐渐减弱，直角、回钩和急转处完全保留。
        let weight = amount * ((ux * vx + uy * vy) / spans * 2.0).clamp(0.0, 1.0);
        let offset = ((ux * dy - uy * dx) / len).clamp(-limit, limit) * 0.48 * weight;
        let out = &mut pts[i];
        out.x -= offset * dy / len;
        out.y += offset * dx / len;
        // 只抑制孤立压感尖峰，保留提按与收锋。
        if (p.pressure - prev.pressure) * (p.pressure - next.pressure) > 0.0 {
            let delta = (prev.pressure + next.pressure) * 0.5 - p.pressure;
            out.pressure += delta.clamp(-0.12, 0.12) * 0.4 * weight;
        }
        changed |= *out != p;
    }
    let amount = amount * (1.5 - 0.5 * amount);
    changed |= smooth_path(&raw, pts, stroke.width, amount);
    // 圆珠笔没有钢笔的自然收尖。只让抬笔前的最后一小段逐渐变细，不改变擦断处。
    if stroke.tool == Tool::BALLPOINT && !stroke.cut_end {
        let span = 2.0 * stroke.width;
        let mut distance = 0.0;
        for i in (1..pts.len()).rev() {
            if distance >= span {
                break;
            }
            let p = pts[i];
            pts[i].pressure *= 1.0 - amount * (1.0 - distance / span);
            changed |= pts[i].pressure != p.pressure;
            distance += (p.x - pts[i - 1].x).hypot(p.y - pts[i - 1].y);
        }
    }
    changed
}

pub(crate) fn decode_styled(bytes: &[u8]) -> Result<Stroke, InkError> {
    let (raw, strength) = original(bytes)?;
    let mut stroke = decode_raw(raw)?;
    smooth(&mut stroke, strength);
    Ok(stroke)
}

/// 未美化的笔画沿用原擦除路径。美化的笔画只在切割后重算剩余段的显示轨迹。
pub fn erase_path(
    bytes: &[u8],
    centers: &[[f64; 2]],
    radius: f64,
) -> Result<Option<Vec<Stroke>>, InkError> {
    let (raw, strength) = original(bytes)?;
    let pair = |stroke: Stroke| {
        let shown = (strength != 0).then(|| {
            let mut display = stroke.clone();
            smooth(&mut display, strength);
            display.points
        });
        (stroke, shown)
    };
    let mut pieces = vec![pair(decode_raw(raw)?)];
    let mut touched = false;
    for &[cx, cy] in centers {
        let mut next = Vec::with_capacity(pieces.len() + 1);
        for (stroke, shown) in pieces {
            let path = shown.as_deref().unwrap_or(&stroke.points);
            match crate::geometry::erase_on(&stroke, path, cx, cy, radius) {
                Some(cut) => {
                    touched = true;
                    next.extend(cut.into_iter().map(pair));
                }
                None => next.push((stroke, shown)),
            }
        }
        pieces = next;
    }
    Ok(touched.then(|| pieces.into_iter().map(|(stroke, _)| stroke).collect()))
}

/// 没有可见变化时不替换元素，避免产生多余的撤销和同步记录。
pub fn restyle(bytes: &[u8], strength: u8) -> Result<Option<(Vec<u8>, Stroke)>, InkError> {
    if strength > 100 {
        return Err(InkError::InvalidEffect);
    }
    let (raw, previous) = original(bytes)?;
    let mut stroke = decode_raw(raw)?;
    if strength == previous {
        return Ok(None);
    }
    if strength == 0 {
        return Ok(Some((raw.to_vec(), stroke)));
    }
    if !smooth(&mut stroke, strength) {
        return Ok(None);
    }
    let mut styled = Vec::with_capacity(raw.len() + 2);
    styled.extend_from_slice(&[NATURAL_VERSION, strength]);
    styled.extend_from_slice(raw);
    Ok(Some((styled, stroke)))
}
