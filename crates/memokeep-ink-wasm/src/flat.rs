//! JS 与笔迹核心之间的扁平数据格式，只依赖 `memokeep-ink`，可在本机测试。
//!
//! 一个点占 [`POINT_STRIDE`] 个 `f64`：`x, y, pressure, tilt, azimuth, t`。
//! 用一整块 `Float64Array` 跨边界，避免每个点一次调用。
//! `flags` 与笔画格式相同：bit0 倾角、bit1 方位角、bit2 时间、bit3 扁笔尖、bit4 起点被擦断、bit5 终点被擦断。

use memokeep_ink::{
    adjust_pressure, bounds, decode, encode, hit_test, outline, prepare_for_commit, stabilize, InkError, InkPoint, Nib, Stroke, Tool,
};

pub const POINT_STRIDE: usize = 6;
const FLAG_TILT: u8 = 1;
const FLAG_AZIMUTH: u8 = 2;
const FLAG_TIME: u8 = 4;
const FLAG_NIB: u8 = 8;
const FLAG_CUT_START: u8 = 16;
const FLAG_CUT_END: u8 = 32;

/// 笔画属性，与点数组一起描述一笔。`flags` 没有扁笔尖位时，两个笔尖参数被忽略。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Header {
    pub tool: u8,
    pub color: u32,
    pub width: f64,
    pub flags: u8,
    pub nib_flatness: f64,
    pub nib_angle: f64,
}

/// 编码后的一笔及其包围盒（含笔宽），写库和空间索引用。
#[derive(Clone, Debug, PartialEq)]
pub struct Encoded {
    pub bytes: Vec<u8>,
    /// `[min_x, min_y, max_x, max_y]`。
    pub bounds: [f64; 4],
}

pub fn to_stroke(h: Header, points: &[f64]) -> Result<Stroke, InkError> {
    let points = to_points(points)?;
    Ok(Stroke {
        tool: Tool(h.tool),
        color: h.color,
        width: h.width,
        has_tilt: h.flags & FLAG_TILT != 0,
        has_azimuth: h.flags & FLAG_AZIMUTH != 0,
        has_time: h.flags & FLAG_TIME != 0,
        nib: (h.flags & FLAG_NIB != 0).then_some(Nib { flatness: h.nib_flatness, angle: h.nib_angle }),
        cut_start: h.flags & FLAG_CUT_START != 0,
        cut_end: h.flags & FLAG_CUT_END != 0,
        points,
    })
}

fn to_points(points: &[f64]) -> Result<Vec<InkPoint>, InkError> {
    let (chunks, rest) = points.as_chunks::<POINT_STRIDE>();
    if !rest.is_empty() { return Err(InkError::Truncated); }
    Ok(chunks.iter().map(|&[x, y, pressure, tilt, azimuth, t]| InkPoint { x, y, pressure, tilt, azimuth, t }).collect())
}

fn flatten(points: &[InkPoint]) -> Vec<f64> {
    points.iter().flat_map(|p| [p.x, p.y, p.pressure, p.tilt, p.azimuth, p.t]).collect()
}

/// 输入处理：先按压力灵敏度换算压力，再防抖。书写中每帧和抬笔时都对整笔原始点调用，得到的点用于显示和提交。
pub fn prepare_input(points: &[f64], pressure_gain: f64, stabilization: f64) -> Result<Vec<f64>, InkError> {
    let adjusted: Vec<InkPoint> = to_points(points)?.into_iter().map(|p| InkPoint { pressure: adjust_pressure(p.pressure, pressure_gain), ..p }).collect();
    Ok(flatten(&stabilize(&adjusted, stabilization)))
}

pub fn header_of(s: &Stroke) -> Header {
    let mut flags = 0;
    if s.has_tilt { flags |= FLAG_TILT; }
    if s.has_azimuth { flags |= FLAG_AZIMUTH; }
    if s.has_time { flags |= FLAG_TIME; }
    if s.nib.is_some() { flags |= FLAG_NIB; }
    if s.cut_start { flags |= FLAG_CUT_START; }
    if s.cut_end { flags |= FLAG_CUT_END; }
    let (nib_flatness, nib_angle) = s.nib.map_or((0.0, 0.0), |n| (n.flatness, n.angle));
    Header { tool: s.tool.0, color: s.color, width: s.width, flags, nib_flatness, nib_angle }
}

