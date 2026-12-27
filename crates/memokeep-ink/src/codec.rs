//! 笔画记录 v1 的二进制编码。
//!
//! 布局（小端序，列式排列）：
//! `version u8 | tool u8 | flags u8 | color u32 | width u16 | nib_flatness u8? | nib_angle u8? | count varint |
//!  x0 i32 | y0 i32 | (dx, dy) zigzag varint × (count−1) | pressure u8 × count | tilt u8 × count? |
//!  azimuth u8 × count? | dt varint × count?`
//!
//! `flags`：bit0 倾角、bit1 方位角、bit2 时间、bit3 扁笔尖、bit4 起点被擦断、bit5 终点被擦断；其余位必须为 0。
//!
//! 编码有损（坐标 1/16、压力 1/255……）。提交时应保存 `decode(encode(s))` 的结果，保证本机显示与存储一致。

use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::fmt;

use crate::model::{InkPoint, Nib, Stroke, Tool, COORD_SCALE, MAX_POINTS, WIDTH_SCALE};

pub const FORMAT_VERSION: u8 = 1;
const FLAG_TILT: u8 = 1;
const FLAG_AZIMUTH: u8 = 1 << 1;
const FLAG_TIME: u8 = 1 << 2;
const FLAG_NIB: u8 = 1 << 3;
const FLAG_CUT_START: u8 = 1 << 4;
const FLAG_CUT_END: u8 = 1 << 5;
const KNOWN_FLAGS: u8 = FLAG_TILT | FLAG_AZIMUTH | FLAG_TIME | FLAG_NIB | FLAG_CUT_START | FLAG_CUT_END;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InkError {
    Empty,
    TooManyPoints(usize),
    CoordinateOutOfRange,
    WidthOutOfRange,
    NotFinite,
    Truncated,
    UnsupportedVersion(u8),
    UnknownFlags(u8),
    VarintOverflow,
    TrailingBytes,
    InvalidEffect,
}

impl fmt::Display for InkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            InkError::Empty => write!(f, "笔画没有点"),
            InkError::TooManyPoints(n) => write!(f, "笔画点数 {n} 超过上限 {MAX_POINTS}"),
            InkError::CoordinateOutOfRange => write!(f, "坐标超出可编码范围"),
            InkError::WidthOutOfRange => write!(f, "笔画宽度超出可编码范围"),
            InkError::NotFinite => write!(f, "笔画包含非有限数值"),
            InkError::Truncated => write!(f, "笔画数据不完整"),
            InkError::UnsupportedVersion(v) => write!(f, "不支持的笔画格式版本 {v}"),
            InkError::UnknownFlags(v) => write!(f, "未知的笔画标记位 {v:#04x}"),
            InkError::VarintOverflow => write!(f, "变长整数溢出"),
            InkError::InvalidEffect => write!(f, "无效的笔迹美化参数"),
            InkError::TrailingBytes => write!(f, "笔画数据末尾有多余字节"),
        }
    }
}

impl std::error::Error for InkError {}

fn finite(v: f64) -> Result<f64, InkError> {
    if v.is_finite() { Ok(v) } else { Err(InkError::NotFinite) }
}

fn quantize_coord(v: f64) -> Result<i64, InkError> {
    let q = (finite(v)? * COORD_SCALE).round();
    if q.abs() > f64::from(i32::MAX) { return Err(InkError::CoordinateOutOfRange); }
    Ok(q as i64)
}

fn unit_byte(v: f64) -> Result<u8, InkError> {
    Ok((finite(v)?.clamp(0.0, 1.0) * 255.0).round() as u8)
}

fn azimuth_byte(v: f64) -> Result<u8, InkError> {
    let turns = (finite(v)? / TAU).rem_euclid(1.0);
    Ok(((turns * 256.0).round() as u32 % 256) as u8)
}

/// 笔尖角度以 π 为周期（扁笔尖转半圈形状不变），256 档。
fn nib_angle_byte(v: f64) -> Result<u8, InkError> {
    let turns = (finite(v)? / PI).rem_euclid(1.0);
    Ok(((turns * 256.0).round() as u32 % 256) as u8)
}

fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

fn unzigzag(v: u64) -> i64 {
    ((v >> 1) as i64) ^ -((v & 1) as i64)
}

