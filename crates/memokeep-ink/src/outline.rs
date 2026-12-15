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
use crate::model::Stroke;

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
        [only] => circle(only.x, only.y, only.r),
        _ => ribbon(&samples),
    }
}

/// 去掉重合点（保留较大半径），再按收尖和扁笔尖调整每点半径。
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
    let mut run = vec![0.0; n];
    for i in 1..n { run[i] = run[i - 1] + (out[i].x - out[i - 1].x).hypot(out[i].y - out[i - 1].y); }
    let total = run[n - 1];
    let span = (style.taper * stroke.width).max(1e-9);
    let dirs: Vec<f64> = (0..n).map(|i| direction(&out, i)).collect();
    for (i, s) in out.iter_mut().enumerate() {
        if style.taper > 0.0 {
            let from_start = if stroke.cut_start { 1.0 } else { run[i] / span };
            let to_end = if stroke.cut_end { 1.0 } else { (total - run[i]) / span };
            let k = from_start.min(to_end);
            if k < 1.0 { s.r *= k.max(MIN_TAPER); }
        }
        if let Some(nib) = stroke.nib {
            let f = nib.flatness.clamp(0.0, 1.0);
            s.r *= (1.0 - f) + f * (dirs[i] - nib.angle).sin().abs().max(MIN_NIB);
        }
    }
    out
}

/// 第 i 点的书写方向（弧度）。
fn direction(s: &[Sample], i: usize) -> f64 {
    let a = &s[i.saturating_sub(1)];
    let b = &s[(i + 1).min(s.len() - 1)];
    (b.y - a.y).atan2(b.x - a.x)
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
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let len = dx.hypot(dy);
    if len == 0.0 { (0.0, 1.0) } else { (-dy / len, dx / len) }
}

/// 绕 (cx, cy) 从角度 `from` 顺时针转半圈，返回中间的点（不含两端）。
fn cap(cx: f64, cy: f64, r: f64, from: f64, out: &mut Vec<[f64; 2]>) {
    for j in 1..CAP_SEGMENTS {
        let a = from - PI * j as f64 / CAP_SEGMENTS as f64;
        out.push([cx + r * a.cos(), cy + r * a.sin()]);
    }
}

fn ribbon(s: &[Sample]) -> Vec<[f64; 2]> {
    let n = s.len();
    let mut left = Vec::with_capacity(n);
    let mut right = Vec::with_capacity(n);
    let mut normals = Vec::with_capacity(n);
    for (i, p) in s.iter().enumerate() {
        let (nx, ny) = normal(s, i);
        normals.push((nx, ny));
        left.push([p.x + nx * p.r, p.y + ny * p.r]);
        right.push([p.x - nx * p.r, p.y - ny * p.r]);
    }
    let mut out = Vec::with_capacity(2 * n + 2 * CAP_SEGMENTS);
    out.extend_from_slice(&left);
    // 终点笔帽：从左边经过前进方向转到右边。
    let (enx, eny) = normals[n - 1];
    cap(s[n - 1].x, s[n - 1].y, s[n - 1].r, eny.atan2(enx), &mut out);
    out.extend(right.iter().rev());
    // 起点笔帽：从右边经过后退方向转回左边。
    let (snx, sny) = normals[0];
    cap(s[0].x, s[0].y, s[0].r, (-sny).atan2(-snx), &mut out);
    out
}