pub fn points_of(s: &Stroke) -> Vec<f64> {
    flatten(&s.points)
}

fn encoded(s: &Stroke) -> Result<Encoded, InkError> {
    with_bounds(encode(s)?, s)
}

fn with_bounds(bytes: Vec<u8>, s: &Stroke) -> Result<Encoded, InkError> {
    let b = bounds(s).ok_or(InkError::Empty)?;
    Ok(Encoded { bytes, bounds: [b.min_x, b.min_y, b.max_x, b.max_y] })
}

pub fn restyle(bytes: &[u8], strength: u8) -> Result<Option<Encoded>, InkError> {
    let Some((data, shown)) = memokeep_ink::natural::restyle(bytes, strength)? else { return Ok(None) };
    // 两代 v2 渲染都只向内平滑。存原迹范围，旧客户端同步后也能命中、重绘整笔。
    if strength == 0 { return with_bounds(data, &shown).map(Some); }
    let (raw, _) = memokeep_ink::natural::original(bytes)?;
    with_bounds(data, &decode(raw)?).map(Some)
}

/// 抬笔：整理、切分、量化并编码，得到可直接写库的一笔或多笔。
pub fn commit(h: Header, points: &[f64], min_distance: f64) -> Result<Vec<Encoded>, InkError> {
    prepare_for_commit(&to_stroke(h, points)?, min_distance)?.iter().map(encoded).collect()
}

pub fn encode_writing(stroke: &Stroke) -> Result<Vec<Encoded>, InkError> {
    memokeep_ink::geometry::finish_writing(stroke)?.iter().map(encoded).collect()
}

/// 轮廓多边形，扁平的 `x0, y0, x1, y1, …`。
pub fn outline_flat(s: &Stroke) -> Vec<f64> {
    outline(s).into_iter().flatten().collect()
}

pub fn outline_of_bytes(bytes: &[u8]) -> Result<Vec<f64>, InkError> {
    Ok(outline_flat(&decode(bytes)?))
}

/// 渲染一笔：工具、颜色（0xRRGGBBAA）和轮廓。渲染端按工具决定透明度、纸面颗粒等外观。
pub fn render_bytes(bytes: &[u8]) -> Result<(u8, u32, Vec<f64>), InkError> {
    let s = decode(bytes)?;
    Ok((s.tool.0, s.color, outline_flat(&s)))
}

/// 橡皮沿路径擦：依次用每个圆擦，前一个圆切下来的段继续被后面的圆擦。
/// 没擦到返回 `None`；擦到返回最后剩下的几段（可能为空）。
pub fn erase_path(bytes: &[u8], circles: &[f64], r: f64) -> Result<Option<Vec<Encoded>>, InkError> {
    let (centers, rest) = circles.as_chunks::<2>();
    if !rest.is_empty() { return Err(InkError::Truncated); }
    let Some(pieces) = memokeep_ink::natural::erase_path(bytes, centers, r)? else { return Ok(None) };
    let (_, strength) = memokeep_ink::natural::original(bytes)?;
    pieces.iter().map(|piece| {
        let raw = encoded(piece)?;
        if strength == 0 { return Ok(raw); }
        Ok(restyle(&raw.bytes, strength)?.unwrap_or(raw))
    }).collect::<Result<Vec<_>, _>>().map(Some)
}

pub fn hit_bytes(bytes: &[u8], x: f64, y: f64, tolerance: f64) -> Result<bool, InkError> {
    Ok(hit_test(&decode(bytes)?, x, y, tolerance))
}

pub fn hit_path(bytes: &[u8], circles: &[f64], tolerance: f64) -> Result<bool, InkError> {
    let (centers, rest) = circles.as_chunks::<2>();
    if !rest.is_empty() { return Err(InkError::Truncated); }
    Ok(memokeep_ink::geometry::hit_path(&decode(bytes)?, centers, tolerance))
}

/// 橡皮擦：没擦到返回 `None`；擦到返回剩下的几段（可能为空）。
pub fn erase_bytes(bytes: &[u8], cx: f64, cy: f64, r: f64) -> Result<Option<Vec<Encoded>>, InkError> {
    erase_path(bytes, &[cx, cy], r)
}
