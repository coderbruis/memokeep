//! 笔画轮廓：把采样点变成一个封闭多边形，各端按同一算法渲染，画出来完全一致。
//!
//! 思路参考 perfect-freehand（MIT，Steve Ruiz）：按压力算每点半径，沿法线向两侧偏移得到左右边，两端加半圆笔帽。
//! 版权声明见仓库根目录 `THIRD_PARTY_NOTICES.md`。
//!
//! 轮廓严格经过保存的点，不再做平滑（防抖在输入阶段完成，见 [`crate::stabilize`]），
//! 所以局部擦除切开后，剩余部分与原来完全重合。半径在压力半径的基础上乘以两个不大于 1 的系数：
//! 两端收尖（被擦断的一端不收尖）和扁笔尖的方向系数，因此轮廓一定落在 [`crate::bounds`] 之内。

use std::f64::consts::PI;

use crate::geometry::{radius, ToolStyle};
use crate::model::{Nib, Stroke, Tool};

/// 半圆笔帽的分段数。
const CAP_SEGMENTS: usize = 8;
/// 圆点（只有一个有效点的笔画）的分段数。
const DOT_SEGMENTS: usize = 16;
/// 收尖处最细为原半径的比例。
const MIN_TAPER: f64 = 0.18;
/// 扁笔尖顺着笔尖方向写时最细为原半径的比例。
const MIN_NIB: f64 = 0.12;

struct Sample {
    x: f64,
    y: f64,
    r: f64,
}

/// 计算笔画轮廓，返回按顺序连接的多边形顶点（不重复首点）。空笔画返回空。
pub fn outline(stroke: &Stroke) -> Vec<[f64; 2]> {
    let samples = samples(stroke);
    match samples.as_slice() {
        [] => Vec::new(),
        _ if stroke.tool.is_art_pen() => art_outline(samples, stroke.nib),
        [only] => circle(only.x, only.y, only.r),
        _ => ribbon(&samples, stroke.nib),
    }
}

/// 去掉重合点（保留较大半径），再按收尖调整每点半径。
fn samples(stroke: &Stroke) -> Vec<Sample> {
    let style = ToolStyle::of(stroke.tool);
    let mut out: Vec<Sample> = Vec::with_capacity(stroke.points.len());
    for p in &stroke.points {
        let r = radius(stroke.width, style.thinning, p.pressure);
        match out.last_mut() {
            Some(prev) if (prev.x - p.x).hypot(prev.y - p.y) < 1e-6 => prev.r = prev.r.max(r),
            _ => out.push(Sample { x: p.x, y: p.y, r }),
        }
    }
    let n = out.len();
    if n < 2 { return out; }
    if style.taper == 0.0 { return out; }
    let mut run = vec![0.0; n];
    for i in 1..n { run[i] = run[i - 1] + (out[i].x - out[i - 1].x).hypot(out[i].y - out[i - 1].y); }
    let total = run[n - 1];
    let span = (style.taper * stroke.width).max(1e-9);
    for (i, s) in out.iter_mut().enumerate() {
        let from_start = if stroke.cut_start { 1.0 } else { run[i] / span };
        let to_end = if stroke.cut_end { 1.0 } else { (total - run[i]) / span };
        if stroke.tool == Tool::ART_PEN_V1 {
            // 起笔略顿、收笔渐细；先按实际弧长计算，避免横竖方向改变收锋长度。
            let ease = |t: f64| { let t = t.min(1.0); t * t * (3.0 - 2.0 * t) };
            s.r *= (0.72 + 0.28 * ease(2.0 * from_start)).min(0.25 + 0.75 * ease(to_end));
            continue;
        }
        let k = from_start.min(to_end);
        if k < 1.0 { s.r *= k.max(MIN_TAPER); }
    }
    out
}

fn circle(cx: f64, cy: f64, r: f64) -> Vec<[f64; 2]> {
    (0..DOT_SEGMENTS)
        .map(|i| {
            let a = 2.0 * PI * i as f64 / DOT_SEGMENTS as f64;
            [cx + r * a.cos(), cy + r * a.sin()]
        })
        .collect()
}

/// 单位法线（切线逆时针转 90°）。
fn normal(s: &[Sample], i: usize) -> (f64, f64) {
    let a = &s[i.saturating_sub(1)];
    let b = &s[(i + 1).min(s.len() - 1)];
    segment_normal(a, b)
}

fn segment_normal(a: &Sample, b: &Sample) -> (f64, f64) {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let len = dx.hypot(dy);
    if len == 0.0 { (0.0, 1.0) } else { (-dy / len, dx / len) }
}