/// 编码一笔。点数必须在 1..=4096。
pub fn encode(stroke: &Stroke) -> Result<Vec<u8>, InkError> {
    let n = stroke.points.len();
    if n == 0 { return Err(InkError::Empty); }
    if n > MAX_POINTS { return Err(InkError::TooManyPoints(n)); }
    let width = (finite(stroke.width)? * WIDTH_SCALE).round();
    if !(0.0..=f64::from(u16::MAX)).contains(&width) { return Err(InkError::WidthOutOfRange); }
    let flags = (if stroke.has_tilt { FLAG_TILT } else { 0 })
        | (if stroke.has_azimuth { FLAG_AZIMUTH } else { 0 })
        | (if stroke.has_time { FLAG_TIME } else { 0 })
        | (if stroke.nib.is_some() { FLAG_NIB } else { 0 })
        | (if stroke.cut_start { FLAG_CUT_START } else { 0 })
        | (if stroke.cut_end { FLAG_CUT_END } else { 0 });

    let mut out = Vec::with_capacity(16 + n * 6);
    out.push(FORMAT_VERSION);
    out.push(stroke.tool.0);
    out.push(flags);
    out.extend_from_slice(&stroke.color.to_le_bytes());
    out.extend_from_slice(&(width as u16).to_le_bytes());
    if let Some(nib) = stroke.nib {
        out.push(unit_byte(nib.flatness)?);
        out.push(nib_angle_byte(nib.angle)?);
    }
    put_varint(&mut out, n as u64);

    let mut coords = Vec::with_capacity(n);
    for p in &stroke.points {
        coords.push((quantize_coord(p.x)?, quantize_coord(p.y)?));
    }
    let (x0, y0) = coords[0];
    out.extend_from_slice(&(x0 as i32).to_le_bytes());
    out.extend_from_slice(&(y0 as i32).to_le_bytes());
    for w in coords.windows(2) {
        put_varint(&mut out, zigzag(w[1].0 - w[0].0));
        put_varint(&mut out, zigzag(w[1].1 - w[0].1));
    }
    for p in &stroke.points { out.push(unit_byte(p.pressure)?); }
    if stroke.has_tilt {
        for p in &stroke.points { out.push(unit_byte(p.tilt / FRAC_PI_2)?); }
    }
    if stroke.has_azimuth {
        for p in &stroke.points { out.push(azimuth_byte(p.azimuth)?); }
    }
    if stroke.has_time {
        let mut prev = 0i64;
        for p in &stroke.points {
            let t = finite(p.t)?.round().max(0.0) as i64;
            put_varint(&mut out, (t - prev).max(0) as u64);
            prev = prev.max(t);
        }
    }
    Ok(out)
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn take(&mut self, len: usize) -> Result<&[u8], InkError> {
        let end = self.pos.checked_add(len).ok_or(InkError::Truncated)?;
        let slice = self.bytes.get(self.pos..end).ok_or(InkError::Truncated)?;
        self.pos = end;
        Ok(slice)
    }
    fn u8(&mut self) -> Result<u8, InkError> {
        Ok(self.take(1)?[0])
    }
    fn array<const N: usize>(&mut self) -> Result<[u8; N], InkError> {
        let mut buf = [0u8; N];
        buf.copy_from_slice(self.take(N)?);
        Ok(buf)
    }
    fn varint(&mut self) -> Result<u64, InkError> {
        let mut value = 0u64;
        for shift in (0..64).step_by(7) {
            let byte = self.u8()?;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 { return Ok(value); }
        }
        Err(InkError::VarintOverflow)
    }
}

/// 解码一笔。任何损坏的输入都返回错误，不会崩溃。
pub fn decode(bytes: &[u8]) -> Result<Stroke, InkError> {
    if bytes.first() == Some(&FORMAT_VERSION) { return decode_raw(bytes); }
    crate::natural::decode_styled(bytes)
}

pub(crate) fn decode_raw(bytes: &[u8]) -> Result<Stroke, InkError> {
    let mut r = Reader { bytes, pos: 0 };
    let version = r.u8()?;
    if version != FORMAT_VERSION { return Err(InkError::UnsupportedVersion(version)); }
    let tool = Tool(r.u8()?);
    let flags = r.u8()?;
    if flags & !KNOWN_FLAGS != 0 { return Err(InkError::UnknownFlags(flags)); }
    let color = u32::from_le_bytes(r.array::<4>()?);
    let width = f64::from(u16::from_le_bytes(r.array::<2>()?)) / WIDTH_SCALE;
    let nib = if flags & FLAG_NIB != 0 {
        let flatness = f64::from(r.u8()?) / 255.0;
        let angle = f64::from(r.u8()?) / 256.0 * PI;
        Some(Nib { flatness, angle })
    } else {
        None
    };
    let count = r.varint()?;
    if count == 0 { return Err(InkError::Empty); }
    let n = usize::try_from(count).map_err(|_| InkError::TooManyPoints(usize::MAX))?;
    if n > MAX_POINTS { return Err(InkError::TooManyPoints(n)); }

    let mut x = i64::from(i32::from_le_bytes(r.array::<4>()?));
    let mut y = i64::from(i32::from_le_bytes(r.array::<4>()?));
    let mut points = Vec::with_capacity(n);
    points.push(InkPoint::new(x as f64 / COORD_SCALE, y as f64 / COORD_SCALE, 0.0));
    for _ in 1..n {
        x = x.checked_add(unzigzag(r.varint()?)).ok_or(InkError::CoordinateOutOfRange)?;
        y = y.checked_add(unzigzag(r.varint()?)).ok_or(InkError::CoordinateOutOfRange)?;
        points.push(InkPoint::new(x as f64 / COORD_SCALE, y as f64 / COORD_SCALE, 0.0));
    }
    for p in points.iter_mut() { p.pressure = f64::from(r.u8()?) / 255.0; }
    let has_tilt = flags & FLAG_TILT != 0;
    let has_azimuth = flags & FLAG_AZIMUTH != 0;
    let has_time = flags & FLAG_TIME != 0;
    if has_tilt {
        for p in points.iter_mut() { p.tilt = f64::from(r.u8()?) / 255.0 * FRAC_PI_2; }
    }
    if has_azimuth {
        for p in points.iter_mut() { p.azimuth = f64::from(r.u8()?) / 256.0 * TAU; }
    }
    if has_time {
        let mut t = 0u64;
        for p in points.iter_mut() {
            t = t.checked_add(r.varint()?).ok_or(InkError::VarintOverflow)?;
            p.t = t as f64;
        }
    }
    if r.pos != bytes.len() { return Err(InkError::TrailingBytes); }
    let (cut_start, cut_end) = (flags & FLAG_CUT_START != 0, flags & FLAG_CUT_END != 0);
    Ok(Stroke { tool, color, width, has_tilt, has_azimuth, has_time, nib, cut_start, cut_end, points })
}

/// 按存储精度量化：返回 `decode(encode(stroke))`。
pub fn quantize(stroke: &Stroke) -> Result<Stroke, InkError> {
    decode(&encode(stroke)?)
}