/// 以落笔处为原点，把固定朝向的椭圆笔尖拉伸成圆，再把轮廓映回画布。
/// 点、转角、笔帽和直线使用同一笔尖，短轴有下限，极扁的笔尖也不会断墨。
fn art_outline(mut s: Vec<Sample>, nib: Option<Nib>) -> Vec<[f64; 2]> {
    let (ox, oy) = (s[0].x, s[0].y);
    let nib = nib.unwrap_or(Nib { flatness: 0.0, angle: 0.0 });
    let aspect = 1.0 - (1.0 - MIN_NIB) * nib.flatness.clamp(0.0, 1.0);
    let (sin, cos) = nib.angle.sin_cos();
    for p in &mut s {
        let (x, y) = (p.x - ox, p.y - oy);
        p.x = x * cos + y * sin;
        p.y = (y * cos - x * sin) / aspect;
    }
    let mut out = if s.len() == 1 { circle(0.0, 0.0, s[0].r) } else { rounded_ribbon(&s) };
    for p in &mut out {
        let (x, y) = (p[0], p[1] * aspect);
        *p = [ox + x * cos - y * sin, oy + x * sin + y * cos];
    }
    out
}

fn rounded_ribbon(s: &[Sample]) -> Vec<[f64; 2]> {
    let mut out = Vec::with_capacity(2 * s.len() + 2 * CAP_SEGMENTS);
    let mut right = Vec::with_capacity(s.len());
    let mut prev = segment_normal(&s[0], &s[1]);
    let start = (-prev.1).atan2(-prev.0);
    for (i, p) in s.iter().enumerate() {
        let next = s.get(i + 1).map_or(prev, |q| segment_normal(p, q));
        let mut edge = |nx: f64, ny: f64| {
            out.push([p.x + nx * p.r, p.y + ny * p.r]);
            right.push([p.x - nx * p.r, p.y - ny * p.r]);
        };
        let dot = prev.0 * next.0 + prev.1 * next.1;
        if dot >= 0.94 {
            // 小角度只取角平分线，不增加长笔画的采样密度。
            let len = (2.0 + 2.0 * dot).sqrt();
            edge((prev.0 + next.0) / len, (prev.1 + next.1) / len);
        } else {
            // 急转和回钩沿笔尖边缘补弧，避免折返点法线退化或尖角刺出。
            let from = prev.1.atan2(prev.0);
            let turn = (prev.0 * next.1 - prev.1 * next.0).atan2(dot);
            let steps = (turn.abs() * CAP_SEGMENTS as f64 / PI).ceil() as usize;
            for j in 0..=steps {
                let (ny, nx) = (from + turn * j as f64 / steps as f64).sin_cos();
                edge(nx, ny);
            }
        }
        prev = next;
    }
    let end = &s[s.len() - 1];
    cap(end.x, end.y, end.r, prev.1.atan2(prev.0), &mut out);
    out.extend(right.into_iter().rev());
    cap(s[0].x, s[0].y, s[0].r, start, &mut out);
    out
}

/// 绕 (cx, cy) 从角度 `from` 顺时针转半圈，返回中间的点（不含两端）。
fn cap(cx: f64, cy: f64, r: f64, from: f64, out: &mut Vec<[f64; 2]>) {
    for j in 1..CAP_SEGMENTS {
        let a = from - PI * j as f64 / CAP_SEGMENTS as f64;
        out.push([cx + r * a.cos(), cy + r * a.sin()]);
    }
}

fn ribbon(s: &[Sample], nib: Option<Nib>) -> Vec<[f64; 2]> {
    let n = s.len();
    let mut out = Vec::with_capacity(2 * n + 2 * CAP_SEGMENTS);
    let mut right = Vec::with_capacity(n);
    let mut first = (0.0, 0.0);
    // 法线与笔尖方向的点积绝对值等于 |sin(书写角 - 笔尖角)|，每笔只需一次三角运算。
    let tip = nib.map(|v| (v.flatness.clamp(0.0, 1.0), v.angle.sin_cos()));
    for (i, p) in s.iter().enumerate() {
        let (nx, ny) = normal(s, i);
        let mut r = p.r;
        if let Some((flatness, (sin, cos))) = tip {
            r *= (1.0 - flatness) + flatness * (nx * cos + ny * sin).abs().max(MIN_NIB);
        }
        out.push([p.x + nx * r, p.y + ny * r]);
        right.push([p.x - nx * r, p.y - ny * r]);
        if i == 0 { first = (r, (-ny).atan2(-nx)); }
        if i == n - 1 { cap(p.x, p.y, r, ny.atan2(nx), &mut out); }
    }
    out.extend(right.into_iter().rev());
    cap(s[0].x, s[0].y, first.0, first.1, &mut out);
    out
}
